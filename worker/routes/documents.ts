import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { logActivity } from "../lib/activity";
import { first } from "../lib/db";
import { claimDocumentExtract, processDocument } from "../lib/documents";
import { documentFileResponse } from "../lib/files";
import { setShareLink, shareInputSchema, shareSummary } from "../services/sharing";
import { ApiError, badRequest, body } from "../lib/http";
import { now } from "../lib/util";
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
import { resolveWritableLocation } from "../services/portfolio";
import { MAX_UPLOAD, storeUpload } from "../services/uploads";
import { assertCanEdit, scopeSql, sees } from "../lib/access";

export const documents = new Hono<AppEnv>();

documents.get("/", async (c) => {
  const q = c.req.query();
  const filter = {
    property_id: q.property_id,
    building_id: q.building_id,
    part_id: q.part_id,
    floor_id: q.floor_id,
    room_id: q.room_id,
    component_id: q.component_id,
    task_id: q.task_id,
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
  if (file.size > MAX_UPLOAD) throw new ApiError(413, "Filen er for stor (maks 95 MB)");

  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const loc = await resolveWritableLocation(c.env, orgId, {
    property_id: str("property_id"),
    building_id: str("building_id"),
    part_id: str("part_id"),
    floor_id: str("floor_id"),
    room_id: str("room_id"),
  });
  const componentId = str("component_id");
  if (componentId) {
    const comp = await first<{ building_id: string | null }>(c.env.DB, `SELECT building_id FROM components WHERE id = ? AND org_id = ?`, componentId, orgId);
    if (!comp || !sees(comp)) throw badRequest("Ukjent komponent");
  }
  const id = await storeUpload(c.env, c.executionCtx, {
    orgId,
    file,
    loc,
    componentId,
    title: str("title"),
    kind: str("kind"),
    ns3451: str("ns3451"),
    tagIds: (str("tag_ids") ?? "").split(",").map((v) => v.trim()).filter(Boolean),
    user: { id: user.id, name: user.name ?? user.email },
  });
  return c.json(await getDocument(c.env, orgId, id), 201);
});

documents.get("/:id", async (c) => {
  const orgId = c.get("orgId");
  const d = await getDocument(c.env, orgId, c.req.param("id"));
  // Siden som er åpen leses før køen. Avstemmingen hvert par sekunder treffer ikke på nytt
  // så lenge leien er fersk, så vi ikke starter flere uttrekk av samme fil.
  if (d.status === "processing" && (await claimDocumentExtract(c.env, orgId, d.id))) {
    c.executionCtx.waitUntil(processDocument(c.env, d.id));
  }
  const { r2_key: _k, ...rest } = d;
  return c.json(rest);
});

documents.get("/:id/text", async (c) => {
  const offset = Number(c.req.query("offset") ?? 0);
  const max = Number(c.req.query("max") ?? 200_000);
  const res = await readDocumentText(c.env, c.get("orgId"), c.req.param("id"), offset, Number.isFinite(max) ? max : 200_000);
  return c.json({ text: res.text, total_chars: res.total_chars, has_more: res.has_more });
});

documents.on(["GET", "HEAD"], "/:id/file", async (c) => {
  const d = await getDocument(c.env, c.get("orgId"), c.req.param("id"));
  return documentFileResponse(c.env, c.req.raw, d, { download: c.req.query("download") === "1", cache: "private, max-age=31536000, immutable" });
});

documents.patch("/:id", async (c) => c.json(await updateDocument(c.env, c.get("orgId"), c.req.param("id"), await body(c, documentPatchSchema))));

documents.post("/:id/share", async (c) => {
  const orgId = c.get("orgId");
  const user = c.get("user");
  const input = await body(c, shareInputSchema);
  const d = await getDocument(c.env, orgId, c.req.param("id"));
  assertCanEdit(d);
  const res = await setShareLink(c.env, "documents", orgId, d.id, input);
  const summary = shareSummary(res, `dokumentet «${d.title}»`);
  if (summary) {
    await logActivity(c.env, { orgId, actor: { type: "user", id: user.id, name: user.name ?? user.email }, action: "document.shared", entityType: "document", entityId: d.id, summary });
  }
  return c.json({ share_mode: res.share_mode, share_token: res.share_token });
});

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
