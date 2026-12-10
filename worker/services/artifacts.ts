import type { Env } from "../env";
import { assertCanEdit, assertFullScope, canShareArtifact, scopeSql, sees } from "../lib/access";
import { all, first, insert } from "../lib/db";
import { badRequest, notFound } from "../lib/http";
import { newId, now, randomToken } from "../lib/util";
import { SIDEBAR_ICONS, type Artifact, type ArtifactPlaceType, type ArtifactShareMode, type ArtifactVersion, type SidebarIcon, type SidebarPage } from "../../shared/types";
import { partLabel, resolveWritableLocation, type Location } from "./portfolio";

const MAX_HTML = 600_000;
const MAX_SIDEBAR = 12;

/** Sider som ligger i sidemenyen, i rekkefølge */
export async function sidebarPages(env: Env, orgId: string): Promise<SidebarPage[]> {
  const scope = scopeSql({ building: "building_id", property: "property_id" });
  return all<SidebarPage>(
    env.DB,
    `SELECT id, title, sidebar_icon, sidebar_order FROM artifacts WHERE org_id = ? AND sidebar_order IS NOT NULL AND ${scope.sql} ORDER BY sidebar_order, created_at LIMIT ${MAX_SIDEBAR}`,
    orgId,
    ...scope.params,
  );
}

export function sidebarIcon(raw: unknown): SidebarIcon | null {
  return typeof raw === "string" && (SIDEBAR_ICONS as readonly string[]).includes(raw) ? (raw as SidebarIcon) : null;
}

/** Legger siden i sidemenyen (nederst) eller tar den ut. Ikonet beholdes hvis det ikke oppgis. */
export async function setSidebar(env: Env, orgId: string, id: string, opts: { show: boolean; icon?: string | null }): Promise<Artifact> {
  assertCanEdit();
  assertFullScope("Sidemenyen");
  const a = await getArtifact(env, orgId, id);
  if (!opts.show) {
    await env.DB.prepare(`UPDATE artifacts SET sidebar_order = NULL WHERE id = ? AND org_id = ?`).bind(id, orgId).run();
    return getArtifact(env, orgId, id);
  }
  let order = a.sidebar_order;
  if (order == null) {
    const r = await first<{ n: number; max: number | null }>(env.DB, `SELECT COUNT(*) AS n, MAX(sidebar_order) AS max FROM artifacts WHERE org_id = ? AND sidebar_order IS NOT NULL`, orgId);
    if ((r?.n ?? 0) >= MAX_SIDEBAR) throw badRequest(`Sidemenyen har plass til ${MAX_SIDEBAR} sider. Ta ut en side først.`);
    order = (r?.max ?? 0) + 1;
  }
  await env.DB.prepare(`UPDATE artifacts SET sidebar_order = ?, sidebar_icon = COALESCE(?, sidebar_icon) WHERE id = ? AND org_id = ?`)
    .bind(order, sidebarIcon(opts.icon), id, orgId)
    .run();
  return getArtifact(env, orgId, id);
}

/** Flytter en side ett hakk opp eller ned i sidemenyen */
export async function moveSidebar(env: Env, orgId: string, id: string, dir: -1 | 1): Promise<void> {
  assertCanEdit();
  assertFullScope("Sidemenyen");
  const pages = await sidebarPages(env, orgId);
  const i = pages.findIndex((p) => p.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= pages.length) return;
  [pages[i], pages[j]] = [pages[j]!, pages[i]!];
  await env.DB.batch(pages.map((p, n) => env.DB.prepare(`UPDATE artifacts SET sidebar_order = ? WHERE id = ? AND org_id = ?`).bind(n + 1, p.id, orgId)));
}

const SELECT = `SELECT a.*, b.name AS building_name, p.name AS property_name, s.name AS part_name, s.number AS part_number,
    f.name AS floor_name, r.name AS room_name, r.number AS room_number
  FROM artifacts a
  LEFT JOIN properties p ON p.id = a.property_id
  LEFT JOIN buildings b ON b.id = a.building_id
  LEFT JOIN building_parts s ON s.id = a.part_id
  LEFT JOIN floors f ON f.id = a.floor_id
  LEFT JOIN rooms r ON r.id = a.room_id`;

type ArtifactRow = Artifact & {
  property_name?: string | null;
  part_name?: string | null;
  part_number?: string | null;
  floor_name?: string | null;
  room_name?: string | null;
  room_number?: string | null;
};

export function shareModeOf(raw: unknown): ArtifactShareMode {
  return raw === "login" || raw === "link" ? raw : "off";
}

/** Listen skal ikke bære med seg delingslenken. Detaljen gjør det, for den som kan dele. */
function presentArtifact(row: ArtifactRow, token: boolean): Artifact {
  const { property_name, part_name, part_number, floor_name, room_name, room_number, ...rest } = row;
  const label = row.building_id
    ? [
        row.building_name,
        part_name ? partLabel({ name: part_name, number: part_number ?? null }) : null,
        floor_name,
        room_name ? (room_number ? `${room_number} ${room_name}` : room_name) : null,
      ]
        .filter(Boolean)
        .join(" › ")
    : (property_name ?? null);
  return { ...rest, place_tab: row.place_tab ? 1 : 0, place_label: label || null, share_mode: shareModeOf(row.share_mode), share_token: token ? (row.share_token ?? null) : null };
}

export interface ArtifactFilter {
  property_id?: string | null;
  building_id?: string | null;
  part_id?: string | null;
  floor_id?: string | null;
  room_id?: string | null;
}

export async function listArtifacts(env: Env, orgId: string, f: ArtifactFilter = {}) {
  const where = ["a.org_id = ?"];
  const params: unknown[] = [orgId];
  if (f.building_id) where.push("a.building_id = ?"), params.push(f.building_id);
  if (f.property_id) where.push("a.property_id = ?"), params.push(f.property_id);
  if (f.part_id) where.push("a.part_id = ?"), params.push(f.part_id);
  if (f.floor_id) where.push("a.floor_id = ?"), params.push(f.floor_id);
  if (f.room_id) where.push("a.room_id = ?"), params.push(f.room_id);
  const scope = scopeSql({ building: "a.building_id", property: "a.property_id" });
  where.push(scope.sql), params.push(...scope.params);
  const rows = await all<ArtifactRow>(env.DB, `${SELECT} WHERE ${where.join(" AND ")} ORDER BY a.pinned DESC, a.updated_at DESC LIMIT 300`, ...params);
  return rows.map((row) => presentArtifact(row, false));
}

export async function getArtifact(env: Env, orgId: string, id: string): Promise<Artifact> {
  const a = await first<ArtifactRow>(env.DB, `${SELECT} WHERE a.id = ? AND a.org_id = ?`, id, orgId);
  if (!a || !sees(a)) throw notFound("Siden");
  return presentArtifact(a, canShareArtifact());
}

/** Skrur deling av eller på. Av slår av lenken. Bytte mellom innloggede og alle beholder samme lenke. */
export async function setArtifactShare(env: Env, orgId: string, id: string, input: { mode?: ArtifactShareMode; rotate?: boolean }): Promise<Artifact> {
  assertCanEdit();
  assertFullScope("Deling");
  const current = await first<{ share_mode: string | null; share_token: string | null }>(
    env.DB,
    `SELECT share_mode, share_token FROM artifacts WHERE id = ? AND org_id = ?`,
    id,
    orgId,
  );
  if (!current) throw notFound("Siden");
  const mode = input.mode ?? shareModeOf(current.share_mode);
  let token = current.share_token;
  if (mode === "off") token = null;
  else if (!token || input.rotate) token = randomToken(24);
  await env.DB.prepare(`UPDATE artifacts SET share_mode = ?, share_token = ?, updated_at = ? WHERE id = ? AND org_id = ?`)
    .bind(mode, token, now(), id, orgId)
    .run();
  return getArtifact(env, orgId, id);
}

export async function getArtifactHtml(env: Env, orgId: string, id: string, version?: number) {
  const a = await getArtifact(env, orgId, id);
  const v = version ?? a.current_version;
  const row = await first<{ html: string; version: number }>(env.DB, `SELECT html, version FROM artifact_versions WHERE artifact_id = ? AND version = ?`, id, v);
  if (!row) throw notFound("Versjonen");
  return { artifact: a, html: row.html, version: row.version };
}

export async function listVersions(env: Env, orgId: string, id: string): Promise<ArtifactVersion[]> {
  await getArtifact(env, orgId, id);
  return all<ArtifactVersion>(env.DB, `SELECT version, note, created_by, created_at FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC`, id);
}

function checkHtml(html: string) {
  if (!html || html.trim().length < 20) throw badRequest("HTML-en er tom");
  if (html.length > MAX_HTML) throw badRequest("Siden er for stor (maks 600 kB)");
}

/** Stedet en side knyttes til, som felt på artifacts. null = ikke knyttet til noe sted. */
export async function artifactPlace(env: Env, orgId: string, place: { type: ArtifactPlaceType; id: string } | null): Promise<Location> {
  const input = place ? { [`${place.type}_id`]: place.id } : {};
  return pagePlace(input, await resolveWritableLocation(env, orgId, input));
}

/**
 * En side står på det mest presise stedet den ble knyttet til. En seksjon kan ha en etasje,
 * men en side på seksjonen skal ikke også dukke opp på etasjen.
 */
function pagePlace(input: { part_id?: string | null; floor_id?: string | null; room_id?: string | null }, loc: Location): Location {
  return input.part_id && !input.floor_id && !input.room_id ? { ...loc, floor_id: null } : loc;
}

export async function createArtifact(
  env: Env,
  orgId: string,
  input: {
    title: string;
    description?: string | null;
    html: string;
    property_id?: string | null;
    building_id?: string | null;
    part_id?: string | null;
    floor_id?: string | null;
    room_id?: string | null;
    place_tab?: boolean;
    conversation_id?: string | null;
  },
  actor: { userId?: string | null; agentId?: string | null },
): Promise<Artifact> {
  checkHtml(input.html);
  const requested = {
    property_id: input.property_id ?? null,
    building_id: input.building_id ?? null,
    part_id: input.part_id ?? null,
    floor_id: input.floor_id ?? null,
    room_id: input.room_id ?? null,
  };
  const loc = pagePlace(requested, await resolveWritableLocation(env, orgId, requested));
  const id = newId("art");
  const t = now();
  const createdBy = actor.agentId ? `agent:${actor.agentId}` : `user:${actor.userId}`;
  await env.DB.batch([
    insert(env.DB, "artifacts", {
      id,
      org_id: orgId,
      title: input.title.slice(0, 200),
      description: input.description?.slice(0, 1000) ?? null,
      ...loc,
      place_tab: Boolean(input.place_tab && (loc.building_id || loc.property_id)),
      current_version: 1,
      pinned: 0,
      created_by_user: actor.userId ?? null,
      created_by_agent: actor.agentId ?? null,
      conversation_id: input.conversation_id ?? null,
      created_at: t,
      updated_at: t,
    }),
    insert(env.DB, "artifact_versions", { artifact_id: id, version: 1, html: input.html, note: "Første versjon", created_by: createdBy, created_at: t }),
  ]);
  return getArtifact(env, orgId, id);
}

/**
 * Knytter siden til et sted, eller løsner den (place = null).
 * Fanen beholdes når stedet byttes, med mindre tab oppgis.
 */
export async function setArtifactPlace(
  env: Env,
  orgId: string,
  id: string,
  input: { place?: { type: ArtifactPlaceType; id: string } | null; tab?: boolean },
): Promise<Artifact> {
  const a = await getArtifact(env, orgId, id);
  assertCanEdit(a);
  const loc: Location =
    input.place !== undefined
      ? await artifactPlace(env, orgId, input.place)
      : { property_id: a.property_id, building_id: a.building_id, part_id: a.part_id, floor_id: a.floor_id, room_id: a.room_id };
  const placed = Boolean(loc.building_id || loc.property_id);
  const tab = placed && (input.tab ?? Boolean(a.place_tab));
  await env.DB.prepare(
    `UPDATE artifacts SET property_id = ?, building_id = ?, part_id = ?, floor_id = ?, room_id = ?, place_tab = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
  )
    .bind(loc.property_id, loc.building_id, loc.part_id, loc.floor_id, loc.room_id, tab ? 1 : 0, now(), id, orgId)
    .run();
  return getArtifact(env, orgId, id);
}

export async function saveArtifactVersion(
  env: Env,
  orgId: string,
  id: string,
  input: { html: string; note?: string | null; title?: string | null; description?: string | null },
  actor: { userId?: string | null; agentId?: string | null },
): Promise<Artifact> {
  checkHtml(input.html);
  const a = await getArtifact(env, orgId, id);
  assertCanEdit(a);
  const max = await first<{ v: number }>(env.DB, `SELECT MAX(version) AS v FROM artifact_versions WHERE artifact_id = ?`, id);
  const version = (max?.v ?? a.current_version) + 1;
  const t = now();
  await env.DB.batch([
    insert(env.DB, "artifact_versions", {
      artifact_id: id,
      version,
      html: input.html,
      note: input.note?.slice(0, 500) ?? null,
      created_by: actor.agentId ? `agent:${actor.agentId}` : `user:${actor.userId}`,
      created_at: t,
    }),
    env.DB.prepare(`UPDATE artifacts SET current_version = ?, title = COALESCE(?, title), description = COALESCE(?, description), updated_at = ? WHERE id = ?`).bind(
      version,
      input.title ?? null,
      input.description ?? null,
      t,
      id,
    ),
  ]);
  return getArtifact(env, orgId, id);
}
