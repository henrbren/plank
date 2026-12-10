import type { Env } from "../env";
import { all, first } from "../lib/db";
import { newId, now } from "../lib/util";
import type { AdminBehavior, FunnelStep } from "../../shared/types";

const DAY = 24 * 60 * 60 * 1000;

/** Rekkefølgen i rapporten */
export const FUNNEL_STEPS: FunnelStep[] = ["reveal_seen", "focus_set", "build_started", "page_created", "paywall_seen", "checkout_started", "paid", "digest_sent", "digest_opened"];

/**
 * Fører et steg i salgstrakten. once: «day» fører steget høyst én gang per organisasjon og døgn, «ever» bare første gang.
 * Feil her skal aldri stoppe det brukeren holder på med.
 */
export async function logFunnel(
  env: Env,
  orgId: string,
  step: FunnelStep,
  opts: { userId?: string | null; detail?: string | null; once?: "day" | "ever" } = {},
): Promise<void> {
  try {
    if (opts.once) {
      const since = opts.once === "day" ? now() - DAY : 0;
      const seen = await first<{ n: number }>(env.DB, `SELECT 1 AS n FROM funnel_events WHERE org_id = ? AND step = ? AND created_at >= ? LIMIT 1`, orgId, step, since);
      if (seen) return;
    }
    await env.DB.prepare(`INSERT INTO funnel_events (id, org_id, user_id, step, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(newId("fnl"), orgId, opts.userId ?? null, step, opts.detail?.slice(0, 200) ?? null, now())
      .run();
  } catch (err) {
    console.warn("Kunne ikke føre steg i trakten", step, err);
  }
}

/** Organisasjoner per steg i perioden, og hva de bruker verktøyet til */
export async function funnelReport(env: Env, since: number, orgId: string | null): Promise<Pick<AdminBehavior, "funnel" | "focus">> {
  const [steps, focus] = await Promise.all([
    all<{ step: FunnelStep; orgs: number }>(
      env.DB,
      `SELECT step, COUNT(DISTINCT org_id) AS orgs FROM funnel_events WHERE created_at >= ?1 AND (?2 IS NULL OR org_id = ?2) GROUP BY step`,
      since,
      orgId,
    ),
    all<{ focus: string; orgs: number; chosen: number }>(
      env.DB,
      `SELECT COALESCE(focus, focus_auto) AS focus, COUNT(*) AS orgs, SUM(focus IS NOT NULL) AS chosen
       FROM orgs WHERE COALESCE(focus, focus_auto) IS NOT NULL AND (?1 IS NULL OR id = ?1) GROUP BY 1 ORDER BY orgs DESC`,
      orgId,
    ),
  ]);
  const byStep = new Map(steps.map((s) => [s.step, s.orgs]));
  return { funnel: FUNNEL_STEPS.map((step) => ({ step, orgs: byStep.get(step) ?? 0 })), focus };
}
