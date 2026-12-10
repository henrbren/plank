import type { Env } from "../env";
import type { AdminBehavior, ClickInput, ClickMap, FlowNode, PageViewInput } from "../../shared/types";
import { all } from "../lib/db";
import { now } from "../lib/util";
import { funnelReport } from "./funnel";

const DAY = 24 * 60 * 60 * 1000;
/** Klikk eldre enn dette slettes av cron */
export const CLICK_RETENTION_MS = 30 * DAY;

/** Én spørring per batch fra nettleseren */
export async function recordClicks(env: Env, orgId: string, userId: string, events: ClickInput[]): Promise<void> {
  if (events.length === 0) return;
  await env.DB.prepare(
    `INSERT INTO click_events (org_id, user_id, path, selector, label, rx, ry, vx, vy, created_at)
     SELECT ?1, ?2, json_extract(value, '$.path'), json_extract(value, '$.selector'), json_extract(value, '$.label'),
            json_extract(value, '$.rx'), json_extract(value, '$.ry'), json_extract(value, '$.vx'), json_extract(value, '$.vy'), ?3
     FROM json_each(?4)`,
  )
    .bind(orgId, userId, now(), JSON.stringify(events))
    .run();
}

/**
 * Sidevisninger i én spørring. offset er forskjellen mellom serverens og nettleserens klokke,
 * og tidspunktene holdes innenfor de siste to timene.
 */
export async function recordViews(env: Env, orgId: string, userId: string, views: PageViewInput[], offset: number): Promise<void> {
  if (views.length === 0) return;
  const t = now();
  await env.DB.prepare(
    `INSERT INTO page_views (org_id, user_id, session_id, path, at)
     SELECT ?1, ?2, json_extract(value, '$.session'), json_extract(value, '$.path'),
            MAX(?3 - 7200000, MIN(?3, json_extract(value, '$.at') + ?4))
     FROM json_each(?5)`,
  )
    .bind(orgId, userId, t, offset, JSON.stringify(views))
    .run();
}

/** Klikk på én side, samlet per element. Klikk utenfor kjente elementer samles i et rutenett i vinduet. */
export async function clickMap(env: Env, orgId: string, path: string, userId: string | null): Promise<ClickMap> {
  const since = now() - CLICK_RETENTION_MS;
  const [spots, pages, users] = await Promise.all([
    all<ClickMap["spots"][number]>(
      env.DB,
      `SELECT selector, MAX(label) AS label, COUNT(*) AS n, AVG(rx) AS rx, AVG(ry) AS ry, AVG(vx) AS vx, AVG(vy) AS vy
       FROM click_events
       WHERE org_id = ?1 AND path = ?2 AND created_at >= ?3 AND (?4 IS NULL OR user_id = ?4)
       GROUP BY COALESCE(selector, printf('%.2f,%.2f', ROUND(vx * 50) / 50, ROUND(vy * 50) / 50))
       ORDER BY n DESC LIMIT 300`,
      orgId,
      path,
      since,
      userId,
    ),
    all<ClickMap["pages"][number]>(
      env.DB,
      `SELECT path, COUNT(*) AS n FROM click_events
       WHERE org_id = ?1 AND created_at >= ?2 AND (?3 IS NULL OR user_id = ?3)
       GROUP BY path ORDER BY n DESC LIMIT 15`,
      orgId,
      since,
      userId,
    ),
    all<ClickMap["users"][number]>(
      env.DB,
      `SELECT c.user_id AS id, u.email, COUNT(*) AS n FROM click_events c JOIN users u ON u.id = c.user_id
       WHERE c.org_id = ?1 AND c.created_at >= ?2
       GROUP BY c.user_id ORDER BY n DESC LIMIT 20`,
      orgId,
      since,
    ),
  ]);
  return { path, since, total: spots.reduce((sum, s) => sum + s.n, 0), spots, pages, users };
}

export async function purgeClicks(env: Env): Promise<void> {
  const before = now() - CLICK_RETENTION_MS;
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM click_events WHERE rowid IN (SELECT rowid FROM click_events WHERE created_at < ? LIMIT 5000)`).bind(before),
    env.DB.prepare(`DELETE FROM page_views WHERE rowid IN (SELECT rowid FROM page_views WHERE at < ? LIMIT 5000)`).bind(before),
  ]);
}

const FLOW_STEPS = 6;
const FLOW_CHILDREN = 12;
/** Tid på siden telles ikke lenger enn dette. Lengre pauser er ikke lesing. */
const MAX_DWELL_MS = 30 * 60 * 1000;

/**
 * Visningene i perioden, der like sider etter hverandre er slått sammen (bygg A → bygg B blir én «Bygg»).
 * step er nummeret i økten, len antall steg i økten.
 */
const STEPS_CTE = `
  WITH raw AS (
    SELECT rowid AS rid, session_id, user_id, org_id, path, at,
           LAG(path) OVER (PARTITION BY session_id ORDER BY at, rowid) AS prev
    FROM page_views WHERE at >= ?1 AND (?2 IS NULL OR org_id = ?2)
  ), steps AS (
    SELECT session_id, user_id, org_id, path, at,
           ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at, rid) AS step,
           LEAD(at) OVER (PARTITION BY session_id ORDER BY at, rid) AS next_at,
           COUNT(*) OVER (PARTITION BY session_id) AS len
    FROM raw WHERE prev IS NULL OR prev != path
  )`;

type FlowRow = { n: number } & Record<`s${number}`, string | null>;

/** Bygger treet fra de vanligste stiene. Hver rad er én sti (s1 → s2 → …) med antall økter. */
function buildFlow(rows: FlowRow[]): FlowNode[] {
  interface Draft {
    path: string;
    n: number;
    ended: number;
    children: Map<string, Draft>;
  }
  const roots = new Map<string, Draft>();
  for (const row of rows) {
    let level = roots;
    for (let i = 1; i <= FLOW_STEPS; i += 1) {
      const path = row[`s${i}`];
      if (!path) break;
      let node = level.get(path);
      if (!node) {
        node = { path, n: 0, ended: 0, children: new Map() };
        level.set(path, node);
      }
      node.n += row.n;
      if (!row[`s${i + 1}`] && i < FLOW_STEPS) node.ended += row.n;
      level = node.children;
    }
  }
  const finish = (level: Map<string, Draft>, limit: number): { nodes: FlowNode[]; other: number } => {
    const sorted = [...level.values()].sort((a, b) => b.n - a.n);
    const nodes = sorted.slice(0, limit).map((d) => {
      const kids = finish(d.children, FLOW_CHILDREN);
      return { path: d.path, n: d.n, exits: d.ended, children: kids.nodes, other: kids.other };
    });
    return { nodes, other: sorted.slice(limit).reduce((sum, d) => sum + d.n, 0) };
  };
  return finish(roots, 20).nodes;
}

/** Hvor kundene starter, hvor de går videre, og hva de klikker på. orgId null er alle kunder. */
export async function behaviorReport(env: Env, days: number, orgId: string | null): Promise<AdminBehavior> {
  const since = now() - days * DAY;
  const pivot = Array.from({ length: FLOW_STEPS }, (_, i) => `MAX(CASE WHEN step = ${i + 1} THEN path END) AS s${i + 1}`).join(", ");
  const cols = Array.from({ length: FLOW_STEPS }, (_, i) => `s${i + 1}`).join(", ");
  const [totals, daily, flow, pages, clicks, orgs] = await Promise.all([
    all<AdminBehavior["totals"]>(
      env.DB,
      `${STEPS_CTE}
       SELECT COUNT(DISTINCT session_id) AS sessions, COUNT(DISTINCT user_id) AS users, COUNT(*) AS views, COUNT(DISTINCT org_id) AS orgs FROM steps`,
      since,
      orgId,
    ),
    all<AdminBehavior["daily"][number]>(
      env.DB,
      `SELECT date(at / 1000, 'unixepoch') AS day, COUNT(DISTINCT session_id) AS sessions, COUNT(DISTINCT user_id) AS users
       FROM page_views WHERE at >= ?1 AND (?2 IS NULL OR org_id = ?2)
       GROUP BY day ORDER BY day`,
      since,
      orgId,
    ),
    all<FlowRow>(
      env.DB,
      `${STEPS_CTE}
       SELECT ${cols}, COUNT(*) AS n FROM (
         SELECT session_id, ${pivot} FROM steps WHERE step <= ${FLOW_STEPS} GROUP BY session_id
       )
       GROUP BY ${cols} ORDER BY n DESC LIMIT 3000`,
      since,
      orgId,
    ),
    all<AdminBehavior["pages"][number]>(
      env.DB,
      `${STEPS_CTE}
       SELECT path, COUNT(*) AS views, COUNT(DISTINCT session_id) AS sessions,
              SUM(step = 1) AS entrances, SUM(step = len) AS exits,
              AVG(CASE WHEN next_at IS NOT NULL THEN MIN(next_at - at, ${MAX_DWELL_MS}) END) AS avg_ms
       FROM steps GROUP BY path ORDER BY views DESC LIMIT 40`,
      since,
      orgId,
    ),
    all<AdminBehavior["clicks"][number]>(
      env.DB,
      `SELECT path, label, COUNT(*) AS n FROM click_events
       WHERE created_at >= ?1 AND (?2 IS NULL OR org_id = ?2) AND label IS NOT NULL AND label != ''
       GROUP BY path, label ORDER BY n DESC LIMIT 400`,
      since,
      orgId,
    ),
    all<AdminBehavior["orgs"][number]>(
      env.DB,
      `SELECT v.org_id AS id, o.name, COUNT(DISTINCT v.session_id) AS sessions, COUNT(DISTINCT v.user_id) AS users
       FROM page_views v JOIN orgs o ON o.id = v.org_id
       WHERE v.at >= ?1
       GROUP BY v.org_id ORDER BY sessions DESC LIMIT 60`,
      since,
    ),
  ]);
  const funnel = await funnelReport(env, since, orgId);
  return {
    since,
    days,
    orgId,
    totals: totals[0] ?? { sessions: 0, users: 0, views: 0, orgs: 0 },
    daily,
    flow: buildFlow(flow),
    pages,
    clicks,
    orgs,
    ...funnel,
  };
}
