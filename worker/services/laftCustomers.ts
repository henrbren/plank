/**
 * Kunder LAFT har fra før («Kunder fra før» under Utsendelser) skal ikke inn i Plank.
 * Nye stoppes i innloggingen, og kontoer som finnes fra før stenges (data beholdes).
 * Fjernes virksomheten fra lista, åpnes kontoen igjen.
 */
import type { Env } from "../env";
import { activityStatement } from "../lib/activity";
import { all, first } from "../lib/db";
import { now } from "../lib/util";

/** Lagres i orgs.suspended_reason, så vi vet hvilke stengte kontoer lista styrer */
export const LAFT_CUSTOMER_REASON = "LAFT-kunde fra før";

const ACTOR = { type: "system" as const, name: "LAFT" };

export async function isLaftCustomer(env: Env, orgNr: string | null | undefined): Promise<boolean> {
  if (!orgNr) return false;
  return Boolean(await first(env.DB, `SELECT 1 AS x FROM outreach_excluded_orgs WHERE org_nr = ?`, orgNr));
}

/** Teksten brukeren ser når kommunen eller virksomheten allerede er kunde hos LAFT */
export function laftCustomerMessage(name: string, municipal: boolean): string {
  return municipal
    ? `${name} er allerede kunde hos LAFT og bruker LAFT Kommune. Logg inn der, på kommune.laft.io.`
    : `${name} er allerede kunde hos LAFT. Ta kontakt med LAFT på hei@mappa.laft.io.`;
}

/** Stenger kontoene til virksomheter på lista. Uten org.nr: alle på lista (cron). Returnerer antall som ble stengt. */
export async function lockLaftCustomers(env: Env, orgNrs?: string[]): Promise<number> {
  const rows = await all<{ id: string; name: string }>(
    env.DB,
    orgNrs
      ? `SELECT o.id, o.name FROM orgs o WHERE o.suspended_at IS NULL AND o.org_nr IN (SELECT value FROM json_each(?1))
           AND o.org_nr IN (SELECT org_nr FROM outreach_excluded_orgs)`
      : `SELECT o.id, o.name FROM orgs o JOIN outreach_excluded_orgs x ON x.org_nr = o.org_nr WHERE o.suspended_at IS NULL`,
    ...(orgNrs ? [JSON.stringify(orgNrs)] : []),
  );
  if (!rows.length) return 0;
  const t = now();
  await env.DB.batch(
    rows.flatMap((o) => [
      env.DB.prepare(`UPDATE orgs SET suspended_at = ?, suspended_reason = ? WHERE id = ? AND suspended_at IS NULL`).bind(t, LAFT_CUSTOMER_REASON, o.id),
      activityStatement(env, {
        orgId: o.id,
        actor: ACTOR,
        action: "org.suspended",
        entityType: "org",
        entityId: o.id,
        summary: "Stengte kontoen: kunde hos LAFT fra før",
      }),
    ]),
  );
  return rows.length;
}

/** Åpner kontoer som ble stengt fordi virksomheten sto på lista. Andre stengte kontoer røres ikke. */
export async function unlockLaftCustomer(env: Env, orgNr: string): Promise<number> {
  const rows = await all<{ id: string }>(env.DB, `SELECT id FROM orgs WHERE org_nr = ? AND suspended_reason = ?`, orgNr, LAFT_CUSTOMER_REASON);
  if (!rows.length) return 0;
  await env.DB.batch(
    rows.flatMap((o) => [
      env.DB.prepare(`UPDATE orgs SET suspended_at = NULL, suspended_reason = NULL WHERE id = ?`).bind(o.id),
      activityStatement(env, {
        orgId: o.id,
        actor: ACTOR,
        action: "org.reopened",
        entityType: "org",
        entityId: o.id,
        summary: "Åpnet kontoen igjen: fjernet fra kunder fra før",
      }),
    ]),
  );
  return rows.length;
}
