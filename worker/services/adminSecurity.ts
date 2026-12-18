import type { Env, SessionUser } from "../env";
import { activityStatement } from "../lib/activity";
import { isPlatformAdmin } from "../lib/billing";
import { all, first } from "../lib/db";
import { badRequest, notFound } from "../lib/http";
import { now } from "../lib/util";
import { adminLogStatement } from "./admin";
import { municipalEmailDomain, nameMatches } from "../lib/brreg";
import { isOpenMail } from "../../shared/email";
import type { AdminAccessRequest, AdminSecurity, AdminSession, AdminShare, AdminShareKind, SessionMethod } from "../../shared/types";

const DAY = 24 * 60 * 60 * 1000;
const ADMIN_ACTOR = { type: "system" as const, name: "Plattformadministrator" };

function adminEmails(env: Env): string[] {
  return (env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

// ─── Innlogginger ────────────────────────────────────────────────────────────

type SessionRow = Omit<AdminSession, "platform_admin" | "current" | "method"> & { method: string | null };

/** Delte lenker og oppslag lagrer bare en hash av lenken og IP-en, så de vises uten avsender */
const HASHED_KINDS = new Set(["sharef", "shareq"]);

export async function securitySnapshot(env: Env, currentHash: string | null): Promise<AdminSecurity> {
  const t = now();
  const since = t - DAY;
  const [counts, sessions, throttles, linkRequests, admins, blocked, suspended] = await Promise.all([
    first<Omit<AdminSecurity["stats"], "throttled_24h"> & { throttled_24h: number | null }>(
      env.DB,
      `SELECT
         (SELECT COUNT(*) FROM sessions WHERE expires_at > ?1) AS sessions,
         (SELECT COUNT(DISTINCT user_id) FROM sessions WHERE expires_at > ?1) AS users,
         (SELECT COUNT(*) FROM sessions WHERE created_at > ?2 AND impersonator_id IS NULL) AS logins_24h,
         (SELECT COUNT(*) FROM sessions WHERE expires_at > ?1 AND impersonator_id IS NOT NULL) AS impersonations,
         (SELECT COUNT(*) FROM users WHERE blocked_at IS NOT NULL) AS blocked_users,
         (SELECT COUNT(*) FROM orgs WHERE suspended_at IS NOT NULL) AS suspended_orgs,
         (SELECT COUNT(*) FROM auth_attempts WHERE created_at > ?2) AS throttled_24h,
         (SELECT COUNT(*) FROM documents WHERE share_mode IN ('link', 'login'))
           + (SELECT COUNT(*) FROM building_parts WHERE share_mode IN ('link', 'login'))
           + (SELECT COUNT(*) FROM artifacts WHERE share_mode IN ('link', 'login')) AS public_shares`,
      t,
      since,
    ),
    all<SessionRow>(
      env.DB,
      `SELECT s.id_hash AS id, s.user_id, u.email AS user_email, u.name AS user_name, s.method, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at,
         a.email AS impersonator_email
       FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN users a ON a.id = s.impersonator_id
       WHERE s.expires_at > ?
       ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC LIMIT 300`,
      t,
    ),
    all<{ key: string; n: number; last_at: number }>(
      env.DB,
      `SELECT key, COUNT(*) AS n, MAX(created_at) AS last_at FROM auth_attempts WHERE created_at > ? GROUP BY key HAVING n >= 3 ORDER BY n DESC LIMIT 50`,
      since,
    ),
    all<{ email: string; n: number; used: number; last_at: number }>(
      env.DB,
      `SELECT email, COUNT(*) AS n, SUM(CASE WHEN used_at IS NOT NULL THEN 1 ELSE 0 END) AS used, MAX(created_at) AS last_at
       FROM login_tokens WHERE created_at > ? GROUP BY email HAVING n >= 3 ORDER BY n DESC LIMIT 30`,
      since,
    ),
    all<{ email: string; id: string; name: string | null; last_login_at: number | null; sessions: number }>(
      env.DB,
      `SELECT u.email, u.id, u.name, u.last_login_at, (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS sessions
       FROM users u WHERE lower(u.email) IN (SELECT value FROM json_each(?))`,
      t,
      JSON.stringify(adminEmails(env)),
    ),
    all<AdminSecurity["blocked"][number]>(env.DB, `SELECT id, email, name, blocked_at, blocked_reason FROM users WHERE blocked_at IS NOT NULL ORDER BY blocked_at DESC LIMIT 100`),
    all<AdminSecurity["suspended"][number]>(env.DB, `SELECT id, name, suspended_at, suspended_reason FROM orgs WHERE suspended_at IS NOT NULL ORDER BY suspended_at DESC LIMIT 100`),
  ]);

  const byEmail = new Map(admins.map((a) => [a.email.toLowerCase(), a]));
  return {
    stats: {
      sessions: counts?.sessions ?? 0,
      users: counts?.users ?? 0,
      logins_24h: counts?.logins_24h ?? 0,
      impersonations: counts?.impersonations ?? 0,
      blocked_users: counts?.blocked_users ?? 0,
      suspended_orgs: counts?.suspended_orgs ?? 0,
      throttled_24h: counts?.throttled_24h ?? 0,
      public_shares: counts?.public_shares ?? 0,
    },
    sessions: sessions.map((s) => ({
      ...s,
      method: (s.method as SessionMethod | null) ?? null,
      platform_admin: isPlatformAdmin(env, s.user_email),
      current: s.id === currentHash,
    })),
    throttles: throttles.map((r) => {
      const at = r.key.indexOf(":");
      const kind = at > 0 ? r.key.slice(0, at) : r.key;
      return { kind, subject: HASHED_KINDS.has(kind) ? "" : r.key.slice(at + 1), n: r.n, last_at: r.last_at };
    }),
    link_requests: linkRequests,
    admins: adminEmails(env).map((email) => {
      const u = byEmail.get(email);
      return { email, user_id: u?.id ?? null, name: u?.name ?? null, last_login_at: u?.last_login_at ?? null, sessions: u?.sessions ?? 0 };
    }),
    blocked,
    suspended,
  };
}

export async function endSession(env: Env, admin: SessionUser, id: string, currentHash: string | null): Promise<void> {
  if (id === currentHash) throw badRequest("Dette er økten du bruker nå. Logg ut vanlig i stedet.");
  const row = await first<{ email: string }>(env.DB, `SELECT u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`, id);
  if (!row) throw notFound("Økten");
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE id_hash = ?`).bind(id),
    adminLogStatement(env, admin, { action: "session.ended", targetType: "user", summary: `Avsluttet en innlogging for ${row.email}` }),
  ]);
}

/** Logger ut alle unntatt økten plattformadmin bruker nå. Til bruk hvis noe tyder på at innlogginger er kommet på avveie. */
export async function endAllSessions(env: Env, admin: SessionUser, currentHash: string): Promise<number> {
  const [res] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE id_hash != ?`).bind(currentHash),
    env.DB.prepare(`DELETE FROM login_tokens WHERE used_at IS NULL`),
    adminLogStatement(env, admin, { action: "session.ended_all", summary: "Logget ut alle brukere og gjorde ubrukte innloggingslenker ugyldige" }),
  ]);
  return res?.meta?.changes ?? 0;
}

// ─── Delinger ────────────────────────────────────────────────────────────────

const SHARE_TABLE: Record<AdminShareKind, { table: string; entity: string; what: string }> = {
  document: { table: "documents", entity: "document", what: "dokumentet" },
  folder: { table: "building_parts", entity: "part", what: "seksjonen" },
  artifact: { table: "artifacts", entity: "artifact", what: "siden" },
};

export async function listShares(env: Env): Promise<AdminShare[]> {
  return all<AdminShare>(
    env.DB,
    `SELECT * FROM (
       SELECT 'document' AS kind, d.id, d.title, d.share_mode AS mode, d.org_id, o.name AS org_name, COALESCE(b.name, p.name) AS place, d.updated_at
       FROM documents d JOIN orgs o ON o.id = d.org_id LEFT JOIN buildings b ON b.id = d.building_id LEFT JOIN properties p ON p.id = d.property_id
       WHERE d.share_mode IN ('link', 'login')
       UNION ALL
       SELECT 'folder', s.id, s.name, s.share_mode, s.org_id, o.name, b.name, s.updated_at
       FROM building_parts s JOIN orgs o ON o.id = s.org_id JOIN buildings b ON b.id = s.building_id
       WHERE s.share_mode IN ('link', 'login')
       UNION ALL
       SELECT 'artifact', a.id, a.title, a.share_mode, a.org_id, o.name, COALESCE(b.name, p.name), a.updated_at
       FROM artifacts a JOIN orgs o ON o.id = a.org_id LEFT JOIN buildings b ON b.id = a.building_id LEFT JOIN properties p ON p.id = a.property_id
       WHERE a.share_mode IN ('link', 'login')
     ) ORDER BY updated_at DESC LIMIT 2000`,
  );
}

export async function stopShare(env: Env, admin: SessionUser, kind: AdminShareKind, id: string): Promise<void> {
  const spec = SHARE_TABLE[kind];
  const row = await first<{ org_id: string; title: string; org_name: string }>(
    env.DB,
    `SELECT t.org_id, ${kind === "folder" ? "t.name" : "t.title"} AS title, o.name AS org_name FROM ${spec.table} t JOIN orgs o ON o.id = t.org_id WHERE t.id = ?`,
    id,
  );
  if (!row) throw notFound("Delingen");
  const summary = `Sluttet å dele ${spec.what} «${row.title}»`;
  await env.DB.batch([
    env.DB.prepare(`UPDATE ${spec.table} SET share_mode = 'off', share_token = NULL, updated_at = ? WHERE id = ? AND org_id = ?`).bind(now(), id, row.org_id),
    activityStatement(env, { orgId: row.org_id, actor: ADMIN_ACTOR, action: "share.stopped", entityType: spec.entity, entityId: id, summary }),
    adminLogStatement(env, admin, { action: "share.stopped", orgId: row.org_id, orgName: row.org_name, targetType: spec.entity, targetId: id, summary: `${row.org_name}: ${summary}` }),
  ]);
}

// ─── Tilgangsforespørsler ────────────────────────────────────────────────────

type AccessRequestQueryRow = Omit<AdminAccessRequest, "email_kind" | "laft_customer" | "crm"> & {
  org_form: string | null;
  laft_customer: number;
  org_domain_known: number;
};

export async function listAccessRequests(env: Env): Promise<AdminAccessRequest[]> {
  const rows = await all<AccessRequestQueryRow>(
    env.DB,
    `SELECT a.id, a.kind, a.org_nr, a.org_name, a.org_form, a.brand, a.email, a.name, a.user_id, a.ip, a.status, a.ms_error, a.decision_note, a.decided_by, a.decided_at,
            a.org_id, a.created_at, a.work_email_asked_at,
            m.campaign_id, c.name AS campaign_name, m.clicked_at IS NOT NULL AS campaign_clicked,
            EXISTS (SELECT 1 FROM outreach_excluded_orgs x WHERE x.org_nr = a.org_nr) AS laft_customer,
            EXISTS (SELECT 1 FROM outreach_contacts oc WHERE oc.org_nr = a.org_nr AND substr(oc.email, instr(oc.email, '@')) = lower(substr(a.email, instr(a.email, '@')))) AS org_domain_known,
            (SELECT COUNT(*) FROM memberships mm JOIN orgs o ON o.id = mm.org_id WHERE o.org_nr = a.org_nr) AS org_members
     FROM access_requests a
     LEFT JOIN outreach_messages m ON m.id = (
       SELECT m2.id FROM outreach_messages m2 WHERE m2.org_nr = a.org_nr AND m2.status = 'sent' AND m2.sent_at <= a.created_at ORDER BY m2.sent_at DESC LIMIT 1
     )
     LEFT JOIN outreach_campaigns c ON c.id = m.campaign_id
     ORDER BY a.created_at DESC LIMIT 300`,
  );
  // Salgskontaktene for org.nr-ene og e-postene i listen, så navnetreff kan sjekkes med samme regel som Brønnøysund-rollene
  const contacts = rows.length
    ? await all<{ org_nr: string; email: string; name: string | null; source: string }>(
        env.DB,
        `SELECT org_nr, email, name, source FROM outreach_contacts
         WHERE org_nr IN (SELECT value FROM json_each(?1)) OR email IN (SELECT value FROM json_each(?2))`,
        JSON.stringify([...new Set(rows.map((r) => r.org_nr))]),
        JSON.stringify([...new Set(rows.map((r) => r.email.toLowerCase()))]),
      )
    : [];
  return rows.map(({ org_form, org_domain_known, laft_customer, ...r }) => {
    const email = r.email.toLowerCase();
    const byEmail = contacts.find((k) => k.email.toLowerCase() === email);
    const byName = byEmail ? undefined : contacts.find((k) => k.org_nr === r.org_nr && k.name && nameMatches(r.name, k.name));
    const own = org_domain_known || municipalEmailDomain(email, { name: r.org_name ?? "", orgFormKode: org_form === "Kommune" ? "KOMM" : null, website: null });
    const hit = byEmail ?? byName;
    return {
      ...r,
      laft_customer: Boolean(laft_customer),
      email_kind: isOpenMail(email) ? "privat" : own ? "virksomhet" : "annet",
      crm: hit ? { match: byEmail ? "email" : "name", source: hit.source, name: hit.name } : null,
    };
  });
}
