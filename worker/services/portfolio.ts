import { z } from "zod";
import type { Env } from "../env";
import { all, first, insert, update } from "../lib/db";
import { assertCanEdit, assertCanEditEntity, assertFullScope, currentAccess, scopeSql, sees, seesProperty } from "../lib/access";
import { assertCanAddBuilding } from "../lib/billing";
import { badRequest, notFound } from "../lib/http";
import { optId, optInt, optNum, optStr, reqStr } from "../lib/schemas";
import { newId, now } from "../lib/util";
import { clearLeasesForPlace } from "./desk";
import { partLabel, type Building, type BuildingPart, type Floor, type Property, type Room, type TreePart, type TreeProperty } from "../../shared/types";

// ─── Skjemaer ────────────────────────────────────────────────────────────────

export const propertySchema = z.object({
  name: reqStr(),
  address: optStr(200),
  postal_code: optStr(10),
  city: optStr(100),
  municipality: optStr(100),
  gnr: optStr(20),
  bnr: optStr(20),
  description: optStr(4000),
});
export const PROPERTY_FIELDS = ["name", "address", "postal_code", "city", "municipality", "gnr", "bnr", "description"] as const;

export const buildingSchema = z.object({
  property_id: z.string().min(1),
  name: reqStr(),
  building_number: optStr(30),
  building_type: optStr(100),
  year_built: optInt(),
  gross_area: optNum(),
  description: optStr(4000),
  ifc_guid: optStr(64),
});
export const BUILDING_FIELDS = ["name", "building_number", "building_type", "year_built", "gross_area", "description", "ifc_guid"] as const;

export const floorSchema = z.object({
  building_id: z.string().min(1),
  name: reqStr(),
  level: optInt().transform((v) => v ?? 0),
  elevation: optNum(),
  gross_area: optNum(),
  ifc_guid: optStr(64),
});
export const FLOOR_FIELDS = ["name", "level", "elevation", "gross_area", "ifc_guid"] as const;

export const roomSchema = z.object({
  floor_id: z.string().min(1),
  part_id: optId(),
  name: reqStr(),
  number: optStr(30),
  usage: optStr(100),
  area: optNum(),
  ifc_guid: optStr(64),
});
export const ROOM_FIELDS = ["name", "number", "usage", "area", "ifc_guid", "part_id"] as const;

export const partSchema = z.object({
  building_id: z.string().min(1),
  parent_id: optId(),
  floor_id: optId(),
  kind: reqStr(40),
  name: reqStr(),
  number: optStr(30),
  usage: optStr(100),
  area: optNum(),
  description: optStr(4000),
});
export const partPatchSchema = partSchema.omit({ building_id: true }).partial();
export const PART_FIELDS = ["parent_id", "floor_id", "kind", "name", "number", "usage", "area", "description"] as const;

const partOrder = (alias = "") => `${alias}number IS NULL, ${alias}number, ${alias}name`;

export { partLabel };

/** Skjuler lagringsnøkkelen og sier bare om det finnes et bilde. */
export function withImage<T extends { image_key?: string | null }>(row: T): Omit<T, "image_key"> & { has_image: boolean } {
  const { image_key: _key, ...rest } = row;
  return { ...rest, has_image: Boolean(row.image_key) };
}

// ─── Tre ─────────────────────────────────────────────────────────────────────

export async function getTree(env: Env, orgId: string): Promise<TreeProperty[]> {
  const [props, blds, flrs, rms, prts] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT id, name, city, updated_at, image_key IS NOT NULL AS has_image FROM properties WHERE org_id = ? ORDER BY name`).bind(orgId),
    env.DB.prepare(`SELECT id, property_id, name, updated_at, image_key IS NOT NULL AS has_image FROM buildings WHERE org_id = ? ORDER BY name`).bind(orgId),
    env.DB.prepare(`SELECT id, building_id, name, level FROM floors WHERE org_id = ? ORDER BY level, name`).bind(orgId),
    env.DB.prepare(`SELECT id, floor_id, name, number FROM rooms WHERE org_id = ? ORDER BY number, name`).bind(orgId),
    env.DB.prepare(`SELECT id, building_id, parent_id, floor_id, kind, name, number FROM building_parts WHERE org_id = ? ORDER BY ${partOrder()}`).bind(orgId),
  ]);
  const access = currentAccess();
  const partsByBuilding = new Map<string, TreePart[]>();
  for (const s of prts!.results) {
    const list = partsByBuilding.get(s.building_id) ?? [];
    list.push({ id: s.id, parent_id: s.parent_id, floor_id: s.floor_id, kind: s.kind, name: s.name, number: s.number });
    partsByBuilding.set(s.building_id, list);
  }
  const roomsByFloor = new Map<string, any[]>();
  for (const r of rms!.results) {
    const list = roomsByFloor.get(r.floor_id) ?? [];
    list.push({ id: r.id, name: r.name, number: r.number });
    roomsByFloor.set(r.floor_id, list);
  }
  const floorsByBuilding = new Map<string, any[]>();
  for (const f of flrs!.results) {
    const list = floorsByBuilding.get(f.building_id) ?? [];
    list.push({ id: f.id, name: f.name, level: f.level, rooms: roomsByFloor.get(f.id) ?? [] });
    floorsByBuilding.set(f.building_id, list);
  }
  const buildingsByProperty = new Map<string, any[]>();
  for (const b of blds!.results) {
    if (!sees({ building_id: b.id }, access)) continue;
    const list = buildingsByProperty.get(b.property_id) ?? [];
    list.push({ id: b.id, name: b.name, has_image: Boolean(b.has_image), updated_at: b.updated_at, floors: floorsByBuilding.get(b.id) ?? [], parts: partsByBuilding.get(b.id) ?? [] });
    buildingsByProperty.set(b.property_id, list);
  }
  return props!.results.filter((p: any) => seesProperty(p.id, access)).map((p: any) => ({
    id: p.id,
    name: p.name,
    city: p.city,
    has_image: Boolean(p.has_image),
    updated_at: p.updated_at,
    buildings: buildingsByProperty.get(p.id) ?? [],
  }));
}

// ─── Plassering ──────────────────────────────────────────────────────────────

export interface Location {
  property_id: string | null;
  building_id: string | null;
  part_id: string | null;
  floor_id: string | null;
  room_id: string | null;
}

const NOWHERE: Location = { property_id: null, building_id: null, part_id: null, floor_id: null, room_id: null };

/**
 * Validerer at plasseringen tilhører organisasjonen og fyller inn foreldre.
 * Det mest spesifikke nivået vinner (rom → etasje → seksjon → bygg → eiendom).
 * Seksjonen følger med når den er oppgitt, eller når rommet ligger i en.
 */
export async function resolveLocation(env: Env, orgId: string, loc: Partial<Location>): Promise<Location> {
  let part: { id: string; building_id: string; floor_id: string | null; property_id: string } | null = null;
  if (loc.part_id) {
    part = await first(
      env.DB,
      `SELECT s.id, s.building_id, s.floor_id, b.property_id FROM building_parts s JOIN buildings b ON b.id = s.building_id WHERE s.id = ? AND s.org_id = ?`,
      loc.part_id,
      orgId,
    );
    if (!part) throw notFound("Seksjonen");
  }
  const sameBuilding = (buildingId: string) => {
    if (part && part.building_id !== buildingId) throw badRequest("Seksjonen ligger i et annet bygg.");
  };
  if (loc.room_id) {
    const r = await first<{ floor_id: string; building_id: string; part_id: string | null; property_id: string }>(
      env.DB,
      `SELECT r.floor_id, r.building_id, r.part_id, b.property_id FROM rooms r JOIN buildings b ON b.id = r.building_id WHERE r.id = ? AND r.org_id = ?`,
      loc.room_id,
      orgId,
    );
    if (!r) throw notFound("Rommet");
    sameBuilding(r.building_id);
    return { property_id: r.property_id, building_id: r.building_id, part_id: part?.id ?? r.part_id, floor_id: r.floor_id, room_id: loc.room_id };
  }
  if (loc.floor_id) {
    const f = await first<{ building_id: string; property_id: string }>(
      env.DB,
      `SELECT f.building_id, b.property_id FROM floors f JOIN buildings b ON b.id = f.building_id WHERE f.id = ? AND f.org_id = ?`,
      loc.floor_id,
      orgId,
    );
    if (!f) throw notFound("Etasjen");
    sameBuilding(f.building_id);
    return { ...NOWHERE, property_id: f.property_id, building_id: f.building_id, part_id: part?.id ?? null, floor_id: loc.floor_id };
  }
  if (part) {
    return { ...NOWHERE, property_id: part.property_id, building_id: part.building_id, part_id: part.id, floor_id: part.floor_id };
  }
  if (loc.building_id) {
    const b = await first<{ property_id: string }>(env.DB, `SELECT property_id FROM buildings WHERE id = ? AND org_id = ?`, loc.building_id, orgId);
    if (!b) throw notFound("Bygget");
    return { ...NOWHERE, property_id: b.property_id, building_id: loc.building_id };
  }
  if (loc.property_id) {
    const p = await first(env.DB, `SELECT id FROM properties WHERE id = ? AND org_id = ?`, loc.property_id, orgId);
    if (!p) throw notFound("Eiendommen");
    return { ...NOWHERE, property_id: loc.property_id };
  }
  return { ...NOWHERE };
}

/** Som resolveLocation, men krever at brukeren kan legge ting på stedet */
export async function resolveWritableLocation(env: Env, orgId: string, loc: Partial<Location>): Promise<Location> {
  const resolved = await resolveLocation(env, orgId, loc);
  assertCanEdit(resolved);
  return resolved;
}

/** Lesbar beskrivelse av en plassering, f.eks. «Sagbruket › Hovedbygg › 2. etasje › Pantry» */
export async function describeLocation(env: Env, orgId: string, loc: Partial<Location>): Promise<string> {
  const parts: string[] = [];
  if (loc.property_id) {
    const p = await first<{ name: string }>(env.DB, `SELECT name FROM properties WHERE id = ? AND org_id = ?`, loc.property_id, orgId);
    if (p) parts.push(p.name);
  }
  if (loc.building_id) {
    const b = await first<{ name: string }>(env.DB, `SELECT name FROM buildings WHERE id = ? AND org_id = ?`, loc.building_id, orgId);
    if (b) parts.push(b.name);
  }
  if (loc.part_id) {
    const s = await first<{ name: string; number: string | null }>(env.DB, `SELECT name, number FROM building_parts WHERE id = ? AND org_id = ?`, loc.part_id, orgId);
    if (s) parts.push(partLabel(s));
  }
  if (loc.floor_id) {
    const f = await first<{ name: string }>(env.DB, `SELECT name FROM floors WHERE id = ? AND org_id = ?`, loc.floor_id, orgId);
    if (f) parts.push(f.name);
  }
  if (loc.room_id) {
    const r = await first<{ name: string; number: string | null }>(env.DB, `SELECT name, number FROM rooms WHERE id = ? AND org_id = ?`, loc.room_id, orgId);
    if (r) parts.push(r.number ? `${r.number} ${r.name}` : r.name);
  }
  return parts.join(" › ");
}

// ─── Eiendommer ──────────────────────────────────────────────────────────────

export async function listProperties(env: Env, orgId: string) {
  const props = scopeSql({ property: "p.id" });
  const blds = scopeSql({ building: "b.id" });
  const rows = await all<Property & { building_count: number; image_key?: string | null }>(
    env.DB,
    `SELECT p.*, (SELECT COUNT(*) FROM buildings b WHERE b.property_id = p.id AND ${blds.sql}) AS building_count
     FROM properties p WHERE p.org_id = ? AND ${props.sql} ORDER BY p.name`,
    ...blds.params,
    orgId,
    ...props.params,
  );
  return rows.map((row) => withImage(row));
}

interface PlaceUnit {
  bmn: string;
  name: string;
  unit_number: string | null;
  address: string | null;
}

/** Boenheter fra Boligmappa som hører til byggene. Enhetsnummeret kommer med når det er lagret. */
async function unitsForBuildings(env: Env, orgId: string, buildings: { id: string; boligmappa_number?: string | null; building_number: string | null }[]): Promise<PlaceUnit[]> {
  const visible = buildings.filter((b) => b.boligmappa_number || b.building_number);
  if (visible.length === 0) return [];
  const byBmn = new Map<string, string>();
  const byNumber = new Map<string, string>();
  for (const b of visible) {
    if (b.boligmappa_number) byBmn.set(b.boligmappa_number, b.id);
    if (b.building_number && !byNumber.has(b.building_number)) byNumber.set(b.building_number, b.id);
  }
  // Bare boenhetene til disse byggene. Store kunder har tusenvis, og siden viser ett bygg eller én eiendom.
  const rows = await all<PlaceUnit & { building_bmn: string | null; building_number: string | null }>(
    env.DB,
    `SELECT bmn, name, unit_number, address, building_bmn, building_number FROM bm_units WHERE org_id = ?1 AND building_bmn IN (SELECT value FROM json_each(?2))
     UNION
     SELECT bmn, name, unit_number, address, building_bmn, building_number FROM bm_units WHERE org_id = ?1 AND building_number IN (SELECT value FROM json_each(?3))
     ORDER BY unit_number, name`,
    orgId,
    JSON.stringify([...byBmn.keys()]),
    JSON.stringify([...byNumber.keys()]),
  );
  const seen = new Set<string>();
  const units: PlaceUnit[] = [];
  for (const row of rows) {
    const buildingId = (row.building_bmn ? byBmn.get(row.building_bmn) : undefined) ?? (row.building_number ? byNumber.get(row.building_number) : undefined);
    if (!buildingId || seen.has(row.bmn)) continue;
    seen.add(row.bmn);
    units.push({ bmn: row.bmn, name: row.name, unit_number: row.unit_number, address: row.address });
  }
  return units;
}

export async function getProperty(env: Env, orgId: string, id: string) {
  const property = await first<Property>(env.DB, `SELECT * FROM properties WHERE id = ? AND org_id = ?`, id, orgId);
  if (!property || !seesProperty(id)) throw notFound("Eiendommen");
  const blds = scopeSql({ building: "b.id" });
  const buildings = await all<Building & { floor_count: number; open_tasks: number; document_count: number; image_key?: string | null }>(
    env.DB,
    `SELECT b.*,
       (SELECT COUNT(*) FROM floors f WHERE f.building_id = b.id) AS floor_count,
       (SELECT COUNT(*) FROM tasks t WHERE t.building_id = b.id AND t.status IN ('open','in_progress')) AS open_tasks,
       (SELECT COUNT(*) FROM documents d WHERE d.building_id = b.id)
       + (SELECT COUNT(*) FROM documents d WHERE d.org_id = b.org_id AND d.property_id = b.property_id AND d.building_id IS NULL)
       + (SELECT COUNT(*) FROM bm_documents d WHERE d.org_id = b.org_id AND d.imported_document_id IS NULL AND d.error IS NULL AND d.owner_kind = 'building' AND d.owner_bmn = b.boligmappa_number)
       + (SELECT COUNT(*) FROM bm_documents d WHERE d.org_id = b.org_id AND d.imported_document_id IS NULL AND d.error IS NULL AND d.owner_kind = 'unit' AND EXISTS (
            SELECT 1 FROM bm_units u WHERE u.org_id = d.org_id AND u.bmn = d.owner_bmn
            AND (u.building_bmn = b.boligmappa_number OR (b.building_number IS NOT NULL AND u.building_number = b.building_number))
          )) AS document_count
     FROM buildings b WHERE b.property_id = ? AND b.org_id = ? AND ${blds.sql} ORDER BY b.name`,
    id,
    orgId,
    ...blds.params,
  );
  const docScope = scopeSql({ building: "building_id", property: "property_id" });
  const docs = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM documents WHERE property_id = ? AND org_id = ? AND ${docScope.sql}`, id, orgId, ...docScope.params);
  const pending = await first<{ n: number }>(
    env.DB,
    `SELECT COUNT(*) AS n FROM bm_documents d
     WHERE d.org_id = ? AND d.imported_document_id IS NULL AND d.error IS NULL
       AND (
         (d.owner_kind = 'building' AND d.owner_bmn IN (SELECT boligmappa_number FROM buildings WHERE org_id = ? AND property_id = ? AND boligmappa_number IS NOT NULL))
         OR (d.owner_kind = 'unit' AND EXISTS (
           SELECT 1 FROM bm_units u JOIN buildings b ON b.org_id = u.org_id AND b.property_id = ?
           WHERE u.org_id = d.org_id AND u.bmn = d.owner_bmn
             AND (u.building_bmn = b.boligmappa_number OR (b.building_number IS NOT NULL AND u.building_number = b.building_number))
         ))
       )`,
    orgId,
    orgId,
    id,
    id,
  );
  const units = await unitsForBuildings(env, orgId, buildings);
  return { ...withImage(property as Property & { image_key?: string | null }), buildings: buildings.map((b) => withImage(b)), units, document_count: (docs?.n ?? 0) + (pending?.n ?? 0) };
}

export async function createProperty(env: Env, orgId: string, input: z.infer<typeof propertySchema>) {
  assertCanEdit();
  assertFullScope("Å opprette eiendommer");
  const id = newId("prp");
  const t = now();
  await insert(env.DB, "properties", { id, org_id: orgId, ...input, created_at: t, updated_at: t }).run();
  return withImage((await first<Property & { image_key?: string | null }>(env.DB, `SELECT * FROM properties WHERE id = ?`, id))!);
}

export async function updateProperty(env: Env, orgId: string, id: string, patch: Record<string, unknown>) {
  assertCanEdit({ property_id: id });
  const stmt = update(env.DB, "properties", { ...patch, updated_at: now() }, [...PROPERTY_FIELDS, "updated_at"], { sql: "id = ? AND org_id = ?", params: [id, orgId] });
  if (stmt) {
    const res = await stmt.run();
    if (!res.meta.changes) throw notFound("Eiendommen");
  }
  return withImage((await first<Property & { image_key?: string | null }>(env.DB, `SELECT * FROM properties WHERE id = ?`, id))!);
}

// ─── Bygg ────────────────────────────────────────────────────────────────────

export async function getBuilding(env: Env, orgId: string, id: string) {
  const building = await first<Building & { property_name: string }>(
    env.DB,
    `SELECT b.*, p.name AS property_name FROM buildings b JOIN properties p ON p.id = b.property_id WHERE b.id = ? AND b.org_id = ?`,
    id,
    orgId,
  );
  if (!building || !sees({ building_id: id })) throw notFound("Bygget");
  const floors = await all<Floor & { room_count: number; room_area: number | null }>(
    env.DB,
    `SELECT f.*, (SELECT COUNT(*) FROM rooms r WHERE r.floor_id = f.id) AS room_count, (SELECT SUM(area) FROM rooms r WHERE r.floor_id = f.id) AS room_area
     FROM floors f WHERE f.building_id = ? ORDER BY f.level, f.name`,
    id,
  );
  const [stats] = await env.DB.batch<{ documents: number; components: number; open_tasks: number; artifacts: number; ifc_models: number }>([
    env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM documents WHERE building_id = ?1)
         + (SELECT COUNT(*) FROM documents d WHERE d.org_id = b.org_id AND d.property_id = b.property_id AND d.building_id IS NULL)
         + (SELECT COUNT(*) FROM bm_documents d WHERE d.org_id = b.org_id AND d.imported_document_id IS NULL AND d.error IS NULL AND d.owner_kind = 'building' AND d.owner_bmn = b.boligmappa_number)
         + (SELECT COUNT(*) FROM bm_documents d WHERE d.org_id = b.org_id AND d.imported_document_id IS NULL AND d.error IS NULL AND d.owner_kind = 'unit' AND EXISTS (
              SELECT 1 FROM bm_units u WHERE u.org_id = d.org_id AND u.bmn = d.owner_bmn
              AND (u.building_bmn = b.boligmappa_number OR (b.building_number IS NOT NULL AND u.building_number = b.building_number))
            )) AS documents,
         (SELECT COUNT(*) FROM components WHERE building_id = ?1) AS components,
         (SELECT COUNT(*) FROM tasks WHERE building_id = ?1 AND status IN ('open','in_progress')) AS open_tasks,
         (SELECT COUNT(*) FROM artifacts WHERE building_id = ?1) AS artifacts,
         (SELECT COUNT(*) FROM documents WHERE building_id = ?1 AND kind = 'ifc') AS ifc_models
       FROM buildings b WHERE b.id = ?1`,
    ).bind(id),
  ]);
  const units = await unitsForBuildings(env, orgId, [building]);
  const parts = await listParts(env, orgId, { building_id: id });
  return { ...withImage(building as Building & { property_name: string; image_key?: string | null }), floors, parts, units, stats: stats?.results?.[0] ?? null };
}

export async function createBuilding(env: Env, orgId: string, input: z.infer<typeof buildingSchema>) {
  const prop = await first(env.DB, `SELECT id FROM properties WHERE id = ? AND org_id = ?`, input.property_id, orgId);
  if (!prop) throw notFound("Eiendommen");
  assertCanEdit({ property_id: input.property_id });
  await assertCanAddBuilding(env, orgId);
  const id = newId("bld");
  const t = now();
  await insert(env.DB, "buildings", { id, org_id: orgId, ...input, created_at: t, updated_at: t }).run();
  return withImage((await first<Building & { image_key?: string | null }>(env.DB, `SELECT * FROM buildings WHERE id = ?`, id))!);
}

export async function updateBuilding(env: Env, orgId: string, id: string, patch: Record<string, unknown>) {
  assertCanEdit({ building_id: id });
  const stmt = update(env.DB, "buildings", { ...patch, updated_at: now() }, [...BUILDING_FIELDS, "updated_at"], { sql: "id = ? AND org_id = ?", params: [id, orgId] });
  if (stmt) {
    const res = await stmt.run();
    if (!res.meta.changes) throw notFound("Bygget");
  }
  return withImage((await first<Building & { image_key?: string | null }>(env.DB, `SELECT * FROM buildings WHERE id = ?`, id))!);
}

// ─── Seksjoner og enheter ────────────────────────────────────────────────────

export type PartRow = BuildingPart & { floor_name: string | null; room_count: number; child_count: number; open_tasks: number };

const PART_SELECT = `SELECT s.*, f.name AS floor_name,
    (SELECT COUNT(*) FROM rooms r WHERE r.part_id = s.id) AS room_count,
    (SELECT COUNT(*) FROM building_parts c WHERE c.parent_id = s.id) AS child_count,
    (SELECT COUNT(*) FROM tasks t WHERE t.part_id = s.id AND t.status IN ('open','in_progress')) AS open_tasks
  FROM building_parts s LEFT JOIN floors f ON f.id = s.floor_id`;

export async function listParts(env: Env, orgId: string, f: { building_id?: string; parent_id?: string }): Promise<PartRow[]> {
  const where = ["s.org_id = ?"];
  const params: unknown[] = [orgId];
  if (f.building_id) where.push("s.building_id = ?"), params.push(f.building_id);
  if (f.parent_id) where.push("s.parent_id = ?"), params.push(f.parent_id);
  const scope = scopeSql({ building: "s.building_id" });
  return all<PartRow>(env.DB, `${PART_SELECT} WHERE ${where.join(" AND ")} AND ${scope.sql} ORDER BY ${partOrder("s.")}`, ...params, ...scope.params);
}

export async function getPart(env: Env, orgId: string, id: string) {
  const part = await first<PartRow & { building_name: string; property_id: string; property_name: string; parent_name: string | null; parent_number: string | null }>(
    env.DB,
    `SELECT x.*, b.name AS building_name, b.property_id, p.name AS property_name, pp.name AS parent_name, pp.number AS parent_number
     FROM (${PART_SELECT} WHERE s.id = ? AND s.org_id = ?) x
     JOIN buildings b ON b.id = x.building_id JOIN properties p ON p.id = b.property_id
     LEFT JOIN building_parts pp ON pp.id = x.parent_id`,
    id,
    orgId,
  );
  if (!part || !sees({ building_id: part.building_id })) throw notFound("Seksjonen");
  const [children, rooms] = await Promise.all([
    listParts(env, orgId, { parent_id: id }),
    all<Room & { floor_name: string; floor_level: number }>(
      env.DB,
      `SELECT r.*, f.name AS floor_name, f.level AS floor_level FROM rooms r JOIN floors f ON f.id = r.floor_id WHERE r.part_id = ? AND r.org_id = ? ORDER BY f.level, r.number, r.name`,
      id,
      orgId,
    ),
  ]);
  return { ...part, children, rooms };
}

/** Forelder og etasje må ligge i samme bygg, og en seksjon kan ikke ligge under seg selv. */
async function checkPartLinks(env: Env, orgId: string, buildingId: string, input: { parent_id?: string | null; floor_id?: string | null }, selfId?: string) {
  if (input.parent_id) {
    const chain = await all<{ id: string; building_id: string }>(
      env.DB,
      `WITH RECURSIVE up(id, parent_id, building_id, depth) AS (
         SELECT id, parent_id, building_id, 0 FROM building_parts WHERE id = ? AND org_id = ?
         UNION ALL SELECT s.id, s.parent_id, s.building_id, up.depth + 1 FROM building_parts s JOIN up ON s.id = up.parent_id WHERE up.depth < 20
       ) SELECT id, building_id FROM up`,
      input.parent_id,
      orgId,
    );
    if (!chain.length) throw badRequest("Ukjent overordnet seksjon");
    if (chain[0]!.building_id !== buildingId) throw badRequest("Den overordnede seksjonen ligger i et annet bygg.");
    if (selfId && chain.some((s) => s.id === selfId)) throw badRequest("En seksjon kan ikke ligge under seg selv.");
  }
  if (input.floor_id) {
    const f = await first<{ building_id: string }>(env.DB, `SELECT building_id FROM floors WHERE id = ? AND org_id = ?`, input.floor_id, orgId);
    if (!f || f.building_id !== buildingId) throw badRequest("Etasjen ligger ikke i dette bygget.");
  }
}

export async function createPart(env: Env, orgId: string, input: z.infer<typeof partSchema>) {
  const b = await first(env.DB, `SELECT id FROM buildings WHERE id = ? AND org_id = ?`, input.building_id, orgId);
  if (!b) throw notFound("Bygget");
  assertCanEdit({ building_id: input.building_id });
  await checkPartLinks(env, orgId, input.building_id, input);
  const id = newId("sek");
  const t = now();
  await insert(env.DB, "building_parts", { id, org_id: orgId, ...input, created_at: t, updated_at: t }).run();
  return (await first<BuildingPart>(env.DB, `SELECT * FROM building_parts WHERE id = ?`, id))!;
}

export const partListItemSchema = partSchema.omit({ building_id: true, parent_id: true, floor_id: true }).extend({
  parent_number: z.string().trim().max(30).nullish(),
  floor_level: z.coerce.number().int().nullish(),
});

/**
 * Legger inn mange seksjoner i ett bygg, f.eks. fra en seksjonsliste. Nummer som finnes fra før hoppes over.
 * parent_number peker på en seksjon med det nummeret, i lista eller fra før. floor_level kobler til etasjen med det nivået.
 */
export async function createParts(env: Env, orgId: string, buildingId: string, items: z.infer<typeof partListItemSchema>[]) {
  const b = await first(env.DB, `SELECT id FROM buildings WHERE id = ? AND org_id = ?`, buildingId, orgId);
  if (!b) throw notFound("Bygget");
  assertCanEdit({ building_id: buildingId });
  if (items.length > 500) throw badRequest("Maks 500 seksjoner per gang");
  const [existing, floors] = await Promise.all([
    all<{ id: string; number: string | null }>(env.DB, `SELECT id, number FROM building_parts WHERE building_id = ? AND org_id = ?`, buildingId, orgId),
    all<{ id: string; level: number }>(env.DB, `SELECT id, level FROM floors WHERE building_id = ? AND org_id = ?`, buildingId, orgId),
  ]);
  const key = (n: string) => n.trim().toLocaleLowerCase("nb");
  const byNumber = new Map(existing.filter((p) => p.number).map((p) => [key(p.number!), p.id]));
  const floorByLevel = new Map(floors.map((f) => [f.level, f.id]));
  const fresh: { item: (typeof items)[number]; id: string }[] = [];
  const skipped: string[] = [];
  for (const item of items) {
    if (item.number && byNumber.has(key(item.number))) {
      skipped.push(item.number);
      continue;
    }
    const id = newId("sek");
    if (item.number) byNumber.set(key(item.number), id);
    fresh.push({ item, id });
  }
  const unknownParents = new Set<string>();
  const t = now();
  const stmts = fresh.map(({ item, id }) => {
    const { parent_number, floor_level, ...fields } = item;
    const parent = parent_number ? (byNumber.get(key(parent_number)) ?? null) : null;
    if (parent_number && !parent) unknownParents.add(parent_number);
    return insert(env.DB, "building_parts", {
      id,
      org_id: orgId,
      building_id: buildingId,
      ...fields,
      parent_id: parent === id ? null : parent,
      floor_id: floor_level != null ? (floorByLevel.get(floor_level) ?? null) : null,
      created_at: t,
      updated_at: t,
    });
  });
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return { created: fresh.length, skipped, unknown_parents: [...unknownParents] };
}

export async function updatePart(env: Env, orgId: string, id: string, patch: Record<string, unknown>) {
  const existing = await first<{ building_id: string }>(env.DB, `SELECT building_id FROM building_parts WHERE id = ? AND org_id = ?`, id, orgId);
  if (!existing) throw notFound("Seksjonen");
  assertCanEdit({ building_id: existing.building_id });
  await checkPartLinks(env, orgId, existing.building_id, patch as { parent_id?: string | null; floor_id?: string | null }, id);
  const stmt = update(env.DB, "building_parts", { ...patch, updated_at: now() }, [...PART_FIELDS, "updated_at"], { sql: "id = ? AND org_id = ?", params: [id, orgId] });
  if (stmt) await stmt.run();
  return (await first<BuildingPart>(env.DB, `SELECT * FROM building_parts WHERE id = ?`, id))!;
}

/** Rommet kan bare ligge i en seksjon i samme bygg */
async function checkRoomPart(env: Env, orgId: string, buildingId: string, partId: string | null | undefined) {
  if (!partId) return;
  const s = await first<{ building_id: string }>(env.DB, `SELECT building_id FROM building_parts WHERE id = ? AND org_id = ?`, partId, orgId);
  if (!s || s.building_id !== buildingId) throw badRequest("Seksjonen ligger ikke i samme bygg som rommet.");
}

// ─── Etasjer ─────────────────────────────────────────────────────────────────

export async function getFloor(env: Env, orgId: string, id: string) {
  const floor = await first<Floor & { building_name: string; property_id: string; property_name: string }>(
    env.DB,
    `SELECT f.*, b.name AS building_name, b.property_id, p.name AS property_name
     FROM floors f JOIN buildings b ON b.id = f.building_id JOIN properties p ON p.id = b.property_id WHERE f.id = ? AND f.org_id = ?`,
    id,
    orgId,
  );
  if (!floor || !sees({ building_id: floor.building_id })) throw notFound("Etasjen");
  const rooms = await all<Room & { component_count: number; part_name: string | null; part_number: string | null }>(
    env.DB,
    `SELECT r.*, (SELECT COUNT(*) FROM components c WHERE c.room_id = r.id) AS component_count, s.name AS part_name, s.number AS part_number
     FROM rooms r LEFT JOIN building_parts s ON s.id = r.part_id WHERE r.floor_id = ? ORDER BY r.number, r.name`,
    id,
  );
  const parts = await all<PartRow & { parent_name: string | null }>(
    env.DB,
    `SELECT x.*, pp.name AS parent_name FROM (${PART_SELECT} WHERE s.floor_id = ? AND s.org_id = ?) x LEFT JOIN building_parts pp ON pp.id = x.parent_id
     ORDER BY pp.name IS NULL, pp.name, x.number IS NULL, x.number, x.name`,
    id,
    orgId,
  );
  return { ...floor, rooms, parts };
}

export async function createFloor(env: Env, orgId: string, input: z.infer<typeof floorSchema>) {
  const b = await first(env.DB, `SELECT id FROM buildings WHERE id = ? AND org_id = ?`, input.building_id, orgId);
  if (!b) throw notFound("Bygget");
  assertCanEdit({ building_id: input.building_id });
  const id = newId("flr");
  const t = now();
  await insert(env.DB, "floors", { id, org_id: orgId, ...input, created_at: t, updated_at: t }).run();
  return (await first<Floor>(env.DB, `SELECT * FROM floors WHERE id = ?`, id))!;
}

export async function updateFloor(env: Env, orgId: string, id: string, patch: Record<string, unknown>) {
  await assertCanEditEntity(env, orgId, "floor", id, "Etasjen");
  const stmt = update(env.DB, "floors", { ...patch, updated_at: now() }, [...FLOOR_FIELDS, "updated_at"], { sql: "id = ? AND org_id = ?", params: [id, orgId] });
  if (stmt) {
    const res = await stmt.run();
    if (!res.meta.changes) throw notFound("Etasjen");
  }
  return (await first<Floor>(env.DB, `SELECT * FROM floors WHERE id = ?`, id))!;
}

// ─── Rom ─────────────────────────────────────────────────────────────────────

export async function getRoom(env: Env, orgId: string, id: string) {
  const room = await first<Room & { floor_name: string; building_name: string; property_id: string; part_name: string | null; part_number: string | null }>(
    env.DB,
    `SELECT r.*, f.name AS floor_name, b.name AS building_name, b.property_id, s.name AS part_name, s.number AS part_number FROM rooms r
     JOIN floors f ON f.id = r.floor_id JOIN buildings b ON b.id = r.building_id LEFT JOIN building_parts s ON s.id = r.part_id WHERE r.id = ? AND r.org_id = ?`,
    id,
    orgId,
  );
  if (!room || !sees({ building_id: room.building_id })) throw notFound("Rommet");
  return room;
}

export async function createRoom(env: Env, orgId: string, input: z.infer<typeof roomSchema>) {
  const f = await first<{ building_id: string }>(env.DB, `SELECT building_id FROM floors WHERE id = ? AND org_id = ?`, input.floor_id, orgId);
  if (!f) throw notFound("Etasjen");
  assertCanEdit({ building_id: f.building_id });
  await checkRoomPart(env, orgId, f.building_id, input.part_id);
  const id = newId("rom");
  const t = now();
  await insert(env.DB, "rooms", { id, org_id: orgId, building_id: f.building_id, ...input, created_at: t, updated_at: t }).run();
  return (await first<Room>(env.DB, `SELECT * FROM rooms WHERE id = ?`, id))!;
}

export async function updateRoom(env: Env, orgId: string, id: string, patch: Record<string, unknown>) {
  await assertCanEditEntity(env, orgId, "room", id, "Rommet");
  if ("floor_id" in patch && patch.floor_id) {
    const f = await first<{ building_id: string }>(env.DB, `SELECT building_id FROM floors WHERE id = ? AND org_id = ?`, patch.floor_id, orgId);
    if (!f) throw badRequest("Ukjent etasje");
    assertCanEdit({ building_id: f.building_id });
    patch.building_id = f.building_id;
  }
  if (patch.part_id) {
    const current = await first<{ building_id: string }>(env.DB, `SELECT building_id FROM rooms WHERE id = ? AND org_id = ?`, id, orgId);
    await checkRoomPart(env, orgId, (patch.building_id as string | undefined) ?? current?.building_id ?? "", patch.part_id as string);
  }
  const stmt = update(env.DB, "rooms", { ...patch, updated_at: now() }, [...ROOM_FIELDS, "floor_id", "building_id", "updated_at"], {
    sql: "id = ? AND org_id = ?",
    params: [id, orgId],
  });
  if (stmt) {
    const res = await stmt.run();
    if (!res.meta.changes) throw notFound("Rommet");
  }
  return (await first<Room>(env.DB, `SELECT * FROM rooms WHERE id = ?`, id))!;
}

export async function getPlaceImageKey(env: Env, orgId: string, kind: "property" | "building", id: string): Promise<string | null> {
  const table = kind === "property" ? "properties" : "buildings";
  const row = await first<{ image_key: string | null }>(env.DB, `SELECT image_key FROM ${table} WHERE id = ? AND org_id = ?`, id, orgId);
  const visible = kind === "property" ? seesProperty(id) : sees({ building_id: id });
  if (!row || !visible) throw notFound(kind === "property" ? "Eiendommen" : "Bygget");
  return row.image_key;
}

export async function setPlaceImage(env: Env, orgId: string, kind: "property" | "building", id: string, imageKey: string | null) {
  assertCanEdit(kind === "property" ? { property_id: id } : { building_id: id });
  const table = kind === "property" ? "properties" : "buildings";
  const res = await env.DB.prepare(`UPDATE ${table} SET image_key = ?, updated_at = ? WHERE id = ? AND org_id = ?`).bind(imageKey, now(), id, orgId).run();
  if (!res.meta.changes) throw notFound(kind === "property" ? "Eiendommen" : "Bygget");
}

/** Bildenøkler som skal slettes fra R2 når eiendommen eller bygget slettes. */
export async function imageKeysToRemove(env: Env, orgId: string, kind: string, id: string): Promise<string[]> {
  if (kind === "building") {
    const row = await first<{ image_key: string | null }>(env.DB, `SELECT image_key FROM buildings WHERE id = ? AND org_id = ?`, id, orgId);
    return row?.image_key ? [row.image_key] : [];
  }
  if (kind === "property") {
    const rows = await all<{ image_key: string | null }>(
      env.DB,
      `SELECT image_key FROM properties WHERE id = ?1 AND org_id = ?2 AND image_key IS NOT NULL
       UNION ALL
       SELECT image_key FROM buildings WHERE property_id = ?1 AND org_id = ?2 AND image_key IS NOT NULL`,
      id,
      orgId,
    );
    return rows.flatMap((r) => (r.image_key ? [r.image_key] : []));
  }
  return [];
}

export const deleteSql: Record<string, string> = {
  property: `DELETE FROM properties WHERE id = ? AND org_id = ?`,
  building: `DELETE FROM buildings WHERE id = ? AND org_id = ?`,
  part: `DELETE FROM building_parts WHERE id = ? AND org_id = ?`,
  floor: `DELETE FROM floors WHERE id = ? AND org_id = ?`,
  room: `DELETE FROM rooms WHERE id = ? AND org_id = ?`,
};

export type PortfolioKind = "property" | "building" | "part" | "floor" | "room";

/** Sletter stedet med alt under. Returnerer bildenøklene som skal fjernes fra R2. */
export async function deletePlace(env: Env, orgId: string, kind: PortfolioKind, id: string): Promise<string[]> {
  await assertCanEditEntity(env, orgId, kind, id, "Ressursen");
  if (kind === "property" || kind === "building") await clearLeasesForPlace(env, orgId, kind, id);
  const keys = await imageKeysToRemove(env, orgId, kind, id);
  const res = await env.DB.prepare(deleteSql[kind]!).bind(id, orgId).run();
  if (!res.meta.changes) throw notFound();
  return keys;
}

/** Flytter et bygg til en annen eiendom. Dokumenter, oppgaver og sider på bygget følger med. */
export async function moveBuilding(env: Env, orgId: string, id: string, propertyId: string) {
  assertCanEdit({ building_id: id });
  assertCanEdit({ property_id: propertyId });
  const target = await first(env.DB, `SELECT id FROM properties WHERE id = ? AND org_id = ?`, propertyId, orgId);
  if (!target) throw notFound("Eiendommen");
  const [moved] = await env.DB.batch([
    env.DB.prepare(`UPDATE buildings SET property_id = ?, updated_at = ? WHERE id = ? AND org_id = ?`).bind(propertyId, now(), id, orgId),
    env.DB.prepare(`UPDATE documents SET property_id = ? WHERE org_id = ? AND building_id = ?`).bind(propertyId, orgId, id),
    env.DB.prepare(`UPDATE tasks SET property_id = ? WHERE org_id = ? AND building_id = ?`).bind(propertyId, orgId, id),
    env.DB.prepare(`UPDATE artifacts SET property_id = ? WHERE org_id = ? AND building_id = ?`).bind(propertyId, orgId, id),
  ]);
  if (!moved?.meta.changes) throw notFound("Bygget");
}

