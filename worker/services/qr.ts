import type { Env } from "../env";
import { all, first } from "../lib/db";
import { assertCanEdit, currentAccess, loadAccess, sees, type MembershipAccessRow } from "../lib/access";
import { logActivity } from "../lib/activity";
import { emailFrom } from "../lib/brand";
import { inlineMime } from "../lib/documents";
import { emailConfigured, faultReportEmail, sendEmail } from "../lib/email";
import { ApiError, badRequest, notFound } from "../lib/http";
import { newId, now, randomToken, truncate } from "../lib/util";
import { BRANDS, type BrandId } from "../../shared/brand";
import { SUPPLIER_PORTAL } from "../../shared/features";
import {
  partLabel,
  QR_TARGET_LABEL,
  type Component,
  type QrCode,
  type QrDocument,
  type QrHistoryItem,
  type QrMemberView,
  type QrScan,
  type QrTargetType,
  type ShareMode,
  type Task,
} from "../../shared/types";
import { setArtifactShare, shareModeOf } from "./artifacts";
import { getComponent, updateComponent } from "./components";
import { createTask } from "./tasks";
import { storeUpload } from "./uploads";

type Loc = { property_id: string | null; building_id: string | null; part_id: string | null; floor_id: string | null; room_id: string | null };

export interface QrTarget {
  type: QrTargetType;
  id: string;
  name: string;
  place: string | null;
  loc: Loc;
  component_id: string | null;
}

interface QrRow {
  id: string;
  org_id: string;
  code: string;
  target_type: QrTargetType;
  target_id: string;
  share_mode: string;
  allow_reports: number;
  artifact_id: string | null;
  scans: number;
  last_scanned_at: number | null;
  created_at: number;
}

export const QR_TARGETS = Object.keys(QR_TARGET_LABEL) as QrTargetType[];
const MAX_BULK = 1500;
const MAX_PHOTOS = 4;
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

const path = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" › ") || null;
const NO_LOC: Loc = { property_id: null, building_id: null, part_id: null, floor_id: null, room_id: null };
const key = (type: string, id: string) => `${type}:${id}`;

// ─── Mål: stedet eller komponenten merket sitter på ──────────────────────────

/** Slår opp navn, plassering og sted for mange mål med én spørring per type */
export async function resolveTargets(env: Env, orgId: string, items: { type: QrTargetType; id: string }[]): Promise<Map<string, QrTarget>> {
  const out = new Map<string, QrTarget>();
  const ids = (type: QrTargetType) => JSON.stringify([...new Set(items.filter((i) => i.type === type).map((i) => i.id))]);
  const has = (type: QrTargetType) => items.some((i) => i.type === type);
  const IN = `IN (SELECT value FROM json_each(?))`;

  if (has("property")) {
    for (const p of await all<{ id: string; name: string }>(env.DB, `SELECT id, name FROM properties WHERE org_id = ? AND id ${IN}`, orgId, ids("property"))) {
      out.set(key("property", p.id), { type: "property", id: p.id, name: p.name, place: null, loc: { ...NO_LOC, property_id: p.id }, component_id: null });
    }
  }
  if (has("building")) {
    const rows = await all<{ id: string; name: string; property_id: string; property_name: string }>(
      env.DB,
      `SELECT b.id, b.name, b.property_id, p.name AS property_name FROM buildings b JOIN properties p ON p.id = b.property_id WHERE b.org_id = ? AND b.id ${IN}`,
      orgId,
      ids("building"),
    );
    for (const b of rows) {
      out.set(key("building", b.id), {
        type: "building",
        id: b.id,
        name: b.name,
        place: b.property_name !== b.name ? b.property_name : null,
        loc: { ...NO_LOC, property_id: b.property_id, building_id: b.id },
        component_id: null,
      });
    }
  }
  if (has("part")) {
    const rows = await all<{ id: string; name: string; number: string | null; building_id: string; property_id: string; building_name: string }>(
      env.DB,
      `SELECT s.id, s.name, s.number, s.building_id, b.property_id, b.name AS building_name FROM building_parts s JOIN buildings b ON b.id = s.building_id WHERE s.org_id = ? AND s.id ${IN}`,
      orgId,
      ids("part"),
    );
    for (const s of rows) {
      out.set(key("part", s.id), {
        type: "part",
        id: s.id,
        name: partLabel(s),
        place: s.building_name,
        loc: { ...NO_LOC, property_id: s.property_id, building_id: s.building_id, part_id: s.id },
        component_id: null,
      });
    }
  }
  if (has("floor")) {
    const rows = await all<{ id: string; name: string; building_id: string; property_id: string; building_name: string }>(
      env.DB,
      `SELECT f.id, f.name, f.building_id, b.property_id, b.name AS building_name FROM floors f JOIN buildings b ON b.id = f.building_id WHERE f.org_id = ? AND f.id ${IN}`,
      orgId,
      ids("floor"),
    );
    for (const f of rows) {
      out.set(key("floor", f.id), {
        type: "floor",
        id: f.id,
        name: f.name,
        place: f.building_name,
        loc: { ...NO_LOC, property_id: f.property_id, building_id: f.building_id, floor_id: f.id },
        component_id: null,
      });
    }
  }
  if (has("room")) {
    const rows = await all<{ id: string; name: string; number: string | null; building_id: string; floor_id: string; part_id: string | null; property_id: string; building_name: string; floor_name: string }>(
      env.DB,
      `SELECT r.id, r.name, r.number, r.building_id, r.floor_id, r.part_id, b.property_id, b.name AS building_name, f.name AS floor_name
       FROM rooms r JOIN buildings b ON b.id = r.building_id JOIN floors f ON f.id = r.floor_id WHERE r.org_id = ? AND r.id ${IN}`,
      orgId,
      ids("room"),
    );
    for (const r of rows) {
      out.set(key("room", r.id), {
        type: "room",
        id: r.id,
        name: r.number && !r.name.includes(r.number) ? `${r.number} ${r.name}` : r.name,
        place: path(r.building_name, r.floor_name),
        loc: { property_id: r.property_id, building_id: r.building_id, part_id: r.part_id, floor_id: r.floor_id, room_id: r.id },
        component_id: null,
      });
    }
  }
  if (has("component")) {
    const rows = await all<{
      id: string;
      name: string;
      building_id: string | null;
      part_id: string | null;
      floor_id: string | null;
      room_id: string | null;
      property_id: string | null;
      building_name: string | null;
      floor_name: string | null;
      room_name: string | null;
      room_number: string | null;
    }>(
      env.DB,
      `SELECT c.id, c.name, c.building_id, c.part_id, c.floor_id, c.room_id, b.property_id, b.name AS building_name, f.name AS floor_name, r.name AS room_name, r.number AS room_number
       FROM components c LEFT JOIN buildings b ON b.id = c.building_id LEFT JOIN floors f ON f.id = c.floor_id LEFT JOIN rooms r ON r.id = c.room_id
       WHERE c.org_id = ? AND c.id ${IN}`,
      orgId,
      ids("component"),
    );
    for (const c of rows) {
      const room = c.room_name ? (c.room_number && !c.room_name.includes(c.room_number) ? `${c.room_number} ${c.room_name}` : c.room_name) : null;
      out.set(key("component", c.id), {
        type: "component",
        id: c.id,
        name: c.name,
        place: path(c.building_name, c.floor_name, room),
        loc: { property_id: c.property_id, building_id: c.building_id, part_id: c.part_id, floor_id: c.floor_id, room_id: c.room_id },
        component_id: c.id,
      });
    }
  }
  return out;
}

async function resolveTarget(env: Env, orgId: string, type: QrTargetType, id: string): Promise<QrTarget | null> {
  return (await resolveTargets(env, orgId, [{ type, id }])).get(key(type, id)) ?? null;
}

function toQrCode(row: QrRow, target: QrTarget, artifactTitle: string | null): QrCode {
  return {
    id: row.id,
    code: row.code,
    target_type: row.target_type,
    target_id: row.target_id,
    share_mode: shareModeOf(row.share_mode),
    allow_reports: row.allow_reports === 1,
    artifact_id: row.artifact_id,
    artifact_title: artifactTitle,
    scans: row.scans,
    last_scanned_at: row.last_scanned_at,
    created_at: row.created_at,
    name: target.name,
    place: target.place,
  };
}

// ─── Innhold på stedet ───────────────────────────────────────────────────────

const COLUMN: Record<QrTargetType, string> = {
  property: "property_id",
  building: "building_id",
  part: "part_id",
  floor: "floor_id",
  room: "room_id",
  component: "component_id",
};

type DocRow = { id: string; title: string; filename: string; mime: string; kind: QrDocument["kind"]; size: number; created_at: number; r2_key: string; task_id: string | null };

const toDoc = (d: DocRow): QrDocument => ({
  id: d.id,
  title: d.title,
  filename: d.filename,
  mime: d.mime,
  kind: d.kind,
  size: d.size,
  inline: inlineMime(d.filename, d.mime) != null,
  created_at: d.created_at,
});

/** Dokumentene på stedet. I et rom også dokumentasjonen til komponentene der. Avtaler deles ikke utenfor organisasjonen. */
export async function targetDocuments(env: Env, orgId: string, target: QrTarget, opts: { outside: boolean; docId?: string }): Promise<DocRow[]> {
  const where =
    target.type === "room"
      ? `(d.room_id = ? OR d.component_id IN (SELECT id FROM components WHERE org_id = d.org_id AND room_id = ?))`
      : `d.${COLUMN[target.type]} = ?`;
  const params: unknown[] = target.type === "room" ? [target.id, target.id] : [target.id];
  return all<DocRow>(
    env.DB,
    `SELECT d.id, d.title, d.filename, d.mime, d.kind, d.size, d.created_at, d.r2_key, d.task_id FROM documents d
     WHERE d.org_id = ? AND d.kind != 'ifc' AND d.task_id IS NULL AND ${where}${opts.outside ? ` AND d.kind != 'avtale'` : ""}${opts.docId ? ` AND d.id = ?` : ""}
     ORDER BY CASE d.kind WHEN 'brukermanual' THEN 0 WHEN 'fdv' THEN 1 WHEN 'produktdatablad' THEN 2 WHEN 'sertifikat' THEN 3 ELSE 4 END, d.created_at DESC
     LIMIT 300`,
    orgId,
    ...params,
    ...(opts.docId ? [opts.docId] : []),
  );
}

async function targetTasks(env: Env, orgId: string, target: QrTarget): Promise<Task[]> {
  return all<Task>(
    env.DB,
    `SELECT t.*, c.name AS component_name FROM tasks t LEFT JOIN components c ON c.id = t.component_id
     WHERE t.org_id = ? AND t.status IN ('open', 'in_progress') AND t.${COLUMN[target.type]} = ?
     ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.due_date IS NULL, t.due_date, t.created_at DESC
     LIMIT 50`,
    orgId,
    target.id,
  );
}

async function targetHistory(env: Env, orgId: string, target: QrTarget): Promise<QrHistoryItem[]> {
  const [own, tasks] = await Promise.all([
    all<{ id: string; created_at: number; actor_name: string | null; summary: string | null }>(
      env.DB,
      `SELECT id, created_at, actor_name, summary FROM activity
       WHERE entity_type = ? AND entity_id = ? AND org_id = ? AND action NOT LIKE 'qr.%' ORDER BY created_at DESC LIMIT 15`,
      target.type,
      target.id,
      orgId,
    ),
    all<{ id: string; created_at: number; actor_name: string | null; summary: string | null }>(
      env.DB,
      `SELECT a.id, a.created_at, a.actor_name, a.summary FROM activity a
       WHERE a.entity_type = 'task' AND a.entity_id IN (SELECT id FROM tasks WHERE org_id = ? AND ${COLUMN[target.type]} = ? ORDER BY updated_at DESC LIMIT 40)
       ORDER BY a.created_at DESC LIMIT 15`,
      orgId,
      target.id,
    ),
  ]);
  return [...own, ...tasks]
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 15)
    .map((a) => ({ id: a.id, at: a.created_at, who: a.actor_name, summary: a.summary ?? "" }));
}

async function targetComponents(env: Env, orgId: string, target: QrTarget) {
  if (target.type === "component" || target.type === "property") return [];
  return all<Pick<Component, "id" | "name" | "tfm" | "next_service_at" | "condition">>(
    env.DB,
    `SELECT id, name, tfm, next_service_at, condition FROM components WHERE org_id = ? AND ${COLUMN[target.type]} = ? ORDER BY next_service_at IS NULL, next_service_at, name LIMIT 100`,
    orgId,
    target.id,
  );
}

// ─── Administrasjon ──────────────────────────────────────────────────────────

const ARTIFACT_TITLE = `(SELECT title FROM artifacts a WHERE a.id = q.artifact_id) AS artifact_title`;

export async function listQrCodes(env: Env, orgId: string, filter: { building_id?: string } = {}): Promise<QrCode[]> {
  const rows = await all<QrRow & { artifact_title: string | null }>(env.DB, `SELECT q.*, ${ARTIFACT_TITLE} FROM qr_codes q WHERE q.org_id = ? ORDER BY q.created_at`, orgId);
  const targets = await resolveTargets(env, orgId, rows.map((r) => ({ type: r.target_type, id: r.target_id })));
  return rows.flatMap((r) => {
    const t = targets.get(key(r.target_type, r.target_id));
    if (!t || !sees(t.loc)) return [];
    if (filter.building_id && t.loc.building_id !== filter.building_id) return [];
    return [toQrCode(r, t, r.artifact_title)];
  });
}

/** QR-koden for et mål. Lages første gang noen ber om den. */
export async function qrFor(env: Env, orgId: string, type: QrTargetType, id: string, userId: string | null): Promise<QrCode> {
  const target = await resolveTarget(env, orgId, type, id);
  if (!target || !sees(target.loc)) throw notFound(QR_TARGET_LABEL[type]);
  let row = await first<QrRow & { artifact_title: string | null }>(
    env.DB,
    `SELECT q.*, ${ARTIFACT_TITLE} FROM qr_codes q WHERE q.org_id = ? AND q.target_type = ? AND q.target_id = ?`,
    orgId,
    type,
    id,
  );
  if (!row) {
    assertCanEdit(target.loc);
    const t = now();
    await env.DB.prepare(
      `INSERT OR IGNORE INTO qr_codes (id, org_id, code, target_type, target_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(newId("qr"), orgId, randomToken(9), type, id, userId, t, t)
      .run();
    row = await first<QrRow & { artifact_title: string | null }>(
      env.DB,
      `SELECT q.*, ${ARTIFACT_TITLE} FROM qr_codes q WHERE q.org_id = ? AND q.target_type = ? AND q.target_id = ?`,
      orgId,
      type,
      id,
    );
    if (!row) throw new ApiError(500, "Klarte ikke å lage QR-koden");
  }
  return withInherited(env, orgId, toQrCode(row, target, row.artifact_title), target);
}

/** Lager QR-koder for et helt bygg på én gang, til utskrift av merker */
export async function bulkQrCodes(
  env: Env,
  orgId: string,
  input: { building_id: string; types: QrTargetType[]; share_mode?: ShareMode; allow_reports?: boolean },
  userId: string | null,
): Promise<QrCode[]> {
  const building = await resolveTarget(env, orgId, "building", input.building_id);
  if (!building || !sees(building.loc)) throw notFound("Bygget");
  assertCanEdit(building.loc);
  const types = new Set(input.types);
  const wanted: { type: QrTargetType; id: string }[] = [];
  if (types.has("building")) wanted.push({ type: "building", id: building.id });
  for (const type of ["part", "floor", "room", "component"] as const) {
    if (!types.has(type)) continue;
    const table = { part: "building_parts", floor: "floors", room: "rooms", component: "components" }[type];
    const rows = await all<{ id: string }>(env.DB, `SELECT id FROM ${table} WHERE org_id = ? AND building_id = ? LIMIT ?`, orgId, building.id, MAX_BULK);
    wanted.push(...rows.map((r) => ({ type, id: r.id })));
  }
  if (wanted.length > MAX_BULK) throw badRequest(`For mange merker på én gang (maks ${MAX_BULK}). Velg færre typer.`);
  const t = now();
  const fresh = wanted.map((w) => ({ id: newId("qr"), code: randomToken(9), type: w.type, target: w.id }));
  for (let i = 0; i < fresh.length; i += 400) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO qr_codes (id, org_id, code, target_type, target_id, share_mode, allow_reports, created_by, created_at, updated_at)
       SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.code'), json_extract(value, '$.type'), json_extract(value, '$.target'), ?, ?, ?, ?, ?
       FROM json_each(?)`,
    )
      .bind(orgId, input.share_mode ?? "off", input.allow_reports ? 1 : 0, userId, t, t, JSON.stringify(fresh.slice(i, i + 400)))
      .run();
  }
  const wantedKeys = new Set(wanted.map((w) => key(w.type, w.id)));
  return (await listQrCodes(env, orgId, { building_id: building.id })).filter((q) => wantedKeys.has(key(q.target_type, q.target_id)));
}

const RANK: Record<ShareMode, number> = { off: 0, login: 1, link: 2 };

const ABOVE: [QrTargetType, keyof Loc][] = [
  ["property", "property_id"],
  ["building", "building_id"],
  ["part", "part_id"],
  ["floor", "floor_id"],
  ["room", "room_id"],
];

/**
 * Det mest åpne merket over målet. Den som deler bygget med alle, forventer at merkene i bygget også gjør det,
 * og dokumentene der er allerede synlige fra merket på bygget.
 */
async function inheritedShare(env: Env, orgId: string, target: QrTarget): Promise<{ mode: ShareMode; from: QrTargetType } | null> {
  const keys = ABOVE.flatMap(([type, col]) => {
    const id = target.loc[col];
    return id && !(type === target.type && id === target.id) ? [key(type, id)] : [];
  });
  if (!keys.length) return null;
  const rows = await all<{ target_type: QrTargetType; share_mode: string }>(
    env.DB,
    `SELECT target_type, share_mode FROM qr_codes WHERE org_id = ? AND target_type || ':' || target_id IN (SELECT value FROM json_each(?))`,
    orgId,
    JSON.stringify(keys),
  );
  let best: { mode: ShareMode; from: QrTargetType } | null = null;
  for (const r of rows) {
    const mode = shareModeOf(r.share_mode);
    if (mode !== "off" && (!best || RANK[mode] > RANK[best.mode])) best = { mode, from: r.target_type };
  }
  return best;
}

async function effectiveShare(env: Env, orgId: string, row: QrRow, target: QrTarget): Promise<ShareMode> {
  const own = shareModeOf(row.share_mode);
  if (own === "link") return own;
  const above = await inheritedShare(env, orgId, target);
  return above && RANK[above.mode] > RANK[own] ? above.mode : own;
}

async function withInherited(env: Env, orgId: string, qr: QrCode, target: QrTarget): Promise<QrCode> {
  const above = await inheritedShare(env, orgId, target);
  return { ...qr, inherited: above && RANK[above.mode] > RANK[qr.share_mode] ? above : null };
}

export async function updateQrCode(
  env: Env,
  orgId: string,
  id: string,
  patch: { share_mode?: ShareMode; allow_reports?: boolean; artifact_id?: string | null; rotate?: boolean },
): Promise<QrCode> {
  const row = await first<QrRow>(env.DB, `SELECT * FROM qr_codes WHERE id = ? AND org_id = ?`, id, orgId);
  if (!row) throw notFound("QR-koden");
  const target = await resolveTarget(env, orgId, row.target_type, row.target_id);
  if (!target || !sees(target.loc)) throw notFound("QR-koden");
  assertCanEdit(target.loc);
  const mode = patch.share_mode ?? shareModeOf(row.share_mode);
  const artifactId = patch.artifact_id === undefined ? row.artifact_id : patch.artifact_id;
  if (artifactId) {
    const a = await first<{ share_mode: string | null }>(env.DB, `SELECT share_mode FROM artifacts WHERE id = ? AND org_id = ?`, artifactId, orgId);
    if (!a) throw notFound("Siden");
    // Siden følger merket: den som får se merket, får se siden
    if (RANK[shareModeOf(a.share_mode)] < RANK[mode]) await setArtifactShare(env, orgId, artifactId, { mode });
  }
  await env.DB.prepare(`UPDATE qr_codes SET share_mode = ?, allow_reports = ?, artifact_id = ?, code = ?, updated_at = ? WHERE id = ?`)
    .bind(mode, (patch.allow_reports ?? row.allow_reports === 1) ? 1 : 0, artifactId, patch.rotate ? randomToken(9) : row.code, now(), id)
    .run();
  const updated = await first<QrRow & { artifact_title: string | null }>(env.DB, `SELECT q.*, ${ARTIFACT_TITLE} FROM qr_codes q WHERE q.id = ?`, id);
  return withInherited(env, orgId, toQrCode(updated!, target, updated!.artifact_title), target);
}

export async function deleteQrCode(env: Env, orgId: string, id: string): Promise<QrCode> {
  const row = await first<QrRow>(env.DB, `SELECT * FROM qr_codes WHERE id = ? AND org_id = ?`, id, orgId);
  if (!row) throw notFound("QR-koden");
  const target = await resolveTarget(env, orgId, row.target_type, row.target_id);
  if (target) assertCanEdit(target.loc);
  else assertCanEdit();
  await env.DB.prepare(`DELETE FROM qr_codes WHERE id = ?`).bind(id).run();
  return toQrCode(row, target ?? { type: row.target_type, id: row.target_id, name: "Slettet", place: null, loc: NO_LOC, component_id: null }, null);
}

// ─── Skanning ────────────────────────────────────────────────────────────────

async function scanned(env: Env, code: string) {
  const row = await first<QrRow & { org_name: string }>(env.DB, `SELECT q.*, o.name AS org_name FROM qr_codes q JOIN orgs o ON o.id = q.org_id WHERE q.code = ?`, code);
  if (!row) throw notFound("QR-koden");
  const target = await resolveTarget(env, row.org_id, row.target_type, row.target_id);
  if (!target) throw new ApiError(404, "Dette QR-merket er ikke i bruk lenger. Stedet eller komponenten er slettet.");
  return { row, target };
}

function componentInfo(c: Component | null) {
  if (!c) return null;
  const { manufacturer, model, tfm, ns3451, last_service_at, next_service_at, service_interval_months, condition } = c;
  return { manufacturer, model, tfm, ns3451, last_service_at, next_service_at, service_interval_months, condition };
}

/** Er brukeren medlem og ser stedet? */
async function memberSees(env: Env, orgId: string, userId: string, loc: Loc): Promise<boolean> {
  const m = await first<MembershipAccessRow & { suspended_at: number | null }>(
    env.DB,
    `SELECT m.role, m.can_edit, m.scope, m.expires_at, o.suspended_at FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.org_id = ? AND m.user_id = ?`,
    orgId,
    userId,
  );
  if (!m || m.suspended_at || (m.role === "member" && m.expires_at && m.expires_at <= now())) return false;
  return sees(loc, await loadAccess(env, orgId, userId, m));
}

/** Det alle som skanner får se. Medlemmer får i tillegg medlemsvisningen. */
export async function scanQr(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, code: string, userId: string | null): Promise<QrScan> {
  const { row, target } = await scanned(env, code);
  ctx.waitUntil(
    env.DB.prepare(`UPDATE qr_codes SET scans = scans + 1, last_scanned_at = ? WHERE id = ?`)
      .bind(now(), row.id)
      .run()
      .catch(() => undefined),
  );
  const member = userId ? await memberSees(env, row.org_id, userId, target.loc) : false;
  const supplier =
    SUPPLIER_PORTAL && userId && !member
      ? await first<{ id: string; name: string }>(
          env.DB,
          `SELECT s.id, s.name FROM supplier_members sm JOIN suppliers s ON s.id = sm.supplier_id
           JOIN supplier_links l ON l.supplier_id = s.id AND l.org_id = ? AND l.status = 'active'
           WHERE sm.user_id = ? LIMIT 1`,
          row.org_id,
          userId,
        )
      : null;
  const mode = member ? "off" : await effectiveShare(env, row.org_id, row, target);
  const opens = member || mode === "link" || (mode === "login" && Boolean(userId));
  const docs = opens && !member ? (await targetDocuments(env, row.org_id, target, { outside: true })).map(toDoc) : null;
  const component = opens && target.type === "component" ? await first<Component>(env.DB, `SELECT * FROM components WHERE id = ? AND org_id = ?`, target.id, row.org_id) : null;

  let page: QrScan["page"] = null;
  if (row.artifact_id && opens) {
    const a = await first<{ id: string; title: string; share_mode: string | null; share_token: string | null }>(
      env.DB,
      `SELECT id, title, share_mode, share_token FROM artifacts WHERE id = ? AND org_id = ?`,
      row.artifact_id,
      row.org_id,
    );
    const shared = a && a.share_token && (shareModeOf(a.share_mode) === "link" || (shareModeOf(a.share_mode) === "login" && userId));
    if (a && member) page = { title: a.title, url: `/o/${row.org_id}/artifacts/${a.id}` };
    else if (a && shared) page = { title: a.title, url: `/s/${a.share_token}` };
  }

  return {
    code: row.code,
    orgName: row.org_name,
    type: target.type,
    name: target.name,
    place: target.place,
    component: componentInfo(component),
    loggedIn: Boolean(userId),
    member: member ? { orgId: row.org_id } : null,
    supplier: supplier ? { ...supplier, orgId: row.org_id } : null,
    documents: docs,
    loginForDocuments: !userId && mode === "login",
    page,
    allowReports: row.allow_reports === 1,
  };
}

/** Et dokument noen utenfor organisasjonen åpner fra merket */
export async function scannedDocument(env: Env, code: string, docId: string, userId: string | null) {
  const { row, target } = await scanned(env, code);
  const member = userId ? await memberSees(env, row.org_id, userId, target.loc) : false;
  const mode = member ? "off" : await effectiveShare(env, row.org_id, row, target);
  if (!member && mode === "off") throw notFound("Dokumentet");
  if (!member && mode === "login" && !userId) throw new ApiError(401, "Logg inn for å se dokumentet");
  const [doc] = await targetDocuments(env, row.org_id, target, { outside: !member, docId });
  if (!doc) throw notFound("Dokumentet");
  return doc;
}

/** Skannesiden for medlemmer. Kalles innenfor requireOrg, så tilgangen gjelder. */
export async function qrMemberView(env: Env, orgId: string, code: string): Promise<QrMemberView> {
  const row = await first<QrRow & { artifact_title: string | null }>(env.DB, `SELECT q.*, ${ARTIFACT_TITLE} FROM qr_codes q WHERE q.code = ? AND q.org_id = ?`, code, orgId);
  if (!row) throw notFound("QR-koden");
  const target = await resolveTarget(env, orgId, row.target_type, row.target_id);
  if (!target) throw new ApiError(404, "Dette QR-merket er ikke i bruk lenger. Stedet eller komponenten er slettet.");
  if (!sees(target.loc)) throw notFound("Stedet");
  const [component, components, docs, tasks, history] = await Promise.all([
    target.type === "component" ? getComponent(env, orgId, target.id) : Promise.resolve(null),
    targetComponents(env, orgId, target),
    targetDocuments(env, orgId, target, { outside: false }),
    targetTasks(env, orgId, target),
    targetHistory(env, orgId, target),
  ]);
  const photoRows = tasks.length
    ? await all<DocRow>(
        env.DB,
        `SELECT id, title, filename, mime, kind, size, created_at, r2_key, task_id FROM documents WHERE org_id = ? AND task_id IN (SELECT value FROM json_each(?)) ORDER BY created_at`,
        orgId,
        JSON.stringify(tasks.map((t) => t.id)),
      )
    : [];
  const photos: Record<string, QrDocument[]> = {};
  for (const p of photoRows) (photos[p.task_id!] ??= []).push(toDoc(p));
  return {
    qr: toQrCode(row, target, row.artifact_title),
    canEdit: currentAccess().canEdit,
    loc: { ...target.loc, component_id: target.component_id },
    component,
    components,
    documents: docs.map(toDoc),
    tasks,
    photos,
    history,
  };
}

// ─── Melding og service ──────────────────────────────────────────────────────

export interface FaultInput {
  text: string;
  name?: string | null;
  contact?: string | null;
  photos: File[];
}

/** Lager et avvik på stedet, med bilder. Uten innlogget medlem varsles eierne. */
export async function reportFault(
  env: Env,
  ctx: { waitUntil(p: Promise<unknown>): void },
  input: { code: string; orgId?: string; fault: FaultInput; user: { id: string; name: string } | null; member: boolean; origin: string },
): Promise<{ taskId: string; title: string }> {
  const { row, target } = await scanned(env, input.code);
  if (input.orgId && row.org_id !== input.orgId) throw notFound("QR-koden");
  if (!input.member && row.allow_reports !== 1) throw new ApiError(403, "Det er ikke slått på å melde fra via dette merket");
  const text = input.fault.text.trim();
  if (text.length < 3) throw badRequest("Skriv kort hva som er galt");
  if (text.length > 4000) throw badRequest("Meldingen er for lang");
  const photos = input.fault.photos.filter((f) => f.size > 0);
  if (photos.length > MAX_PHOTOS) throw badRequest(`Maks ${MAX_PHOTOS} bilder`);
  for (const p of photos) {
    if (!p.type.startsWith("image/")) throw badRequest("Bare bilder kan legges ved");
    if (p.size > MAX_PHOTO_BYTES) throw new ApiError(413, "Bildet er for stort (maks 15 MB)");
  }

  const reporter = input.member ? null : [input.fault.name?.trim(), input.fault.contact?.trim()].filter(Boolean).join(", ").slice(0, 200) || null;
  const firstLine = text.split("\n")[0]!.trim();
  const title = truncate(firstLine, 90);
  const description = [
    text,
    "",
    reporter ? `Meldt av: ${reporter}` : null,
    `Meldt fra QR-merket på ${target.name}${target.place ? ` (${target.place})` : ""}.`,
  ]
    .filter((x) => x !== null)
    .join("\n");
  const task = await createTask(
    env,
    row.org_id,
    {
      ...target.loc,
      component_id: target.component_id,
      title,
      description,
      type: "avvik",
      status: "open",
      priority: "normal",
      due_date: null,
      assignee: null,
    },
    { userId: input.user && input.member ? input.user.id : null },
  );
  for (const [i, file] of photos.entries()) {
    const ext = file.name.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? (file.type === "image/png" ? ".png" : ".jpg");
    const named = new File([file], `avvik-${task.id.slice(-6)}-${i + 1}${ext}`, { type: file.type });
    await storeUpload(env, ctx, {
      orgId: row.org_id,
      file: named,
      loc: target.loc,
      componentId: target.component_id,
      title: `Bilde: ${title}`,
      kind: "bilde",
      user: input.member ? input.user : null,
      taskId: task.id,
      skipAi: true,
    });
  }
  const who = input.member && input.user ? input.user.name : reporter ? `${reporter} (QR)` : "Melding via QR";
  await logActivity(env, {
    orgId: row.org_id,
    actor: input.member && input.user ? { type: "user", id: input.user.id, name: input.user.name } : { type: "system", name: who },
    action: "task.reported",
    entityType: "task",
    entityId: task.id,
    summary: `Meldte avvik: ${title}${photos.length ? ` (${photos.length} bilde${photos.length > 1 ? "r" : ""})` : ""}`,
  });
  if (!input.member) ctx.waitUntil(notifyOwners(env, row.org_id, { code: row.code, title, text, place: path(target.name, target.place), reporter, photos: photos.length, origin: input.origin }));
  return { taskId: task.id, title };
}

async function notifyOwners(env: Env, orgId: string, r: { code: string; title: string; text: string; place: string | null; reporter: string | null; photos: number; origin: string }) {
  if (!emailConfigured(env)) return;
  try {
    const org = await first<{ name: string; brand: string | null }>(env.DB, `SELECT name, brand FROM orgs WHERE id = ?`, orgId);
    const admins = await all<{ email: string }>(
      env.DB,
      `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role IN ('owner', 'admin') AND u.email IS NOT NULL LIMIT 20`,
      orgId,
    );
    if (!org || !admins.length) return;
    const brand = org.brand === "naeringsmappa" || org.brand === "sameie" ? BRANDS[org.brand as BrandId] : BRANDS.plank;
    const mail = faultReportEmail({ brand: brand.name, orgName: org.name, ...r, url: `${r.origin}/q/${r.code}` });
    await sendEmail(env, { to: admins.map((a) => a.email), from: emailFrom(env, brand), ...mail });
  } catch (err) {
    console.error("Klarte ikke å varsle om avviksmeldingen", err);
  }
}

/** Registrerer utført service på komponenten i dag */
export async function registerService(env: Env, orgId: string, code: string, input: { note?: string | null; user: { id: string; name: string } }) {
  const row = await first<QrRow>(env.DB, `SELECT * FROM qr_codes WHERE code = ? AND org_id = ?`, code, orgId);
  if (!row || row.target_type !== "component") throw notFound("Komponenten");
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(new Date());
  const c = await updateComponent(env, orgId, row.target_id, { last_service_at: today });
  const note = input.note?.trim().slice(0, 500);
  await logActivity(env, {
    orgId,
    actor: { type: "user", id: input.user.id, name: input.user.name },
    action: "component.serviced",
    entityType: "component",
    entityId: c.id,
    summary: note ? `Service utført: ${note}` : "Service utført",
  });
  return c;
}
