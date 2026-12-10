import { z } from "zod";
import type { Env } from "../env";
import { all, first } from "../lib/db";
import { inlineMime } from "../lib/documents";
import { ApiError, notFound } from "../lib/http";
import { now, randomToken } from "../lib/util";
import { partLabel, type ShareMode, type SharedDocument, type SharedFolder } from "../../shared/types";
import { shareModeOf } from "./artifacts";

export const shareInputSchema = z.object({
  mode: z.enum(["off", "login", "link"]).optional(),
  rotate: z.boolean().optional(),
});

type ShareTable = "documents" | "building_parts";

export interface ShareResult {
  share_mode: ShareMode;
  share_token: string | null;
  before: ShareMode;
  rotated: boolean;
}

/** Slår delingslenken av eller på. Lenken beholdes når modus byttes, og forsvinner når delingen slås av. */
export async function setShareLink(env: Env, table: ShareTable, orgId: string, id: string, input: z.infer<typeof shareInputSchema>): Promise<ShareResult> {
  const row = await first<{ share_mode: string | null; share_token: string | null }>(env.DB, `SELECT share_mode, share_token FROM ${table} WHERE id = ? AND org_id = ?`, id, orgId);
  if (!row) throw notFound(table === "documents" ? "Dokumentet" : "Seksjonen");
  const before = shareModeOf(row.share_mode);
  const mode = input.mode ?? before;
  let token = row.share_token;
  if (mode === "off") token = null;
  else if (!token || input.rotate) token = randomToken(24);
  await env.DB.prepare(`UPDATE ${table} SET share_mode = ?, share_token = ?, updated_at = ? WHERE id = ? AND org_id = ?`).bind(mode, token, now(), id, orgId).run();
  return { share_mode: mode, share_token: token, before, rotated: Boolean(input.rotate && row.share_token && token !== row.share_token) };
}

/** Tekst til aktivitetsloggen, eller null når ingenting endret seg */
export function shareSummary(res: ShareResult, what: string): string | null {
  if (res.share_mode !== res.before) {
    if (res.share_mode === "off") return `Sluttet å dele ${what}`;
    return res.share_mode === "login" ? `Delte ${what} med innloggede` : `Delte ${what} med alle som har lenken`;
  }
  return res.rotated ? `Byttet delingslenke for ${what}` : null;
}

function requireMode(raw: unknown, userId: string | null, what: string): Exclude<ShareMode, "off"> {
  const mode = shareModeOf(raw);
  if (mode === "off") throw notFound("Lenken");
  if (mode === "login" && !userId) throw new ApiError(401, `Du må logge inn for å se ${what}`);
  return mode;
}

// ─── Enkeltdokument ──────────────────────────────────────────────────────────

type SharedDocRow = {
  id: string;
  org_id: string;
  title: string;
  filename: string;
  mime: string;
  size: number;
  kind: SharedDocument["kind"];
  r2_key: string;
  share_mode: string;
  created_at: number;
  org_name: string;
  building_name: string | null;
  property_name: string | null;
  part_name: string | null;
  part_number: string | null;
};

export async function sharedDocument(env: Env, token: string, userId: string | null): Promise<{ row: SharedDocRow; doc: SharedDocument }> {
  const row = await first<SharedDocRow>(
    env.DB,
    `SELECT d.id, d.org_id, d.title, d.filename, d.mime, d.size, d.kind, d.r2_key, d.share_mode, d.created_at, o.name AS org_name,
       b.name AS building_name, p.name AS property_name, s.name AS part_name, s.number AS part_number
     FROM documents d JOIN orgs o ON o.id = d.org_id
     LEFT JOIN buildings b ON b.id = d.building_id LEFT JOIN properties p ON p.id = d.property_id LEFT JOIN building_parts s ON s.id = d.part_id
     WHERE d.share_token = ?`,
    token,
  );
  if (!row) throw notFound("Lenken");
  const mode = requireMode(row.share_mode, userId, "dokumentet");
  const part = row.part_name ? partLabel({ name: row.part_name, number: row.part_number }) : null;
  return {
    row,
    doc: {
      title: row.title,
      filename: row.filename,
      mime: row.mime,
      size: row.size,
      kind: row.kind,
      inline: inlineMime(row.filename, row.mime) != null,
      orgName: row.org_name,
      place: [row.building_name ?? row.property_name, part].filter(Boolean).join(" › ") || null,
      created_at: row.created_at,
      mode,
    },
  };
}

// ─── Seksjonsmappe ───────────────────────────────────────────────────────────

type PartBrief = { id: string; parent_id: string | null; name: string; number: string | null };

/** Seksjonen og enhetene under den, og seksjonene den selv ligger under */
function family(parts: PartBrief[], id: string): { below: Set<string>; above: Set<string> } {
  const below = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of parts) if (p.parent_id && below.has(p.parent_id) && !below.has(p.id)) below.add(p.id), (grew = true);
  }
  const above = new Set<string>();
  const byId = new Map(parts.map((p) => [p.id, p]));
  for (let p = byId.get(id); p?.parent_id && !above.has(p.parent_id) && !below.has(p.parent_id); p = byId.get(p.parent_id)) above.add(p.parent_id);
  return { below, above };
}

type FolderDocRow = {
  id: string;
  title: string;
  filename: string;
  mime: string;
  size: number;
  kind: SharedFolder["documents"][number]["kind"];
  r2_key: string;
  created_at: number;
  part_id: string | null;
  floor_name: string | null;
  room_name: string | null;
  room_number: string | null;
};

/**
 * Dokumentene i mappen: på seksjonen og enhetene under den, og fellesdokumenter.
 * Felles er dokumenter på seksjonene over, på bygget uten seksjon, og på eiendommen uten bygg.
 * Dokumenter på et rom hører til rommets seksjon. Avtaler er felles bare når de ligger på en seksjon over.
 */
export async function folderDocuments(env: Env, orgId: string, part: { id: string; building_id: string; property_id: string }) {
  const parts = await all<PartBrief>(env.DB, `SELECT id, parent_id, name, number FROM building_parts WHERE building_id = ? AND org_id = ?`, part.building_id, orgId);
  const { below, above } = family(parts, part.id);
  const names = new Map(parts.map((p) => [p.id, partLabel(p)]));
  const rows = await all<FolderDocRow>(
    env.DB,
    `SELECT * FROM (
       SELECT d.id, d.title, d.filename, d.mime, d.size, d.kind, d.r2_key, d.created_at,
         COALESCE(d.part_id, r.part_id) AS part_id, f.name AS floor_name, r.name AS room_name, r.number AS room_number
       FROM documents d LEFT JOIN floors f ON f.id = d.floor_id LEFT JOIN rooms r ON r.id = d.room_id
       WHERE d.org_id = ? AND d.kind != 'ifc' AND (d.building_id = ? OR (d.building_id IS NULL AND d.property_id = ?))
     ) x
     WHERE x.part_id IN (SELECT value FROM json_each(?)) OR (x.part_id IS NULL AND x.kind != 'avtale')
     ORDER BY x.created_at DESC LIMIT 1000`,
    orgId,
    part.building_id,
    part.property_id,
    JSON.stringify([...below, ...above]),
  );
  return rows.map((d) => {
    const group: "section" | "common" = d.part_id && below.has(d.part_id) ? "section" : "common";
    const room = d.room_name ? (d.room_number ? `${d.room_number} ${d.room_name}` : d.room_name) : null;
    const place = d.part_id && d.part_id !== part.id ? (names.get(d.part_id) ?? null) : (room ?? d.floor_name);
    return { row: d, group, place };
  });
}

export async function sharedFolder(env: Env, token: string, userId: string | null): Promise<{ folder: SharedFolder; files: Map<string, FolderDocRow> }> {
  const part = await first<{
    id: string;
    org_id: string;
    building_id: string;
    kind: string;
    name: string;
    number: string | null;
    share_mode: string;
    building_name: string;
    property_id: string;
    property_name: string;
    address: string | null;
    org_name: string;
  }>(
    env.DB,
    `SELECT s.id, s.org_id, s.building_id, s.kind, s.name, s.number, s.share_mode, b.name AS building_name, b.property_id, p.name AS property_name, p.address, o.name AS org_name
     FROM building_parts s JOIN buildings b ON b.id = s.building_id JOIN properties p ON p.id = b.property_id JOIN orgs o ON o.id = s.org_id
     WHERE s.share_token = ?`,
    token,
  );
  if (!part) throw notFound("Lenken");
  const mode = requireMode(part.share_mode, userId, "mappen");
  const docs = await folderDocuments(env, part.org_id, part);
  return {
    folder: {
      orgName: part.org_name,
      title: partLabel(part),
      kind: part.kind,
      building: part.building_name,
      property: part.property_name,
      address: part.address,
      mode,
      documents: docs.map(({ row, group, place }) => ({
        id: row.id,
        title: row.title,
        filename: row.filename,
        kind: row.kind,
        size: row.size,
        inline: inlineMime(row.filename, row.mime) != null,
        created_at: row.created_at,
        group,
        place,
      })),
    },
    files: new Map(docs.map(({ row }) => [row.id, row])),
  };
}

/** Slår på deling for alle seksjoner i et bygg og gir lenkene tilbake, f.eks. til en liste for utsending. */
export async function shareBuildingParts(env: Env, orgId: string, buildingId: string, mode: Exclude<ShareMode, "off">) {
  const parts = await all<{ id: string; share_token: string | null }>(env.DB, `SELECT id, share_token FROM building_parts WHERE building_id = ? AND org_id = ?`, buildingId, orgId);
  const t = now();
  const stmts = parts.map((p) =>
    env.DB.prepare(`UPDATE building_parts SET share_mode = ?, share_token = ?, updated_at = ? WHERE id = ?`).bind(mode, p.share_token ?? randomToken(24), t, p.id),
  );
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return parts.length;
}
