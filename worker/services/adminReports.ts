import type { Env } from "../env";
import { effectiveBuildingLimit, includedOre, isPlatformAdmin } from "../lib/billing";
import { all, first } from "../lib/db";
import { notFound } from "../lib/http";
import { now, osloMonthStart } from "../lib/util";
import type {
  AdminActivity,
  AdminCreditGrant,
  AdminLogEntry,
  AdminMember,
  AdminOps,
  AdminOrg,
  AdminOrgDetail,
  AdminTotals,
  AdminUsage,
  AdminUser,
  AdminUserDetail,
  Role,
} from "../../shared/types";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// ─── Kunder ──────────────────────────────────────────────────────────────────

const ORG_SELECT = `
  SELECT o.id, o.name, o.created_at, o.org_nr, o.brand, o.legacy_source, o.claimed_at, o.suspended_at, o.suspended_reason,
    o.billing_status, o.plan, o.plan_peak, o.plan_peak_month, o.building_limit, o.limit_by_admin, o.billing_note,
    o.stripe_subscription_id, o.spend_limit_ore, o.public_sector, o.quote_requested_at,
    (SELECT COUNT(*) FROM memberships m WHERE m.org_id = o.id) AS members,
    (SELECT COUNT(*) FROM memberships m WHERE m.org_id = o.id AND m.role = 'owner') AS owners,
    (SELECT COUNT(*) FROM properties p WHERE p.org_id = o.id) AS properties,
    (SELECT COUNT(*) FROM buildings b WHERE b.org_id = o.id) AS buildings,
    (SELECT COUNT(*) FROM documents d WHERE d.org_id = o.id) AS documents,
    (SELECT MAX(a.created_at) FROM activity a WHERE a.org_id = o.id) AS last_activity_at,
    (SELECT MAX(u.last_login_at) FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = o.id) AS last_login_at,
    (SELECT COALESCE(SUM(cost_ore), 0) FROM usage_ledger u WHERE u.org_id = o.id AND u.created_at >= ?1) AS month_cost_ore,
    (SELECT COALESCE(SUM(CASE WHEN billable = 1 THEN billed_ore ELSE 0 END), 0) FROM usage_ledger u WHERE u.org_id = o.id AND u.created_at >= ?1) AS month_billed_ore,
    (SELECT COALESCE(SUM(CASE WHEN billable = 0 THEN billed_ore ELSE 0 END), 0) FROM usage_ledger u WHERE u.org_id = o.id AND u.created_at >= ?1) AS month_trial_ore,
    (SELECT COALESCE(SUM(remaining_ore), 0) FROM credit_grants g WHERE g.org_id = o.id AND g.expires_at > ?2) AS credit_ore,
    (SELECT COALESCE(SUM(billed_ore), 0) FROM credit_draws d WHERE d.org_id = o.id AND d.period_start = ?1) AS credit_drawn_ore,
    (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = o.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) AS owner_email,
    (SELECT u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = o.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) AS owner_name
  FROM orgs o`;

type OrgRow = Omit<AdminOrg, "included_ore" | "effective_limit"> & { plan_peak: string | null; plan_peak_month: number | null };

const withPlan = (row: OrgRow, since: number): AdminOrg => ({ ...row, included_ore: includedOre(row, since), effective_limit: effectiveBuildingLimit(row) });

export async function listOrgs(env: Env): Promise<{ orgs: AdminOrg[]; totals: AdminTotals | null }> {
  const since = osloMonthStart();
  const rows = await all<OrgRow>(env.DB, `${ORG_SELECT} ORDER BY o.created_at DESC`, since, now());
  const totals = await first<AdminTotals>(
    env.DB,
    `SELECT
       (SELECT COUNT(*) FROM orgs) AS orgs,
       (SELECT COUNT(*) FROM users) AS users,
       (SELECT COUNT(*) FROM buildings) AS buildings,
       (SELECT COUNT(*) FROM properties) AS properties,
       (SELECT COUNT(*) FROM orgs WHERE billing_status = 'active') AS paying,
       (SELECT COALESCE(SUM(cost_ore), 0) FROM usage_ledger WHERE created_at >= ?1) AS cost_ore,
       (SELECT COALESCE(SUM(CASE WHEN billable = 1 THEN billed_ore ELSE 0 END), 0) FROM usage_ledger WHERE created_at >= ?1) AS billed_ore`,
    since,
  );
  return { orgs: rows.map((row) => withPlan(row, since)), totals };
}

export async function orgDetail(env: Env, orgId: string): Promise<AdminOrgDetail> {
  const since = osloMonthStart();
  const row = await first<OrgRow>(env.DB, `${ORG_SELECT} WHERE o.id = ?3`, since, now(), orgId);
  if (!row) throw notFound("Organisasjonen");
  const [members, properties, buildings, documents, boligmappa, credits, activity, log] = await Promise.all([
    all<AdminMember>(
      env.DB,
      `SELECT u.id AS user_id, u.email, u.name, m.role, m.created_at, u.blocked_at,
         u.last_login_at
       FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ?
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.email`,
      orgId,
    ),
    all<AdminOrgDetail["properties"][number]>(
      env.DB,
      `SELECT p.id, p.name, p.city, p.address, (SELECT COUNT(*) FROM buildings b WHERE b.property_id = p.id) AS buildings FROM properties p WHERE p.org_id = ? ORDER BY p.name`,
      orgId,
    ),
    all<AdminOrgDetail["buildings"][number]>(
      env.DB,
      `SELECT b.id, b.name, b.building_type, b.gross_area, b.year_built, p.name AS property_name, p.city
       FROM buildings b JOIN properties p ON p.id = b.property_id WHERE b.org_id = ? ORDER BY p.name, b.name LIMIT 500`,
      orgId,
    ),
    all<{ status: string; n: number }>(env.DB, `SELECT status, COUNT(*) AS n FROM documents WHERE org_id = ? GROUP BY status ORDER BY n DESC`, orgId),
    first<{ status: string; phase: string | null; auto_import: number; error: string | null; updated_at: number | null }>(
      env.DB,
      `SELECT status, phase, auto_import, error, updated_at FROM bm_sources WHERE org_id = ?`,
      orgId,
    ),
    all<AdminCreditGrant>(
      env.DB,
      `SELECT id, pack_id, credit_ore, remaining_ore, price_ore, purchased_at, expires_at FROM credit_grants WHERE org_id = ? ORDER BY purchased_at DESC LIMIT 20`,
      orgId,
    ),
    all<AdminActivity>(env.DB, `SELECT id, actor_name, actor_type, action, summary, created_at FROM activity WHERE org_id = ? ORDER BY created_at DESC LIMIT 25`, orgId),
    all<AdminLogEntry>(env.DB, `SELECT * FROM admin_log WHERE org_id = ? ORDER BY created_at DESC LIMIT 25`, orgId),
  ]);
  const [from, to] = await Promise.all([
    first<{ id: string; name: string }>(env.DB, `SELECT s.id, s.name FROM orgs o JOIN orgs s ON s.id = o.members_from WHERE o.id = ?`, orgId),
    all<{ id: string; name: string }>(env.DB, `SELECT id, name FROM orgs WHERE members_from = ? ORDER BY name`, orgId),
  ]);
  return {
    org: withPlan(row, since),
    members,
    properties,
    buildings,
    documents,
    boligmappa: boligmappa ? { ...boligmappa, auto_import: boligmappa.auto_import === 1 } : null,
    credits,
    activity,
    log,
    link: { from, to },
  };
}

// ─── Brukere ─────────────────────────────────────────────────────────────────

const USER_SELECT = `
  SELECT u.id, u.email, u.name, u.vipps_name, u.created_at, u.blocked_at, u.blocked_reason,
    u.last_login_at,
    (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?1) AS sessions,
    (SELECT COUNT(*) FROM memberships m WHERE m.user_id = u.id) AS orgs
  FROM users u`;

type UserRow = Omit<AdminUser, "platform_admin">;

export async function listUsers(env: Env, q: string | null): Promise<AdminUser[]> {
  const term = q?.trim().toLowerCase();
  const rows = term
    ? await all<UserRow>(
        env.DB,
        `${USER_SELECT} WHERE lower(u.email) LIKE ?2 OR lower(COALESCE(u.name, '')) LIKE ?2 OR lower(COALESCE(u.vipps_name, '')) LIKE ?2
           OR u.id IN (SELECT m.user_id FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE lower(o.name) LIKE ?2 OR o.org_nr = ?3)
         ORDER BY u.created_at DESC LIMIT 300`,
        now(),
        `%${term.replace(/[%_]/g, "")}%`,
        term,
      )
    : await all<UserRow>(env.DB, `${USER_SELECT} ORDER BY u.created_at DESC LIMIT 300`, now());
  const memberships = rows.length
    ? await all<{ user_id: string; id: string; name: string; role: Role }>(
        env.DB,
        `SELECT m.user_id, o.id, o.name, m.role FROM memberships m JOIN orgs o ON o.id = m.org_id
         WHERE m.user_id IN (SELECT value FROM json_each(?)) ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, o.name`,
        JSON.stringify(rows.map((u) => u.id)),
      )
    : [];
  const byUser = new Map<string, { id: string; name: string; role: Role }[]>();
  for (const { user_id, ...org } of memberships) byUser.set(user_id, [...(byUser.get(user_id) ?? []), org]);
  return rows.map((u) => ({ ...u, org_list: byUser.get(u.id) ?? [], platform_admin: isPlatformAdmin(env, u.email) }));
}

export async function userDetail(env: Env, userId: string, currentHash: string | null): Promise<AdminUserDetail> {
  const row = await first<UserRow>(env.DB, `${USER_SELECT} WHERE u.id = ?2`, now(), userId);
  if (!row) throw notFound("Brukeren");
  const [memberships, sessions, laft, log] = await Promise.all([
    all<Omit<AdminUserDetail["memberships"][number], "can_edit"> & { can_edit: number }>(
      env.DB,
      `SELECT m.org_id, o.name AS org_name, m.role, m.can_edit, m.scope, m.expires_at, m.created_at
       FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name`,
      userId,
    ),
    all<Omit<AdminUserDetail["sessions"][number], "platform_admin" | "current">>(
      env.DB,
      `SELECT s.id_hash AS id, s.user_id, u.email AS user_email, u.name AS user_name, s.method, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, a.email AS impersonator_email
       FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN users a ON a.id = s.impersonator_id
       WHERE s.user_id = ? AND s.expires_at > ? ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC LIMIT 50`,
      userId,
      now(),
    ),
    all<AdminUserDetail["laft"][number]>(
      env.DB,
      `SELECT server_name, email, role, area_name, status, updated_at FROM laft_accounts WHERE user_id = ? ORDER BY updated_at DESC`,
      userId,
    ),
    all<AdminLogEntry>(env.DB, `SELECT * FROM admin_log WHERE target_type = 'user' AND target_id = ? ORDER BY created_at DESC LIMIT 25`, userId),
  ]);
  return {
    user: { ...row, platform_admin: isPlatformAdmin(env, row.email) },
    memberships: memberships.map((m) => ({ ...m, can_edit: Boolean(m.can_edit) })),
    sessions: sessions.map((s) => ({ ...s, platform_admin: isPlatformAdmin(env, s.user_email), current: s.id === currentHash })),
    laft,
    log,
  };
}

// ─── Drift ───────────────────────────────────────────────────────────────────

/** Uttrekk som har stått lenger enn dette regnes som fastlåst */
const STUCK_MS = 30 * 60 * 1000;

export async function opsSnapshot(env: Env): Promise<AdminOps> {
  const t = now();
  const [pulses, imports, documents, processingByOrg, documentErrors, downloadErrors, agents, agentErrors, invoiceErrors, legacy, purges] = await Promise.all([
    all<{ key: string; updated_at: number }>(env.DB, `SELECT key, updated_at FROM platform_state WHERE key IN ('cron', 'queue')`),
    all<Omit<AdminOps["imports"][number], "auto_import"> & { auto_import: number }>(
      env.DB,
      `SELECT s.org_id, o.name AS org_name, s.status, s.phase, s.auto_import, s.fail_count, s.error, s.updated_at
       FROM bm_sources s JOIN orgs o ON o.id = s.org_id
       WHERE s.status != 'ready' OR s.auto_import = 1 OR s.error IS NOT NULL
       ORDER BY s.updated_at DESC LIMIT 100`,
    ),
    first<AdminOps["documents"]>(
      env.DB,
      `SELECT
         (SELECT COUNT(*) FROM documents WHERE status = 'processing') AS processing,
         (SELECT MIN(created_at) FROM documents WHERE status = 'processing') AS oldest_processing_at,
         (SELECT COUNT(*) FROM documents WHERE status = 'processing' AND created_at < ?1) AS stuck,
         (SELECT COUNT(*) FROM documents WHERE status = 'error') AS errors,
         (SELECT COUNT(*) FROM documents WHERE status = 'error' AND updated_at > ?2) AS errors_week`,
      t - STUCK_MS * 4,
      t - 7 * DAY,
    ),
    all<AdminOps["processing_by_org"][number]>(
      env.DB,
      `SELECT d.org_id, o.name AS org_name, COUNT(*) AS n, MIN(d.created_at) AS oldest
       FROM documents d JOIN orgs o ON o.id = d.org_id WHERE d.status = 'processing'
       GROUP BY d.org_id ORDER BY n DESC LIMIT 15`,
    ),
    all<AdminOps["document_errors"][number]>(
      env.DB,
      `SELECT d.id, d.org_id, o.name AS org_name, d.title, d.error, d.updated_at
       FROM documents d JOIN orgs o ON o.id = d.org_id WHERE d.status = 'error'
       ORDER BY d.updated_at DESC LIMIT 20`,
    ),
    all<AdminOps["download_errors"][number]>(
      env.DB,
      `SELECT error, COUNT(*) AS n FROM bm_documents WHERE error IS NOT NULL AND imported_document_id IS NULL GROUP BY error ORDER BY n DESC LIMIT 10`,
    ),
    first<AdminOps["agents"]>(
      env.DB,
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS done,
         COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS error,
         COALESCE(SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0) AS running,
         COALESCE(SUM(CASE WHEN status = 'running' AND started_at < ?2 THEN 1 ELSE 0 END), 0) AS stuck
       FROM agent_runs WHERE started_at > ?1`,
      t - DAY,
      t - STUCK_MS,
    ),
    all<AdminOps["agent_errors"][number]>(
      env.DB,
      `SELECT r.id, r.org_id, o.name AS org_name, a.name AS agent_name, r.error, r.started_at
       FROM agent_runs r JOIN orgs o ON o.id = r.org_id JOIN agents a ON a.id = r.agent_id
       WHERE r.status = 'error' AND r.started_at > ? ORDER BY r.started_at DESC LIMIT 20`,
      t - 7 * DAY,
    ),
    all<AdminOps["invoice_errors"][number]>(
      env.DB,
      `SELECT b.id, b.org_id, o.name AS org_name, b.status, b.error, b.billed_ore, b.created_at
       FROM usage_batches b JOIN orgs o ON o.id = b.org_id
       WHERE b.status = 'failed' OR (b.status = 'pending' AND b.error IS NOT NULL)
       ORDER BY b.created_at DESC LIMIT 20`,
    ),
    all<{ status: string; n: number }>(env.DB, `SELECT status, COUNT(*) AS n FROM legacy_customers GROUP BY status`),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM file_purges`),
  ]);
  const pulse = (key: string) => pulses.find((p) => p.key === key)?.updated_at ?? null;
  return {
    pulses: { cron: pulse("cron"), queue: pulse("queue") },
    imports: imports.map((r) => ({ ...r, auto_import: r.auto_import === 1 })),
    documents: documents ?? { processing: 0, oldest_processing_at: null, stuck: 0, errors: 0, errors_week: 0 },
    processing_by_org: processingByOrg,
    document_errors: documentErrors,
    download_errors: downloadErrors,
    agents: agents ?? { done: 0, error: 0, running: 0, stuck: 0 },
    agent_errors: agentErrors,
    invoice_errors: invoiceErrors,
    legacy: Object.fromEntries(legacy.map((r) => [r.status, r.n])),
    file_purges: purges?.n ?? 0,
  };
}

// ─── Bruk ────────────────────────────────────────────────────────────────────

export async function usageReport(env: Env, days: number): Promise<AdminUsage> {
  const since = now() - days * DAY;
  const [totals, daily, models, sources, orgs] = await Promise.all([
    first<AdminUsage["totals"]>(
      env.DB,
      `SELECT COALESCE(SUM(cost_ore), 0) AS cost_ore, COALESCE(SUM(billed_ore), 0) AS billed_ore,
         COALESCE(SUM(CASE WHEN billable = 1 THEN billed_ore ELSE 0 END), 0) AS billable_ore, COUNT(*) AS calls
       FROM usage_ledger WHERE created_at >= ?`,
      since,
    ),
    all<AdminUsage["daily"][number]>(
      env.DB,
      `SELECT date(created_at / 1000, 'unixepoch') AS day, SUM(cost_ore) AS cost_ore, SUM(billed_ore) AS billed_ore, COUNT(*) AS calls
       FROM usage_ledger WHERE created_at >= ? GROUP BY day ORDER BY day`,
      since,
    ),
    all<AdminUsage["models"][number]>(
      env.DB,
      `SELECT model, SUM(cost_ore) AS cost_ore, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens
       FROM usage_ledger WHERE created_at >= ? GROUP BY model ORDER BY cost_ore DESC`,
      since,
    ),
    all<AdminUsage["sources"][number]>(
      env.DB,
      `SELECT source, SUM(cost_ore) AS cost_ore, COUNT(*) AS calls FROM usage_ledger WHERE created_at >= ? GROUP BY source ORDER BY cost_ore DESC`,
      since,
    ),
    all<AdminUsage["orgs"][number]>(
      env.DB,
      `SELECT u.org_id, o.name AS org_name, SUM(u.cost_ore) AS cost_ore, SUM(u.billed_ore) AS billed_ore,
         SUM(CASE WHEN u.billable = 1 THEN u.billed_ore ELSE 0 END) AS billable_ore, COUNT(*) AS calls
       FROM usage_ledger u JOIN orgs o ON o.id = u.org_id WHERE u.created_at >= ?
       GROUP BY u.org_id ORDER BY cost_ore DESC LIMIT 50`,
      since,
    ),
  ]);
  return { days, since, totals: totals ?? { cost_ore: 0, billed_ore: 0, billable_ore: 0, calls: 0 }, daily, models, sources, orgs };
}

// ─── Logg ────────────────────────────────────────────────────────────────────

export async function listAdminLog(env: Env, opts: { q: string | null; before: number | null }): Promise<AdminLogEntry[]> {
  const term = opts.q?.trim().toLowerCase();
  const before = opts.before ?? now() + 1;
  if (term) {
    const like = `%${term.replace(/[%_]/g, "")}%`;
    return all<AdminLogEntry>(
      env.DB,
      `SELECT * FROM admin_log WHERE created_at < ? AND (lower(summary) LIKE ? OR lower(admin_email) LIKE ? OR action LIKE ? OR lower(COALESCE(org_name, '')) LIKE ?)
       ORDER BY created_at DESC LIMIT 200`,
      before,
      like,
      like,
      like,
      like,
    );
  }
  return all<AdminLogEntry>(env.DB, `SELECT * FROM admin_log WHERE created_at < ? ORDER BY created_at DESC LIMIT 200`, before);
}
