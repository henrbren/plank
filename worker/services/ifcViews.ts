import type { Env } from "../env";
import { assertCanEdit, scopeSql, sees } from "../lib/access";
import { all, first } from "../lib/db";
import { ApiError, badRequest, notFound } from "../lib/http";
import { now } from "../lib/util";
import { IFC_VIEW_MAX_PARTS, IFC_VIEW_PART_BYTES, type Federation } from "../../shared/ifc";

/**
 * Visningsfiler for samlet BIM-visning. Nettleseren konverterer IFC-filen én gang og laster opp
 * resultatet i deler; senere åpninger henter bare de kompakte filene. Bare redaktører kan skrive dem.
 * Hver opplasting får egen mappe, så en leser aldri får deler fra to forskjellige konverteringer.
 */
const prefix = (orgId: string, docId: string) => `orgs/${orgId}/ifc-views/${docId}/`;
const partKey = (orgId: string, docId: string, upload: string, part: number) => `${prefix(orgId, docId)}${upload}/${part}`;

type ViewRow = { version: number; upload: string; parts: number; bytes: number; created_at: number };

async function ifcDocument(env: Env, orgId: string, id: string) {
  const doc = await first<{ id: string; property_id: string | null; building_id: string | null }>(
    env.DB,
    `SELECT id, property_id, building_id FROM documents WHERE id = ? AND org_id = ? AND kind = 'ifc'`,
    id,
    orgId,
  );
  if (!doc || !sees(doc)) throw notFound("Modellen");
  return doc;
}

const viewRow = (env: Env, orgId: string, docId: string) =>
  first<ViewRow>(env.DB, `SELECT version, upload, parts, bytes, created_at FROM ifc_views WHERE document_id = ? AND org_id = ?`, docId, orgId);

/** Sletting av dokumentet tar med visningsfilene (filene slettes av cron via file_purges). */
export function queueIfcViewPurge(env: Env, orgId: string, docId: string): D1PreparedStatement[] {
  return [
    env.DB.prepare(`DELETE FROM ifc_views WHERE document_id = ? AND org_id = ?`).bind(docId, orgId),
    env.DB.prepare(`INSERT OR IGNORE INTO file_purges (prefix, created_at) VALUES (?, ?)`).bind(prefix(orgId, docId), now()),
  ];
}

/** Modellene i et bygg (pluss eiendommens felles modeller) eller på en hel eiendom */
export async function federation(env: Env, orgId: string, f: { property_id?: string; building_id?: string }): Promise<Federation> {
  let title: string;
  let propertyId: string | null;
  let buildingId: string | null = null;
  let where: string;
  const params: unknown[] = [];
  if (f.building_id) {
    const b = await first<{ id: string; name: string; property_id: string }>(env.DB, `SELECT id, name, property_id FROM buildings WHERE id = ? AND org_id = ?`, f.building_id, orgId);
    if (!b || !sees({ building_id: b.id, property_id: b.property_id })) throw notFound("Bygget");
    title = b.name;
    propertyId = b.property_id;
    buildingId = b.id;
    where = `(d.building_id = ? OR (d.building_id IS NULL AND d.property_id = ?))`;
    params.push(b.id, b.property_id);
  } else if (f.property_id) {
    const scope = scopeSql({ property: "id" });
    const p = await first<{ id: string; name: string }>(env.DB, `SELECT id, name FROM properties WHERE id = ? AND org_id = ? AND ${scope.sql}`, f.property_id, orgId, ...scope.params);
    if (!p) throw notFound("Eiendommen");
    title = p.name;
    propertyId = p.id;
    where = `(d.property_id = ? OR d.building_id IN (SELECT id FROM buildings WHERE property_id = ? AND org_id = ?))`;
    params.push(p.id, p.id, orgId);
  } else throw badRequest("Velg en eiendom eller et bygg");

  const scope = scopeSql({ building: "d.building_id", property: "d.property_id" });
  const rows = await all<
    Omit<Federation["models"][number], "view"> & { v_version: number | null; v_parts: number | null; v_bytes: number | null; v_created_at: number | null }
  >(
    env.DB,
    `SELECT d.id, d.title, d.filename, d.size, d.building_id, b.name AS building_name, d.created_at,
            v.version AS v_version, v.parts AS v_parts, v.bytes AS v_bytes, v.created_at AS v_created_at
     FROM documents d
     LEFT JOIN buildings b ON b.id = d.building_id AND b.org_id = d.org_id
     LEFT JOIN ifc_views v ON v.document_id = d.id AND v.org_id = d.org_id
     WHERE d.org_id = ? AND d.kind = 'ifc' AND ${where} AND ${scope.sql}
     ORDER BY d.building_id IS NOT NULL, b.name, d.title`,
    orgId,
    ...params,
    ...scope.params,
  );
  return {
    title,
    property_id: propertyId,
    building_id: buildingId,
    models: rows.map(({ v_version, v_parts, v_bytes, v_created_at, ...m }) => ({
      ...m,
      view: v_version != null ? { version: v_version, parts: v_parts!, bytes: v_bytes!, created_at: v_created_at! } : null,
    })),
  };
}

const partNumber = (raw: string) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n >= IFC_VIEW_MAX_PARTS) throw badRequest("Ugyldig del");
  return n;
};

const uploadId = (raw: unknown) => {
  if (typeof raw !== "string" || !/^[a-z0-9]{8,32}$/.test(raw)) throw badRequest("Ugyldig opplasting");
  return raw;
};

export async function readViewPart(env: Env, orgId: string, docId: string, rawPart: string): Promise<Response> {
  await ifcDocument(env, orgId, docId);
  const part = partNumber(rawPart);
  const row = await viewRow(env, orgId, docId);
  if (!row || part >= row.parts) throw notFound("Visningsfilen");
  const obj = await env.FILES.get(partKey(orgId, docId, row.upload, part));
  if (!obj) throw notFound("Visningsfilen");
  return new Response(obj.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(obj.size),
      // Klienten legger created_at i adressen, så en ny konvertering får ny adresse
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}

export async function writeViewPart(env: Env, orgId: string, docId: string, rawPart: string, rawUpload: unknown, req: Request) {
  const doc = await ifcDocument(env, orgId, docId);
  assertCanEdit(doc);
  const part = partNumber(rawPart);
  const upload = uploadId(rawUpload);
  const length = Number(req.headers.get("content-length"));
  if (!req.body || !Number.isFinite(length) || length <= 0) throw badRequest("Mangler innhold");
  if (length > IFC_VIEW_PART_BYTES) throw new ApiError(413, "Delen er for stor");
  await env.FILES.put(partKey(orgId, docId, upload, part), req.body, { httpMetadata: { contentType: "application/octet-stream" } });
}

/** Tar i bruk delene som er lastet opp. Alle delene må finnes, og forrige opplasting fjernes. */
export async function commitView(env: Env, orgId: string, docId: string, input: { version: number; upload: string; parts: number }) {
  const doc = await ifcDocument(env, orgId, docId);
  assertCanEdit(doc);
  const upload = uploadId(input.upload);
  const { version, parts } = input;
  if (!Number.isInteger(version) || version < 1 || version > 1000) throw badRequest("Ugyldig versjon");
  if (!Number.isInteger(parts) || parts < 1 || parts > IFC_VIEW_MAX_PARTS) throw badRequest("Ugyldig antall deler");
  const heads = await Promise.all(Array.from({ length: parts }, (_, i) => env.FILES.head(partKey(orgId, docId, upload, i))));
  if (heads.some((h) => !h)) throw badRequest("Ikke alle delene er lastet opp");
  const bytes = heads.reduce((sum, h) => sum + h!.size, 0);
  const old = await viewRow(env, orgId, docId);
  const t = now();
  await env.DB.prepare(
    `INSERT INTO ifc_views (document_id, org_id, version, upload, parts, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(document_id) DO UPDATE SET version = excluded.version, upload = excluded.upload, parts = excluded.parts, bytes = excluded.bytes, created_at = excluded.created_at
     WHERE ifc_views.org_id = excluded.org_id`,
  )
    .bind(docId, orgId, version, upload, parts, bytes, t)
    .run();
  if (old && old.upload !== upload) await env.FILES.delete(Array.from({ length: old.parts }, (_, i) => partKey(orgId, docId, old.upload, i)));
  return { version, parts, bytes, created_at: t };
}
