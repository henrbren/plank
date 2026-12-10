import type { Env, SessionUser } from "../env";
import { all, first } from "../lib/db";
import { logActivity } from "../lib/activity";
import { badRequest, notFound } from "../lib/http";
import { now } from "../lib/util";
import { adminLog } from "./admin";

/**
 * Medlemmer i kilden blir også medlemmer i organisasjoner som henter medlemmer derfra.
 * Eier blir administrator. Bare medlemmer med tilgang til hele kilden følger med.
 * Fjernes noen fra kilden, blir de stående i den koblede til en admin fjerner dem.
 */
const LINK_SQL = `
  INSERT OR IGNORE INTO memberships (org_id, user_id, role, can_edit, created_at, updated_at)
  SELECT o.id, m.user_id, CASE WHEN m.role = 'member' THEN 'member' ELSE 'admin' END, m.can_edit, ?1, ?1
  FROM memberships m JOIN orgs o ON o.members_from = m.org_id
  WHERE m.scope = 'all' AND (m.role != 'member' OR m.expires_at IS NULL OR m.expires_at > ?1)`;

/** Kalles når brukeren åpner appen. Billig når det ikke finnes koblinger. */
export async function syncLinkedMemberships(env: Env, user: Pick<SessionUser, "id" | "email" | "name">): Promise<void> {
  const added = await all<{ id: string; name: string; source: string }>(
    env.DB,
    `SELECT o.id, o.name, s.name AS source FROM memberships m
       JOIN orgs o ON o.members_from = m.org_id JOIN orgs s ON s.id = m.org_id
     WHERE m.user_id = ? AND m.scope = 'all'
       AND NOT EXISTS (SELECT 1 FROM memberships x WHERE x.org_id = o.id AND x.user_id = m.user_id)`,
    user.id,
  );
  if (!added.length) return;
  await env.DB.prepare(`${LINK_SQL} AND m.user_id = ?2`).bind(now(), user.id).run();
  const who = user.name ?? user.email;
  for (const o of added) {
    await logActivity(env, { orgId: o.id, actor: { type: "system", name: "Plank" }, action: "member.linked", summary: `${who} ble medlem fordi hen er medlem i ${o.source}` });
  }
}

/** Plattformadmin kobler (eller kobler fra) medlemmene. Alle nåværende medlemmer i kilden legges til med en gang. */
export async function setMembersFrom(env: Env, actor: SessionUser, orgId: string, source: string | null): Promise<{ added: number }> {
  const org = await first<{ id: string; name: string }>(env.DB, `SELECT id, name FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Organisasjonen");
  if (!source) {
    await env.DB.prepare(`UPDATE orgs SET members_from = NULL WHERE id = ?`).bind(orgId).run();
    await adminLog(env, actor, { action: "org.members_from", orgId, orgName: org.name, summary: `${org.name}: Henter ikke lenger medlemmer fra en annen organisasjon` });
    return { added: 0 };
  }
  const key = source.replace(/\s/g, "");
  const from = await first<{ id: string; name: string; members_from: string | null }>(
    env.DB,
    `SELECT id, name, members_from FROM orgs WHERE id = ?1 OR org_nr = ?1 ORDER BY created_at LIMIT 1`,
    key,
  );
  if (!from) throw notFound("Organisasjonen det skal hentes medlemmer fra");
  if (from.id === orgId) throw badRequest("En organisasjon kan ikke hente medlemmer fra seg selv");
  if (from.members_from === orgId) throw badRequest(`${from.name} henter alt medlemmer herfra`);
  await env.DB.prepare(`UPDATE orgs SET members_from = ? WHERE id = ?`).bind(from.id, orgId).run();
  const res = await env.DB.prepare(`${LINK_SQL} AND o.id = ?2`).bind(now(), orgId).run();
  const added = res.meta.changes ?? 0;
  await adminLog(env, actor, {
    action: "org.members_from",
    orgId,
    orgName: org.name,
    summary: `${org.name}: Henter medlemmer fra ${from.name}${added ? ` (${added} lagt til)` : ""}`,
  });
  if (added) {
    await logActivity(env, { orgId, actor: { type: "system", name: "Plank" }, action: "member.linked", summary: `${added} medlemmer fra ${from.name} fikk tilgang` });
  }
  return { added };
}
