import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { logActivity } from "../lib/activity";
import { first, insert } from "../lib/db";
import { guessMime, inlineMime, isIfc, processDocument } from "../lib/documents";
import { ApiError, badRequest, body } from "../lib/http";
import { newId, now } from "../lib/util";
import { DOCUMENT_KINDS } from "../../shared/types";
import {
  deleteDocument,
  documentCatalog,
  documentPatchSchema,
  getDocument,
  listDocumentBriefs,
  listDocumentRows,
  listDocumentTexts,
  listDocuments,
  readDocumentText,
  searchDocuments,
  updateDocument,
} from "../services/documents";
import { aiQueueSchema, cancelDocumentQueue, continueDocumentQueue, documentAiStatus, queueDocumentsForAi } from "../services/documentAi";
import { all } from "../lib/db";
import { resolveWritableLocation } from "../services/portfolio";
import { assertCanEdit, scopeSql, sees } from "../lib/access";

const MAX_UPLOAD = 95 * 1024 * 1024;

export const documents = new Hono<AppEnv>();

documents.get("/", async (c) => {
  const q = c.req.query();
  const filter = {
    property_id: q.property_id,
    building_id: q.building_id,
    floor_id: q.floor_id,
    room_id: q.room_id,
    component_id: q.component_id,
    kind: q.kind,
    q: q.q,
    unplaced: q.unplaced === "1",
    includeProperty: q.include_property === "1",
    tag_id: q.tag,
    ai: q.ai === "todo" ? ("todo" as const) : null,
    limit: q.limit ? Number(q.limit) : undefined,
  };
  if (q.view === "rows") return c.json(await listDocumentRows(c.env, c.get("orgId"), filter));
  if (q.brief === "1") return c.json(await listDocumentBriefs(c.env, c.get("orgId"), filter));
  return c.json(await listDocuments(c.env, c.get("orgId"), filter));
});

documents.get("/catalog", async (c) => c.json(await documentCatalog(c.env, c.get("orgId"))));

documents.get("/texts", async (c) => c.json(await listDocumentTexts(c.env, c.get("orgId"))));

documents.get("/search", async (c) => {
  const q = c.req.query("q") ?? "";
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 20) || 20, 1), 50);
  return c.json(
    await searchDocuments(c.env, c.get("orgId"), q, {
      building_id: c.req.query("building_id"),
      property_id: c.req.query("property_id"),
      kind: c.req.query("kind"),
      tag_id: c.req.query("tag"),
      limit,
    }),
  );
});

// ─── AI-lesing ───────────────────────────────────────────────────────────────

const userActor = (c: Context<AppEnv>) => {
  const u = c.get("user");
  return { type: "user" as const, id: u.id, name: u.name ?? u.email };
};

documents.get("/ai", async (c) => c.json(await documentAiStatus(c.env, c.get("orgId"))));

/** Legger dokumenter i AI-køen. Uten document_ids: alle AI ikke har lest. */
documents.post("/ai", async (c) => {
  const input = await body(c, aiQueueSchema);
  const res = await queueDocumentsForAi(c.env, c.executionCtx, c.get("orgId"), input, userActor(c));
  return c.json({ ...res, status: await documentAiStatus(c.env, c.get("orgId")) });
});

/** Nettleseren dytter køen videre når ingen kø-binding gjør det */
documents.post("/ai/continue", async (c) => c.json({ started: await continueDocumentQueue(c.env, c.executionCtx, c.get("orgId")) }));

documents.delete("/ai", async (c) => c.json({ cancelled: await cancelDocumentQueue(c.env, c.get("orgId")) }));

documents.post("/", async (c) => {
  const orgId = c.get("orgId");
  const user = c.get("user");
  const form = await c.req.formData().catch(() => null);
  if (!form) throw badRequest("Forventet multipart/form-data");
  const file = form.get("file");
  if (!file || typeof file === "string") throw badRequest("Mangler fil");
  if (file.size === 0) throw badRequest("Filen er tom");
  if (file.size > MAX_UPLOAD) throw new ApiError(413, "Filen er for stor (maks 95 MB)");

  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const loc = await resolveWritableLocation(c.env, orgId, {
    property_id: str("property_id"),
    building_id: str("building_id"),
    floor_id: str("floor_id"),
    room_id: str("room_id"),
  });
  const componentId = str("component_id");
  if (componentId) {
    const comp = await first<{ building_id: string | null }>(c.env.DB, `SELECT building_id FROM components WHERE id = ? AND org_id = ?`, componentId, orgId);
    if (!comp || !sees(comp)) throw badRequest("Ukjent komponent");
  }
  const kindInput = str("kind");
  const filename = file.name.replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 180) || "fil";
  const kind = isIfc(filename) ? "ifc" : kindInput && kindInput in DOCUMENT_KINDS ? kindInput : "annet";
  const mime = guessMime(filename);
  const id = newId("doc");
  const key = `orgs/${orgId}/documents/${id}/${filename}`;

  // R2 krever kjent lengde på strømmer
  const { readable, writable } = new FixedLengthStream(file.size);
  const pipe = file.stream().pipeTo(writable);
  await c.env.FILES.put(key, readable, { httpMetadata: { contentType: mime } });
  await pipe;
  const t = now();
  await insert(c.env.DB, "documents", {
    id,
    org_id: orgId,
    ...loc,
    component_id: componentId,
    title: (str("title") ?? filename.replace(/\.[^.]+$/, "")).slice(0, 200),
    filename,
    mime,
    size: file.size,
    r2_key: key,
    kind,
    ns3451: str("ns3451"),
    status: "processing",
    uploaded_by: user.id,
    created_at: t,
    updated_at: t,
  }).run();

  const tagIds = (str("tag_ids") ?? "").split(",").map((v) => v.trim()).filter(Boolean).slice(0, 20);
  if (tagIds.length) {
    const known = await all<{ id: string }>(c.env.DB, `SELECT id FROM document_tags WHERE org_id = ? AND id IN (SELECT value FROM json_each(?))`, orgId, JSON.stringify(tagIds));
    if (known.length) {
      await c.env.DB.batch(
        known.map((tag) =>
          c.env.DB.prepare(`INSERT OR IGNORE INTO document_tag_links (document_id, tag_id, org_id, source, created_at) VALUES (?, ?, ?, 'user', ?)`).bind(id, tag.id, orgId, t),
        ),
      );
    }
  }

  c.executionCtx.waitUntil(processDocument(c.env, id));
  await logActivity(c.env, {
    orgId,
    actor: { type: "user", id: user.id, name: user.name ?? user.email },
    action: "document.uploaded",
    entityType: "document",
    entityId: id,
    summary: `Lastet opp ${filename}`,
  });
  return c.json(await getDocument(c.env, orgId, id), 201);
});

documents.get("/:id", async (c) => {
  const d = await getDocument(c.env, c.get("orgId"), c.req.param("id"));
  const { r2_key: _k, ...rest } = d;
  return c.json(rest);
});

documents.get("/:id/text", async (c) => {
  const offset = Number(c.req.query("offset") ?? 0);
  const max = Number(c.req.query("max") ?? 200_000);
  const res = await readDocumentText(c.env, c.get("orgId"), c.req.param("id"), offset, Number.isFinite(max) ? max : 200_000);
  return c.json({ text: res.text, total_chars: res.total_chars, has_more: res.has_more });
});

/** Byte-intervall slik PDF-viseren kan tegne første side uten å vente på hele filen. */
function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** R2 kan ha både offset og suffix på samme objekt. Bruk feltet som faktisk er et tall. */
function byteSpan(size: number, range: R2Object["range"]): { status: 200 | 206; length: number; contentRange: string | null } {
  if (!range) return { status: 200, length: size, contentRange: null };
  if ("suffix" in range && finite(range.suffix) && !("offset" in range && finite(range.offset))) {
    const length = Math.min(Math.max(range.suffix, 0), size);
    const start = size - length;
    const end = Math.max(size - 1, 0);
    return { status: 206, length, contentRange: length === 0 ? `bytes */${size}` : `bytes ${start}-${end}/${size}` };
  }
  const start = "offset" in range && finite(range.offset) ? range.offset : 0;
  const length = "length" in range && finite(range.length) ? range.length : Math.max(size - start, 0);
  const end = length === 0 ? start : start + length - 1;
  return { status: 206, length, contentRange: `bytes ${start}-${end}/${size}` };
}

documents.on(["GET", "HEAD"], "/:id/file", async (c) => {
  const d = await getDocument(c.env, c.get("orgId"), c.req.param("id"));
  const incoming = c.req.raw.headers;
  let obj: R2Object | R2ObjectBody | null;
  try {
    obj = await c.env.FILES.get(d.r2_key, {
      onlyIf: incoming,
      ...(incoming.has("range") ? { range: incoming } : {}),
    });
  } catch (err) {
    if (incoming.has("range")) return new Response("Ugyldig del av filen", { status: 416, headers: { "Content-Range": "bytes */*" } });
    throw err;
  }
  if (!obj) throw new ApiError(404, "Filen finnes ikke i lagringen");

  const shown = c.req.query("download") === "1" ? null : inlineMime(d.filename, d.mime);
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    ETag: obj.httpEtag,
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  });
  const body = "body" in obj ? obj.body : null;
  if (!body) return new Response(null, { status: 304, headers });

  const span = byteSpan(obj.size, obj.range);
  // Tekstfiler lagres og leses som UTF-8; uten tegnsett gjetter nettleseren Latin-1 og æøå blir feil
  headers.set("Content-Type", shown === "text/plain" ? "text/plain; charset=utf-8" : (shown ?? "application/octet-stream"));
  headers.set("Content-Length", String(span.length));
  headers.set("Content-Disposition", `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
  if (span.contentRange) headers.set("Content-Range", span.contentRange);
  // Chrome sin PDF-visning fungerer ikke i sandkasse; PDF kan uansett ikke kjøre skript på vårt domene
  if (shown !== "application/pdf") headers.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
  if (c.req.method === "HEAD") return new Response(null, { status: span.status, headers });
  return new Response(body, { status: span.status, headers });
});

documents.patch("/:id", async (c) => c.json(await updateDocument(c.env, c.get("orgId"), c.req.param("id"), await body(c, documentPatchSchema))));

documents.post("/:id/reprocess", async (c) => {
  const d = await getDocument(c.env, c.get("orgId"), c.req.param("id"));
  assertCanEdit(d);
  await c.env.DB.prepare(`UPDATE documents SET status = 'processing', error = NULL, ai_queued_at = NULL, updated_at = ? WHERE id = ?`).bind(now(), d.id).run();
  c.executionCtx.waitUntil(processDocument(c.env, d.id));
  return c.json({ ok: true });
});

documents.delete("/:id", async (c) => {
  const user = c.get("user");
  const d = await deleteDocument(c.env, c.get("orgId"), c.req.param("id"));
  await logActivity(c.env, {
    orgId: c.get("orgId"),
    actor: { type: "user", id: user.id, name: user.name ?? user.email },
    action: "document.deleted",
    entityType: "document",
    entityId: d.id,
    summary: d.kind === "ifc" ? `Slettet BIM-modellen ${d.title}` : `Slettet dokumentet ${d.title}`,
  });
  return c.json({ ok: true });
});

// ─── Globalt søk (kommandopalett) ───────────────────────────────────────────

export const search = new Hono<AppEnv>();

search.get("/", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const orgId = c.get("orgId");
  if (q.length < 2) return c.json({ documents: [], entities: [] });
  const like = `%${q}%`;
  const db = c.env.DB;
  // ?1 er org, ?2 søkeordet, tilgangsfilteret får ?3 og oppover
  const query = (sql: string, cols: { building?: string; property?: string }) => {
    const scope = scopeSql(cols);
    let i = 3;
    return db.prepare(sql.replace("{scope}", scope.sql.replace(/\?/g, () => `?${i++}`))).bind(orgId, like, ...scope.params);
  };
  // D1 begrenser antall ledd i UNION – kjør hver type som egen spørring i én batch
  const queries = [
    query(`SELECT 'property' AS type, id, name AS label, city AS sub FROM properties WHERE org_id = ?1 AND (name LIKE ?2 OR address LIKE ?2) AND {scope} LIMIT 5`, { property: "id" }),
    query(
      `SELECT 'building' AS type, b.id, b.name AS label, p.name AS sub FROM buildings b JOIN properties p ON p.id = b.property_id WHERE b.org_id = ?1 AND b.name LIKE ?2 AND {scope} LIMIT 5`,
      { building: "b.id" },
    ),
    query(
      `SELECT 'room' AS type, r.id, COALESCE(r.number || ' ', '') || r.name AS label, b.name AS sub FROM rooms r JOIN buildings b ON b.id = r.building_id WHERE r.org_id = ?1 AND (r.name LIKE ?2 OR r.number LIKE ?2) AND {scope} LIMIT 5`,
      { building: "r.building_id" },
    ),
    query(
      `SELECT 'component' AS type, id, name AS label, tfm AS sub FROM components WHERE org_id = ?1 AND (name LIKE ?2 OR tfm LIKE ?2 OR manufacturer LIKE ?2) AND {scope} LIMIT 5`,
      { building: "building_id" },
    ),
    query(`SELECT 'task' AS type, id, title AS label, status AS sub FROM tasks WHERE org_id = ?1 AND title LIKE ?2 AND {scope} LIMIT 5`, { building: "building_id", property: "property_id" }),
    query(`SELECT 'artifact' AS type, id, title AS label, description AS sub FROM artifacts WHERE org_id = ?1 AND title LIKE ?2 AND {scope} LIMIT 5`, {
      building: "building_id",
      property: "property_id",
    }),
  ];
  const [docs, results] = await Promise.all([searchDocuments(c.env, orgId, q, { limit: 8 }), db.batch<{ type: string; id: string; label: string; sub: string | null }>(queries)]);
  const entities = results.flatMap((r) => r.results ?? []);
  return c.json({ documents: docs, entities });
});
