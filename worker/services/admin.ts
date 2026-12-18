import type { Env, SessionUser } from "../env";
import { activityStatement } from "../lib/activity";
import { all, first } from "../lib/db";
import { ApiError, badRequest, notFound } from "../lib/http";
import { newId, normalizeEmail, now } from "../lib/util";
import { queueOrgVectorPurge } from "../lib/vectors";
import { BRANDS, type BrandId } from "../../shared/brand";
import { isLaftCustomer } from "./laftCustomers";

const ADMIN_ACTOR = { type: "system" as const, name: "Plattformadministrator" };

// ─── Logg ────────────────────────────────────────────────────────────────────

export interface AdminLogInput {
  action: string;
  summary: string;
  orgId?: string | null;
  orgName?: string | null;
  targetType?: string | null;
  targetId?: string | null;
}

export function adminLogStatement(env: Env, admin: SessionUser, e: AdminLogInput): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO admin_log (id, admin_id, admin_email, action, org_id, org_name, target_type, target_id, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(newId("alg"), admin.id, admin.email, e.action, e.orgId ?? null, e.orgName ?? null, e.targetType ?? null, e.targetId ?? null, e.summary.slice(0, 500), now());
}

export async function adminLog(env: Env, admin: SessionUser, e: AdminLogInput): Promise<void> {
  try {
    await adminLogStatement(env, admin, e).run();
  } catch (err) {
    console.error("Kunne ikke skrive til admin-loggen", err);
  }
}

/** Lesetilgang i en kundes arbeidsflate logges én gang i timen per kunde, ikke for hver forespørsel. */
export async function logSupportView(env: Env, admin: SessionUser, orgId: string): Promise<void> {
  const recent = await first(
    env.DB,
    `SELECT 1 FROM admin_log WHERE admin_id = ? AND org_id = ? AND action = 'org.viewed' AND created_at > ? LIMIT 1`,
    admin.id,
    orgId,
    now() - 60 * 60 * 1000,
  );
  if (recent) return;
  const org = await first<{ name: string }>(env.DB, `SELECT name FROM orgs WHERE id = ?`, orgId);
  if (!org) return;
  await adminLog(env, admin, { action: "org.viewed", orgId, orgName: org.name, summary: `Åpnet arbeidsflaten til ${org.name} med lesetilgang` });
}

// ─── Puls fra cron og kø ─────────────────────────────────────────────────────

export async function notePulse(env: Env, key: "cron" | "queue"): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO platform_state (key, value, updated_at) VALUES (?, NULL, ?) ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at`,
  )
    .bind(key, now())
    .run()
    .catch((err) => console.error("Puls feilet", key, err));
}

// ─── Organisasjoner ──────────────────────────────────────────────────────────

interface OrgRow {
  id: string;
  name: string;
}

async function orgOrThrow(env: Env, orgId: string): Promise<OrgRow> {
  const org = await first<OrgRow>(env.DB, `SELECT id, name FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Organisasjonen");
  return org;
}

/** Tabeller som ryddes med egne regler i stedet for å slettes */
const KEPT_TABLES = new Set(["orgs", "legacy_customers", "access_requests", "admin_log"]);

async function orgTables(env: Env): Promise<string[]> {
  const rows = await all<{ name: string }>(
    env.DB,
    `SELECT DISTINCT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) p ON p.name = 'org_id'
     WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%'`,
  );
  return rows.map((r) => r.name).filter((name) => !KEPT_TABLES.has(name) && /^[a-z0-9_]+$/.test(name));
}

/**
 * Sletter organisasjonen med alle data. Tabellene finnes fra skjemaet, så nye tabeller med org_id tas med.
 * Filene i R2 legges i kø og slettes av cron, fordi store kunder har flere tusen filer.
 */
export async function deleteOrg(env: Env, admin: SessionUser, orgId: string, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<{ rows: number }> {
  const org = await orgOrThrow(env, orgId);
  const tables = await orgTables(env);
  const t = now();
  const results = await env.DB.batch([
    env.DB.prepare(`PRAGMA defer_foreign_keys = on`),
    queueOrgVectorPurge(env, orgId),
    env.DB.prepare(`DELETE FROM document_text WHERE document_id IN (SELECT id FROM documents WHERE org_id = ?)`).bind(orgId),
    env.DB.prepare(`DELETE FROM artifact_versions WHERE artifact_id IN (SELECT id FROM artifacts WHERE org_id = ?)`).bind(orgId),
    ...tables.map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE org_id = ?`).bind(orgId)),
    env.DB.prepare(`UPDATE legacy_customers SET status = 'new', org_id = NULL, error = NULL, updated_at = ? WHERE org_id = ?`).bind(t, orgId),
    env.DB.prepare(`UPDATE access_requests SET org_id = NULL WHERE org_id = ?`).bind(orgId),
    env.DB.prepare(`DELETE FROM orgs WHERE id = ?`).bind(orgId),
    env.DB.prepare(`INSERT OR IGNORE INTO file_purges (prefix, created_at) VALUES (?, ?), (?, ?)`).bind(`orgs/${orgId}/`, t, `help/${orgId}/`, t),
    adminLogStatement(env, admin, { action: "org.deleted", orgId, orgName: org.name, summary: `Slettet ${org.name} med alle data og filer` }),
  ]);
  const rows = results.reduce((sum, r) => sum + (r.meta?.changes ?? 0), 0);
  ctx.waitUntil(purgeFiles(env, 20_000).catch((err) => console.error("Sletting av filer feilet", err)));
  return { rows };
}

/** Sletter filer under prefiksene i file_purges til tiden er brukt opp. */
export async function purgeFiles(env: Env, budgetMs = 20_000): Promise<number> {
  const until = Date.now() + budgetMs;
  const prefixes = await all<{ prefix: string }>(env.DB, `SELECT prefix FROM file_purges ORDER BY created_at LIMIT 10`);
  let deleted = 0;
  for (const { prefix } of prefixes) {
    if (!/^(orgs|help)\/org_[a-z0-9]+\/$/.test(prefix)) {
      await env.DB.prepare(`DELETE FROM file_purges WHERE prefix = ?`).bind(prefix).run();
      continue;
    }
    while (Date.now() < until) {
      const list = await env.FILES.list({ prefix, limit: 1000 });
      const keys = list.objects.map((o) => o.key).filter((key) => key.startsWith(prefix));
      if (keys.length === 0) {
        await env.DB.prepare(`DELETE FROM file_purges WHERE prefix = ?`).bind(prefix).run();
        break;
      }
      await env.FILES.delete(keys);
      deleted += keys.length;
    }
    if (Date.now() >= until) break;
  }
  return deleted;
}

export interface OrgPatch {
  name?: string;
  brand?: string | null;
  org_nr?: string | null;
}

export async function updateOrgIdentity(env: Env, admin: SessionUser, orgId: string, patch: OrgPatch): Promise<void> {
  const org = await first<{ name: string; brand: string | null; org_nr: string | null }>(env.DB, `SELECT name, brand, org_nr FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Organisasjonen");
  const changes: string[] = [];
  const next = { ...org };
  if (patch.name !== undefined && patch.name !== org.name) {
    changes.push(`navn fra «${org.name}» til «${patch.name}»`);
    next.name = patch.name;
  }
  if (patch.brand !== undefined && patch.brand !== org.brand) {
    changes.push(`merkevare til ${BRANDS[(patch.brand ?? "plank") as BrandId]?.name ?? patch.brand}`);
    next.brand = patch.brand;
  }
  if (patch.org_nr !== undefined && patch.org_nr !== org.org_nr) {
    changes.push(patch.org_nr ? `organisasjonsnummer til ${patch.org_nr}` : "fjernet organisasjonsnummeret");
    next.org_nr = patch.org_nr;
  }
  if (changes.length === 0) return;
  const summary = `Endret ${changes.join(", ")}`;
  await env.DB.batch([
    env.DB.prepare(`UPDATE orgs SET name = ?, brand = ?, org_nr = ? WHERE id = ?`).bind(next.name, next.brand, next.org_nr, orgId),
    activityStatement(env, { orgId, actor: ADMIN_ACTOR, action: "org.updated", entityType: "org", entityId: orgId, summary }),
    adminLogStatement(env, admin, { action: "org.updated", orgId, orgName: next.name, summary: `${org.name}: ${summary}` }),
  ]);
}

export async function setOrgSuspended(env: Env, admin: SessionUser, orgId: string, suspended: boolean, reason: string | null): Promise<void> {
  const org = await orgOrThrow(env, orgId);
  const orgNr = suspended ? null : (await first<{ org_nr: string | null }>(env.DB, `SELECT org_nr FROM orgs WHERE id = ?`, orgId))?.org_nr;
  if (await isLaftCustomer(env, orgNr)) {
    throw badRequest("Kunden står på «Kunder fra før» under Utsendelser, og kontoen stenges igjen av seg selv. Fjern den fra lista der for å åpne kontoen.");
  }
  const summary = suspended ? `Stengte kontoen${reason ? `: ${reason}` : ""}` : "Åpnet kontoen igjen";
  await env.DB.batch([
    env.DB.prepare(`UPDATE orgs SET suspended_at = ?, suspended_reason = ? WHERE id = ?`).bind(suspended ? now() : null, suspended ? reason : null, orgId),
    activityStatement(env, { orgId, actor: ADMIN_ACTOR, action: suspended ? "org.suspended" : "org.reopened", entityType: "org", entityId: orgId, summary }),
    adminLogStatement(env, admin, { action: suspended ? "org.suspended" : "org.reopened", orgId, orgName: org.name, summary: `${org.name}: ${summary}` }),
  ]);
}

// ─── Medlemmer ───────────────────────────────────────────────────────────────

type Role = "owner" | "admin" | "member";
const ROLE_NAME: Record<Role, string> = { owner: "eier", admin: "administrator", member: "medlem" };

export async function addMember(env: Env, admin: SessionUser, orgId: string, rawEmail: string, role: Role): Promise<{ userId: string }> {
  const org = await orgOrThrow(env, orgId);
  const email = normalizeEmail(rawEmail);
  let user = await first<{ id: string }>(env.DB, `SELECT id FROM users WHERE email = ?`, email);
  const t = now();
  const statements: D1PreparedStatement[] = [];
  if (!user) {
    user = { id: newId("usr") };
    statements.push(env.DB.prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`).bind(user.id, email, t));
  } else if (await first(env.DB, `SELECT 1 FROM memberships WHERE org_id = ? AND user_id = ?`, orgId, user.id)) {
    throw badRequest(`${email} er allerede medlem. Endre rollen i listen i stedet.`);
  }
  const summary = `La til ${email} som ${ROLE_NAME[role]}`;
  statements.push(
    env.DB.prepare(
      `INSERT INTO memberships (org_id, user_id, role, can_edit, scope, invited_by, created_at, updated_at) VALUES (?, ?, ?, 1, 'all', ?, ?, ?)`,
    ).bind(orgId, user.id, role, admin.id, t, t),
    env.DB.prepare(`UPDATE orgs SET claimed_at = COALESCE(claimed_at, ?) WHERE id = ? AND ? = 'owner'`).bind(t, orgId, role),
    activityStatement(env, { orgId, actor: ADMIN_ACTOR, action: "member.invited", entityType: "user", entityId: user.id, summary }),
    adminLogStatement(env, admin, { action: "member.added", orgId, orgName: org.name, targetType: "user", targetId: user.id, summary: `${org.name}: ${summary}` }),
  );
  await env.DB.batch(statements);
  return { userId: user.id };
}

export async function setMemberRole(env: Env, admin: SessionUser, orgId: string, userId: string, role: Role): Promise<void> {
  const org = await orgOrThrow(env, orgId);
  const target = await first<{ role: Role; email: string }>(
    env.DB,
    `SELECT m.role, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.user_id = ?`,
    orgId,
    userId,
  );
  if (!target) throw notFound("Medlemmet");
  if (target.role === role) return;
  const summary = `Endret ${target.email} fra ${ROLE_NAME[target.role]} til ${ROLE_NAME[role]}`;
  // Administratorer og eiere ser hele porteføljen, slik som i vanlig medlemsstyring.
  const widen = role !== "member";
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE memberships SET role = ?, can_edit = CASE WHEN ? THEN 1 ELSE can_edit END, scope = CASE WHEN ? THEN 'all' ELSE scope END,
         expires_at = CASE WHEN ? THEN NULL ELSE expires_at END, updated_at = ? WHERE org_id = ? AND user_id = ?`,
    ).bind(role, widen ? 1 : 0, widen ? 1 : 0, widen ? 1 : 0, now(), orgId, userId),
    ...(widen ? [env.DB.prepare(`DELETE FROM membership_scope WHERE org_id = ? AND user_id = ?`).bind(orgId, userId)] : []),
    env.DB.prepare(`UPDATE orgs SET claimed_at = COALESCE(claimed_at, ?) WHERE id = ? AND ? = 'owner'`).bind(now(), orgId, role),
    activityStatement(env, { orgId, actor: ADMIN_ACTOR, action: "member.updated", entityType: "user", entityId: userId, summary }),
    adminLogStatement(env, admin, { action: "member.role", orgId, orgName: org.name, targetType: "user", targetId: userId, summary: `${org.name}: ${summary}` }),
  ]);
}

export async function removeMember(env: Env, admin: SessionUser, orgId: string, userId: string): Promise<void> {
  const org = await orgOrThrow(env, orgId);
  const target = await first<{ email: string }>(
    env.DB,
    `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.user_id = ?`,
    orgId,
    userId,
  );
  if (!target) throw notFound("Medlemmet");
  const summary = `Fjernet tilgangen til ${target.email}`;
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM membership_scope WHERE org_id = ? AND user_id = ?`).bind(orgId, userId),
    env.DB.prepare(`DELETE FROM memberships WHERE org_id = ? AND user_id = ?`).bind(orgId, userId),
    activityStatement(env, { orgId, actor: ADMIN_ACTOR, action: "member.removed", entityType: "user", entityId: userId, summary }),
    adminLogStatement(env, admin, { action: "member.removed", orgId, orgName: org.name, targetType: "user", targetId: userId, summary: `${org.name}: ${summary}` }),
  ]);
}

// ─── Brukere ─────────────────────────────────────────────────────────────────

export async function setUserBlocked(env: Env, admin: SessionUser, userId: string, blocked: boolean, reason: string | null): Promise<void> {
  if (userId === admin.id) throw badRequest("Du kan ikke sperre deg selv");
  const user = await first<{ email: string }>(env.DB, `SELECT email FROM users WHERE id = ?`, userId);
  if (!user) throw notFound("Brukeren");
  await env.DB.batch([
    env.DB.prepare(`UPDATE users SET blocked_at = ?, blocked_reason = ? WHERE id = ?`).bind(blocked ? now() : null, blocked ? reason : null, userId),
    ...(blocked ? [env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId)] : []),
    adminLogStatement(env, admin, {
      action: blocked ? "user.blocked" : "user.unblocked",
      targetType: "user",
      targetId: userId,
      summary: blocked ? `Sperret ${user.email}${reason ? `: ${reason}` : ""}` : `Opphevet sperringen av ${user.email}`,
    }),
  ]);
}

export async function signOutUser(env: Env, admin: SessionUser, userId: string): Promise<number> {
  const user = await first<{ email: string }>(env.DB, `SELECT email FROM users WHERE id = ?`, userId);
  if (!user) throw notFound("Brukeren");
  const [res] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
    adminLogStatement(env, admin, { action: "user.signed_out", targetType: "user", targetId: userId, summary: `Logget ut ${user.email} på alle enheter` }),
  ]);
  return res?.meta?.changes ?? 0;
}

// ─── Kreditter ───────────────────────────────────────────────────────────────

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export async function grantCredits(env: Env, admin: SessionUser, orgId: string, amountNok: number, months: number, note: string | null): Promise<void> {
  const org = await orgOrThrow(env, orgId);
  if (!Number.isInteger(amountNok) || amountNok <= 0 || amountNok > 100_000) throw new ApiError(400, "Beløpet må være mellom 1 og 100 000 kr");
  const t = now();
  const ore = amountNok * 100;
  const id = newId("crg");
  const summary = `Ga ${amountNok.toLocaleString("nb-NO")} kr i AI-kreditt, gyldig i ${months} måneder${note ? ` (${note})` : ""}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO credit_grants (id, org_id, pack_id, credit_ore, price_ore, remaining_ore, stripe_session_id, purchased_at, expires_at)
       VALUES (?, ?, 'admin', ?, 0, ?, ?, ?, ?)`,
    ).bind(id, orgId, ore, ore, `admin:${id}`, t, t + months * MONTH_MS),
    activityStatement(env, { orgId, actor: ADMIN_ACTOR, action: "credits.granted", summary: `Fikk ${amountNok.toLocaleString("nb-NO")} kr i AI-kreditt` }),
    adminLogStatement(env, admin, { action: "credits.granted", orgId, orgName: org.name, summary: `${org.name}: ${summary}` }),
  ]);
}
