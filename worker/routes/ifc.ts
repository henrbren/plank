import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { assertCanEdit, locate, scopeSql, sees } from "../lib/access";
import { logActivity } from "../lib/activity";
import { all, first, insert } from "../lib/db";
import { badRequest, body, notFound } from "../lib/http";
import { isAreaSpace, storeyLevels, unitKey } from "../lib/ifcPlaces";
import { newId, now, parseJson } from "../lib/util";
import { commitView, federation, readViewPart, writeViewPart } from "../services/ifcViews";
import { IFC_INDEX_LIMIT, type ModelContext } from "../../shared/ifc";
import type { IfcSummary } from "../../shared/types";

export const ifc = new Hono<AppEnv>();

const importSchema = z.object({
  document_id: z.string().min(1),
  schema: z.string().max(40).default("IFC"),
  storeys: z
    .array(
      z.object({
        guid: z.string().max(64),
        name: z.string().max(200),
        elevation: z.number().nullable(),
        spaces: z
          .array(
            z.object({
              guid: z.string().max(64),
              name: z.string().max(200),
              long_name: z.string().max(200).nullable(),
              area: z.number().nullable(),
              within: z.array(z.string().max(64)).max(20).default([]),
            }),
          )
          .max(5000),
      }),
    )
    .max(500),
  elements: z
    .array(
      z.object({
        express_id: z.number().int(),
        guid: z.string().max(64).nullable(),
        ifc_type: z.string().max(80),
        name: z.string().max(300).nullable(),
        storey: z.string().max(200).nullable(),
        props: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(IFC_INDEX_LIMIT),
  create_locations: z.boolean().default(true),
});

/** Setter inn mange rader via json_each – én bundet parameter per stor bit (D1 tillater maks 100 parametere per spørring) */
async function bulkInsertElements(env: Env, docId: string, orgId: string, buildingId: string | null, elements: z.infer<typeof importSchema>["elements"]) {
  const rows = elements.map((e) => ({ e: e.express_id, g: e.guid, t: e.ifc_type, n: e.name, s: e.storey, p: e.props ? JSON.stringify(e.props).slice(0, 4000) : null }));
  let batch: typeof rows = [];
  let size = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO ifc_elements (document_id, org_id, building_id, express_id, guid, ifc_type, name, storey, props)
       SELECT ?1, ?2, ?3, json_extract(value, '$.e'), json_extract(value, '$.g'), json_extract(value, '$.t'), json_extract(value, '$.n'), json_extract(value, '$.s'), json_extract(value, '$.p')
       FROM json_each(?4)`,
    )
      .bind(docId, orgId, buildingId, JSON.stringify(batch))
      .run();
    batch = [];
    size = 0;
  };
  for (const r of rows) {
    const len = JSON.stringify(r).length;
    if (size + len > 700_000) await flush();
    batch.push(r);
    size += len;
  }
  await flush();
}

ifc.post("/import", async (c) => {
  const orgId = c.get("orgId");
  const input = await body(c, importSchema);
  const doc = await first<{ id: string; building_id: string | null; property_id: string | null; title: string }>(
    c.env.DB,
    `SELECT id, building_id, property_id, title FROM documents WHERE id = ? AND org_id = ?`,
    input.document_id,
    orgId,
  );
  if (!doc || !sees(doc)) throw badRequest("Ukjent dokument");
  assertCanEdit(doc);
  const t = now();

  // Elementindeks
  await c.env.DB.prepare(`DELETE FROM ifc_elements WHERE document_id = ?`).bind(doc.id).run();
  await bulkInsertElements(c.env, doc.id, orgId, doc.building_id, input.elements);

  const byType: Record<string, number> = {};
  const byStorey: Record<string, number> = {};
  for (const e of input.elements) {
    byType[e.ifc_type] = (byType[e.ifc_type] ?? 0) + 1;
    if (e.storey) byStorey[e.storey] = (byStorey[e.storey] ?? 0) + 1;
  }
  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO ifc_models (document_id, org_id, building_id, schema, stats, indexed_at) VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(doc.id, orgId, doc.building_id, input.schema, JSON.stringify({ by_type: byType, by_storey: byStorey }), t)
    .run();

  const placed = input.create_locations && doc.building_id ? await placeLocations(c.env, orgId, doc.building_id, input.storeys) : { ...NO_PLACES };

  const u = c.get("user");
  const changes = [
    placed.floors_created && `${placed.floors_created} etasjer opprettet`,
    placed.floors_merged && `${placed.floors_merged} doble etasjer slått sammen`,
    placed.parts_linked && `${placed.parts_linked} seksjoner koblet`,
    placed.rooms_created && `${placed.rooms_created} rom opprettet`,
    placed.rooms_removed && `${placed.rooms_removed} overflødige rom fjernet`,
  ].filter(Boolean);
  await logActivity(c.env, {
    orgId,
    actor: { type: "user", id: u.id, name: u.name ?? u.email },
    action: "ifc.imported",
    entityType: "document",
    entityId: doc.id,
    summary: `Indekserte ${input.elements.length} IFC-elementer fra ${doc.title}${changes.length ? ` (${changes.join(", ")})` : ""}`,
  });
  return c.json({ ok: true, elements: input.elements.length, ...placed });
});

type Storey = z.infer<typeof importSchema>["storeys"][number];
type FloorRow = { id: string; name: string; level: number; elevation: number | null; ifc_guid: string | null; created_at: number };
type RoomRow = { id: string; ifc_guid: string | null; floor_id: string; number: string | null; name: string; part_id: string | null };
type PartRow = { id: string; number: string | null; floor_id: string | null; ifc_guid: string | null };

const NO_PLACES = { floors_matched: 0, floors_created: 0, floors_merged: 0, rooms_created: 0, rooms_updated: 0, rooms_removed: 0, parts_linked: 0 };

/** Tabeller med floor_id som må følge med når to etasjer slås sammen */
const FLOOR_REFS = ["rooms", "building_parts", "components", "documents", "tasks", "artifacts"] as const;

/**
 * Kobler etasjene og rommene i modellen til det som allerede finnes i bygget:
 * etasjer på GUID, navn eller etasjenummer («01» = «1. etasje»), leilighetsrom til seksjoner med samme nummer,
 * og rom inni en leilighet til seksjonen. Arealrom (P-rom, BRA …) og leiligheter blir ikke egne rom.
 * Etasjer som en tidligere import laget ved siden av eksisterende etasjer, slås sammen med dem.
 */
async function placeLocations(env: Env, orgId: string, buildingId: string, storeys: Storey[]) {
  const out = { ...NO_PLACES };
  const [floors, rooms, parts] = await Promise.all([
    all<FloorRow>(env.DB, `SELECT id, name, level, elevation, ifc_guid, created_at FROM floors WHERE org_id = ? AND building_id = ?`, orgId, buildingId),
    all<RoomRow>(env.DB, `SELECT id, ifc_guid, floor_id, number, name, part_id FROM rooms WHERE org_id = ? AND building_id = ?`, orgId, buildingId),
    all<PartRow>(env.DB, `SELECT id, number, floor_id, ifc_guid FROM building_parts WHERE org_id = ? AND building_id = ?`, orgId, buildingId),
  ]);
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  const sorted = [...storeys].sort((a, b) => (a.elevation ?? 0) - (b.elevation ?? 0));
  const levels = storeyLevels(sorted.map((s) => s.name));
  const groundIdx = Math.max(0, sorted.findIndex((s) => (s.elevation ?? 0) >= -0.5));
  const levelOf = (i: number) => levels[i] ?? i - groundIdx;
  const modelGuids = new Set(sorted.map((s) => s.guid));
  const key = (s: string) => s.replace(/\s+/g, " ").trim().toLocaleLowerCase("nb");

  // Etasjer: GUID først, så navn, så etasjenummer – i hver sin runde så ingen tar en annens etasje
  const used = new Set<string>();
  const chosen: (FloorRow | null)[] = sorted.map(() => null);
  const pick = (i: number, f: FloorRow | undefined) => {
    if (!f) return;
    chosen[i] = f;
    used.add(f.id);
  };
  sorted.forEach((s, i) => pick(i, floors.find((f) => f.ifc_guid === s.guid && !used.has(f.id))));
  sorted.forEach((s, i) => !chosen[i] && pick(i, floors.find((f) => !used.has(f.id) && key(f.name) === key(s.name))));
  sorted.forEach((_, i) => !chosen[i] && levels[i] != null && pick(i, floors.find((f) => !used.has(f.id) && f.level === levels[i])));

  for (const [i, s] of sorted.entries()) {
    const floor = chosen[i];
    if (!floor) continue;
    const ownCopy = floor.ifc_guid === s.guid && key(floor.name) === key(s.name);
    const original =
      ownCopy && levels[i] != null
        ? floors.find((f) => !used.has(f.id) && f.id !== floor.id && f.level === levels[i] && f.created_at < floor.created_at && (!f.ifc_guid || !modelGuids.has(f.ifc_guid)))
        : undefined;
    if (original) {
      // En tidligere import la etasjen ved siden av den som fantes. Alt flyttes til den opprinnelige.
      for (const table of FLOOR_REFS) stmts.push(env.DB.prepare(`UPDATE ${table} SET floor_id = ? WHERE floor_id = ? AND org_id = ?`).bind(original.id, floor.id, orgId));
      stmts.push(
        env.DB.prepare(`UPDATE floors SET ifc_guid = COALESCE(ifc_guid, ?), elevation = COALESCE(elevation, ?), updated_at = ? WHERE id = ?`).bind(s.guid, s.elevation, t, original.id),
        env.DB.prepare(`DELETE FROM floors WHERE id = ? AND org_id = ?`).bind(floor.id, orgId),
      );
      for (const r of rooms) if (r.floor_id === floor.id) r.floor_id = original.id;
      for (const p of parts) if (p.floor_id === floor.id) p.floor_id = original.id;
      used.add(original.id);
      chosen[i] = original;
      out.floors_merged++;
      continue;
    }
    out.floors_matched++;
    if (!floor.ifc_guid) {
      stmts.push(env.DB.prepare(`UPDATE floors SET ifc_guid = ?, elevation = COALESCE(elevation, ?), updated_at = ? WHERE id = ?`).bind(s.guid, s.elevation, t, floor.id));
    } else if (ownCopy && levels[i] != null && floor.level !== levels[i]) {
      stmts.push(env.DB.prepare(`UPDATE floors SET level = ?, updated_at = ? WHERE id = ?`).bind(levels[i], t, floor.id));
    }
  }
  for (const [i, s] of sorted.entries()) {
    if (chosen[i]) continue;
    const id = newId("flr");
    stmts.push(
      insert(env.DB, "floors", {
        id,
        org_id: orgId,
        building_id: buildingId,
        name: s.name || `Etasje ${levelOf(i) + 1}`,
        level: levelOf(i),
        elevation: s.elevation,
        ifc_guid: s.guid,
        created_at: t,
        updated_at: t,
      }),
    );
    chosen[i] = { id, name: s.name, level: levelOf(i), elevation: s.elevation, ifc_guid: s.guid, created_at: t };
    out.floors_created++;
  }

  // Leilighets-/enhetsrom som tilsvarer en seksjon. Et rom som ligger inni et annet rom, er aldri en enhet.
  const unitPart = new Map<string, string>();
  for (const [i, s] of sorted.entries()) {
    const floorId = chosen[i]!.id;
    for (const sp of s.spaces) {
      if (sp.within.length > 0) continue;
      let part = parts.find((p) => p.ifc_guid === sp.guid);
      if (!part) {
        const keys = [unitKey(sp.name), unitKey(sp.long_name)].filter((k): k is string => k != null);
        if (keys.length === 0) continue;
        const candidates = parts.filter((p) => !p.ifc_guid && (p.floor_id == null || p.floor_id === floorId) && keys.includes(unitKey(p.number) ?? ""));
        const onFloor = candidates.filter((p) => p.floor_id === floorId);
        // To like nummer (f.eks. H0101 i hver sin oppgang) kan ikke skilles fra hverandre – da kobles ingen
        part = onFloor.length === 1 ? onFloor[0] : candidates.length === 1 ? candidates[0] : undefined;
        if (!part) continue;
        part.ifc_guid = sp.guid;
        stmts.push(
          env.DB.prepare(`UPDATE building_parts SET ifc_guid = ?, area = COALESCE(area, ?), floor_id = COALESCE(floor_id, ?), updated_at = ? WHERE id = ?`).bind(sp.guid, sp.area, floorId, t, part.id),
        );
        out.parts_linked++;
      }
      unitPart.set(sp.guid, part.id);
    }
  }

  // Rom
  const roomByGuid = new Map(rooms.filter((r) => r.ifc_guid).map((r) => [r.ifc_guid!, r]));
  const taken = new Set<string>();
  const skipped: string[] = [];
  for (const [i, s] of sorted.entries()) {
    const floorId = chosen[i]!.id;
    const holds = new Map<string, number>();
    for (const sp of s.spaces) for (const g of sp.within) holds.set(g, (holds.get(g) ?? 0) + 1);
    for (const sp of s.spaces) {
      // Leiligheter og soner som rommer flere rom, blir bare egne rom når bygget ikke har seksjoner
      const container = parts.length > 0 && (holds.get(sp.guid) ?? 0) >= 2;
      if (unitPart.has(sp.guid) || isAreaSpace(sp.name, sp.long_name) || container) {
        skipped.push(sp.guid);
        continue;
      }
      const name = sp.long_name || sp.name || "Rom";
      const number = sp.long_name && sp.name !== sp.long_name ? sp.name : null;
      const partId = sp.within.map((g) => unitPart.get(g)).find((p) => p != null) ?? null;
      // Rom uten GUID (lagt inn for hånd eller fra plantegning) kjennes igjen på nummer eller navn i samme etasje
      const existing =
        roomByGuid.get(sp.guid) ??
        rooms.find(
          (r) =>
            !r.ifc_guid &&
            !taken.has(r.id) &&
            r.floor_id === floorId &&
            (!partId || !r.part_id || r.part_id === partId) &&
            ((number && r.number === number) || key(r.name) === key(name)),
        );
      if (existing) {
        taken.add(existing.id);
        stmts.push(
          env.DB.prepare(`UPDATE rooms SET name = ?, number = ?, area = COALESCE(?, area), floor_id = ?, ifc_guid = ?, part_id = COALESCE(?, part_id), updated_at = ? WHERE id = ?`).bind(
            name,
            number,
            sp.area,
            floorId,
            sp.guid,
            partId,
            t,
            existing.id,
          ),
        );
        out.rooms_updated++;
      } else {
        stmts.push(
          insert(env.DB, "rooms", {
            id: newId("rom"),
            org_id: orgId,
            building_id: buildingId,
            floor_id: floorId,
            part_id: partId,
            name,
            number,
            area: sp.area,
            ifc_guid: sp.guid,
            created_at: t,
            updated_at: t,
          }),
        );
        out.rooms_created++;
      }
    }
  }
  for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));

  // Leiligheter og arealrom som en tidligere import la inn som rom, fjernes når ingenting er knyttet til dem
  if (skipped.length > 0) {
    const res = await env.DB.prepare(
      `DELETE FROM rooms WHERE org_id = ?1 AND building_id = ?2 AND ifc_guid IN (SELECT value FROM json_each(?3))
         AND NOT EXISTS (SELECT 1 FROM components WHERE room_id = rooms.id)
         AND NOT EXISTS (SELECT 1 FROM tasks WHERE room_id = rooms.id)
         AND NOT EXISTS (SELECT 1 FROM documents WHERE room_id = rooms.id)
         AND NOT EXISTS (SELECT 1 FROM artifacts WHERE room_id = rooms.id)`,
    )
      .bind(orgId, buildingId, JSON.stringify(skipped))
      .run();
    out.rooms_removed = res.meta.changes ?? 0;
  }
  return out;
}

/** Ett oppslag ved åpning/bytte av bygg, uavhengig av antall etasjer og museklikk. */
ifc.get("/context/:buildingId", async (c) => {
  const orgId = c.get("orgId");
  const building = c.req.param("buildingId");
  const place = await locate(c.env, orgId, "building", building);
  if (!place || !sees(place)) throw notFound("Bygget");
  const db = c.env.DB;
  const rows = <K extends keyof ModelContext>(table: string, fields: string, tail = "") =>
    all<ModelContext[K][number]>(db, `SELECT ${fields} FROM ${table} WHERE org_id = ? AND building_id = ? ${tail}`, orgId, building);
  const [floors, rooms, parts, components, tasks, documents, pages] = await Promise.all([
    rows<"floors">("floors", "id, name, level, ifc_guid"),
    rows<"rooms">("rooms", "id, floor_id, part_id, name, number, area, ifc_guid"),
    rows<"parts">("building_parts", "id, floor_id, name, number, area, ifc_guid"),
    rows<"components">("components", "id, floor_id, room_id, part_id, name, tfm, ifc_guid, next_service_at, condition", "ORDER BY next_service_at IS NULL, next_service_at, name"),
    rows<"tasks">("tasks", "id, floor_id, room_id, part_id, component_id, title, due_date, priority, type", "AND status IN ('open','in_progress') ORDER BY due_date IS NULL, due_date, title"),
    rows<"documents">("documents", "id, floor_id, room_id, part_id, component_id, title, kind", "AND kind != 'ifc' ORDER BY updated_at DESC"),
    rows<"pages">("artifacts", "id, title, property_id, building_id, floor_id, room_id, part_id, current_version", "ORDER BY pinned DESC, updated_at DESC"),
  ]);
  return c.json({ floors, rooms, parts, components, tasks, documents, pages } satisfies ModelContext);
});

// Tilbake fra rom, etasjer og komponentkort til riktig modell i samme bygg.
ifc.get("/locate", async (c) => {
  const orgId = c.get("orgId");
  const building = c.req.query("building_id");
  const guid = c.req.query("guid");
  const storey = c.req.query("storey");
  if (!building || !(guid || storey)) throw badRequest("Velg bygg og element eller etasje");
  if (!sees({ building_id: building })) throw notFound("Bygget");
  const row = await first<{ document_id: string; express_id: number; storey: string | null }>(
    c.env.DB,
    `SELECT e.document_id, e.express_id, e.storey FROM ifc_elements e JOIN documents d ON d.id = e.document_id AND d.org_id = e.org_id
     WHERE d.org_id = ? AND d.building_id = ? AND d.kind = 'ifc' AND ${guid ? "e.guid" : "e.storey"} = ?
     ORDER BY d.created_at DESC, e.express_id LIMIT 1`,
    orgId, building, guid || storey,
  );
  return c.json(row);
});

ifc.get("/models", async (c) => {
  const buildingId = c.req.query("building_id");
  const scope = scopeSql({ building: "d.building_id", property: "d.property_id" });
  const rows = await all<{ id: string; title: string; filename: string; size: number; building_id: string | null; created_at: number; schema: string | null; stats: string | null; indexed_at: number | null }>(
    c.env.DB,
    `SELECT d.id, d.title, d.filename, d.size, d.building_id, d.created_at, m.schema, m.stats, m.indexed_at
     FROM documents d LEFT JOIN ifc_models m ON m.document_id = d.id
     WHERE d.org_id = ? AND d.kind = 'ifc' ${buildingId ? "AND d.building_id = ?" : ""} AND ${scope.sql} ORDER BY d.created_at DESC`,
    ...(buildingId ? [c.get("orgId"), buildingId] : [c.get("orgId")]),
    ...scope.params,
  );
  return c.json(rows.map((r) => ({ ...r, stats: parseJson(r.stats, null) })));
});

ifc.get("/federation", async (c) =>
  c.json(await federation(c.env, c.get("orgId"), { property_id: c.req.query("property_id") || undefined, building_id: c.req.query("building_id") || undefined })),
);

ifc.get("/views/:documentId/:part", (c) => readViewPart(c.env, c.get("orgId"), c.req.param("documentId"), c.req.param("part")));

ifc.put("/views/:documentId/:part", async (c) => {
  await writeViewPart(c.env, c.get("orgId"), c.req.param("documentId"), c.req.param("part"), c.req.query("upload"), c.req.raw);
  return c.json({ ok: true });
});

const commitSchema = z.object({ version: z.number().int(), upload: z.string(), parts: z.number().int() });

ifc.post("/views/:documentId", async (c) => c.json(await commitView(c.env, c.get("orgId"), c.req.param("documentId"), await body(c, commitSchema))));

ifc.get("/summary/:documentId", async (c) => {
  const place = await locate(c.env, c.get("orgId"), "document", c.req.param("documentId"));
  if (!place || !sees(place)) throw notFound("Dokumentet");
  const row = await first<{ document_id: string; schema: string | null; stats: string | null; indexed_at: number }>(
    c.env.DB,
    `SELECT document_id, schema, stats, indexed_at FROM ifc_models WHERE document_id = ? AND org_id = ?`,
    c.req.param("documentId"),
    c.get("orgId"),
  );
  const result: IfcSummary | null = row ? { ...row, stats: parseJson(row.stats, null) } : null;
  return c.json(result);
});

ifc.get("/elements", async (c) => {
  const q = c.req.query();
  return c.json(await queryIfcElements(c.env, c.get("orgId"), { building_id: q.building_id, document_id: q.document_id, ifc_type: q.type, storey: q.storey, q: q.q, limit: Number(q.limit) || 200 }));
});

export async function queryIfcElements(
  env: Env,
  orgId: string,
  f: { building_id?: string | null; document_id?: string | null; express_id?: number; ifc_type?: string | null; storey?: string | null; q?: string | null; guid?: string | null; limit?: number },
) {
  const where = ["d.org_id = ?", "d.kind = 'ifc'"];
  const params: unknown[] = [orgId];
  if (f.building_id) where.push("d.building_id = ?"), params.push(f.building_id);
  if (f.document_id) where.push("e.document_id = ?"), params.push(f.document_id);
  if (f.express_id != null) where.push("e.express_id = ?"), params.push(f.express_id);
  if (f.ifc_type) where.push("ifc_type LIKE ?"), params.push(f.ifc_type.replace(/\*/g, "%"));
  if (f.storey) where.push("storey LIKE ?"), params.push(`%${f.storey}%`);
  if (f.guid) where.push("guid = ?"), params.push(f.guid);
  if (f.q) where.push("(e.name LIKE ? OR props LIKE ?)"), params.push(`%${f.q}%`, `%${f.q}%`);
  const scope = scopeSql({ building: "d.building_id", property: "d.property_id" });
  where.push(scope.sql), params.push(...scope.params);
  const limit = Math.min(Math.max(Number.isFinite(f.limit) ? Number(f.limit) : 200, 1), 1000);
  const rows = await all<{ document_id: string; express_id: number; guid: string | null; ifc_type: string; name: string | null; storey: string | null; props: string | null }>(
    env.DB,
    `SELECT e.document_id, express_id, guid, ifc_type, e.name, storey, props FROM ifc_elements e JOIN documents d ON d.id = e.document_id AND d.org_id = e.org_id WHERE ${where.join(" AND ")} ORDER BY storey, ifc_type, name LIMIT ${limit}`,
    ...params,
  );
  return rows.map((r) => ({ ...r, props: parseJson<Record<string, unknown> | null>(r.props, null) }));
}
