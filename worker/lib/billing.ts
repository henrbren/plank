import type { Env } from "../env";
import { currentAccess } from "./access";
import { first } from "./db";
import { badRequest } from "./http";
import { lookupBrreg } from "./brreg";
import { osloMonthStart } from "./util";
import { PLAN_IDS, PLANS, planOf, SELF_SERVE_PLAN_IDS, type BillingInterval, type BillingStatus, type Plan, type PlanId } from "../../shared/types";

export function isPlatformAdmin(env: Env, email: string): boolean {
  const list = (env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.trim().toLowerCase());
}

export function stripeReady(env: Env): boolean {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_ID);
}

export function stripePriceFor(env: Env, plan: PlanId, interval: BillingInterval = "month"): string | null {
  const year = interval === "year";
  switch (plan) {
    case "basis":
      return (year ? env.STRIPE_PRICE_ID_BASIS_YEARLY : env.STRIPE_PRICE_ID_BASIS) || null;
    case "standard":
      return (year ? env.STRIPE_PRICE_ID_YEARLY : env.STRIPE_PRICE_ID) || null;
    case "pro":
      return (year ? env.STRIPE_PRICE_ID_PRO_YEARLY : env.STRIPE_PRICE_ID_PRO) || null;
    case "kommune":
      return null;
  }
}

/** Plan og betalingsintervall for en Stripe-pris. null når prisen ikke er en av våre. */
export function termsForPrice(env: Env, priceId: string | null | undefined): { plan: PlanId; interval: BillingInterval } | null {
  if (!priceId) return null;
  for (const interval of ["month", "year"] as const) {
    const plan = PLAN_IDS.find((id) => stripePriceFor(env, id, interval) === priceId);
    if (plan) return { plan, interval };
  }
  return null;
}

export function planForPrice(env: Env, priceId: string | null | undefined): PlanId | null {
  return termsForPrice(env, priceId)?.plan ?? null;
}

/** Planer som har pris i Stripe og kan velges */
export function availablePlans(env: Env, interval: BillingInterval = "month"): PlanId[] {
  if (!env.STRIPE_SECRET_KEY) return [];
  return PLAN_IDS.filter((id) => stripePriceFor(env, id, interval));
}

const PUBLIC_FORMS = ["KOMM", "FYLK", "KF", "FKF", "IKS", "STAT", "ORGL", "SF"];

/** Kommune, fylke eller statlig virksomhet. Slås opp i Brønnøysund én gang og huskes. */
export async function isPublicSector(env: Env, orgId: string): Promise<boolean> {
  const org = await first<{ org_nr: string | null; public_sector: number | null }>(env.DB, `SELECT org_nr, public_sector FROM orgs WHERE id = ?`, orgId);
  if (!org?.org_nr) return false;
  if (org.public_sector !== null) return org.public_sector === 1;
  try {
    const company = await lookupBrreg(org.org_nr);
    const yes = company.municipal || PUBLIC_FORMS.includes(company.orgFormKode ?? "");
    await env.DB.prepare(`UPDATE orgs SET public_sector = ? WHERE id = ?`).bind(yes ? 1 : 0, orgId).run();
    return yes;
  } catch {
    return false;
  }
}

export interface PlanRow {
  plan: string;
  plan_peak: string | null;
  plan_peak_month: number | null;
  building_limit: number;
  /** Satt når plattformadmin har bestemt kvoten. Da gjelder den også uten abonnement. */
  limit_by_admin?: number | null;
}

const rank = (plan: Plan) => PLAN_IDS.indexOf(plan.id);

/** Planen som avgjør inkludert bruk: den høyeste organisasjonen har hatt denne måneden */
export function monthPlan(org: Pick<PlanRow, "plan" | "plan_peak" | "plan_peak_month">, monthStart = osloMonthStart()): Plan {
  const current = planOf(org.plan);
  if (!org.plan_peak || org.plan_peak_month !== monthStart) return current;
  const peak = planOf(org.plan_peak);
  return rank(peak) > rank(current) ? peak : current;
}

export function includedOre(org: Pick<PlanRow, "plan" | "plan_peak" | "plan_peak_month">, monthStart = osloMonthStart()): number {
  return monthPlan(org, monthStart).includedAiNok * 100;
}

/** Uten abonnement leser AI så mange dokumenter. Resten venter til organisasjonen betaler. */
export const FREE_DOCUMENTS = 25;
/** AI-bruk for agenter og chat uten abonnement, totalt per organisasjon, i øre inkl. mva. */
export const FREE_AI_ORE = 2500;

const PAID_STATUSES = ["active", "past_due", "demo"];
export const PAID_STATUSES_SQL = `(${PAID_STATUSES.map((s) => `'${s}'`).join(", ")})`;

/** Betaler, har et avtalt abonnement (active uten Stripe) eller er demo. Alt annet er prøve. */
export function hasPaidAccess(status: string | null | undefined): boolean {
  return PAID_STATUSES.includes(status ?? "");
}

export interface AccessRow {
  billing_status: string;
  legacy_source: string | null;
  claimed_at: number | null;
}

/** Flyttet fra Næringsmappa, men ingen har logget inn og tatt over ennå */
export function unclaimedLegacy(org: Pick<AccessRow, "legacy_source" | "claimed_at">): boolean {
  return Boolean(org.legacy_source) && !org.claimed_at;
}

/** Dokumenter AI kan lese nå. Infinity med abonnement, 0 før en flyttet organisasjon er overtatt. */
export async function freeDocumentsLeft(env: Env, orgId: string): Promise<number> {
  const org = await first<AccessRow>(env.DB, `SELECT billing_status, legacy_source, claimed_at FROM orgs WHERE id = ?`, orgId);
  if (!org) return 0;
  if (hasPaidAccess(org.billing_status)) return Infinity;
  if (unclaimedLegacy(org)) return 0;
  const read = await first<{ n: number }>(
    env.DB,
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM documents WHERE org_id = ? AND status = 'ready' LIMIT ?)`,
    orgId,
    FREE_DOCUMENTS,
  );
  return Math.max(0, FREE_DOCUMENTS - (read?.n ?? 0));
}

/**
 * building_limit er en avtalt kvote. Planen gir minst sine egne bygg.
 * Kvoten fra Næringsmappa gjelder først når organisasjonen betaler; byggene den alt har, blir liggende.
 */
export function effectiveBuildingLimit(org: Pick<PlanRow, "plan" | "building_limit" | "limit_by_admin"> & Pick<AccessRow, "billing_status" | "legacy_source">): number {
  const plan = planOf(org.plan).buildings;
  if (org.legacy_source && !hasPaidAccess(org.billing_status) && !org.limit_by_admin) return plan;
  return Math.max(org.building_limit, plan);
}

/** Plattformadmin skal bruke kontoen som Pro. Kundens abonnement i databasen endres ikke. */
export function seesProPlan(): boolean {
  return currentAccess().seesPro === true;
}

/** Et ekte Stripe-abonnement skal vises som det er, også for plattformadmin. */
export function liveSubscription(status: string | null | undefined, stripeSubscriptionId: string | null | undefined): boolean {
  return Boolean(stripeSubscriptionId) && (status === "active" || status === "past_due");
}

export function presentPlan(plan: string | null | undefined, buildingLimit: number, elevate: boolean): { plan: PlanId; buildingLimit: number } {
  const current = planOf(plan);
  if (!elevate) return { plan: current.id, buildingLimit };
  return {
    plan: rank(current) >= rank(PLANS.pro) ? current.id : "pro",
    buildingLimit: Math.max(buildingLimit, PLANS.pro.buildings),
  };
}

/** Bytter plan i databasen. Returnerer forrige plan, eller null hvis den var den samme. */
export async function setPlan(env: Env, orgId: string, plan: PlanId): Promise<PlanId | null> {
  const org = await first<PlanRow>(env.DB, `SELECT plan, plan_peak, plan_peak_month, building_limit FROM orgs WHERE id = ?`, orgId);
  if (!org || org.plan === plan) return null;
  const month = osloMonthStart();
  const peak = monthPlan(org, month);
  await env.DB.prepare(`UPDATE orgs SET plan = ?, plan_peak = ?, plan_peak_month = ? WHERE id = ?`).bind(plan, peak.id, month, orgId).run();
  return planOf(org.plan).id;
}

export async function buildingCount(env: Env, orgId: string): Promise<number> {
  const row = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM buildings WHERE org_id = ?`, orgId);
  return row?.n ?? 0;
}

type LimitRow = Pick<PlanRow, "plan" | "building_limit" | "limit_by_admin"> & Pick<AccessRow, "billing_status" | "legacy_source">;
const LIMIT_SQL = `SELECT plan, building_limit, limit_by_admin, billing_status, legacy_source FROM orgs WHERE id = ?`;

export async function buildingLimit(env: Env, orgId: string): Promise<number> {
  const org = await first<LimitRow>(env.DB, LIMIT_SQL, orgId);
  const limit = org ? effectiveBuildingLimit(org) : PLANS.standard.buildings;
  return seesProPlan() ? Math.max(limit, PLANS.pro.buildings) : limit;
}

/** Stopper nye bygg når organisasjonen har fylt kvoten. Pro eller en avtalt kvote gir flere. */
export async function assertCanAddBuilding(env: Env, orgId: string): Promise<void> {
  const org = await first<LimitRow>(env.DB, LIMIT_SQL, orgId);
  const stored = planOf(org?.plan);
  const plan = seesProPlan() && rank(stored) < rank(PLANS.pro) ? PLANS.pro : stored;
  const limit = Math.max(org ? effectiveBuildingLimit(org) : plan.buildings, seesProPlan() ? PLANS.pro.buildings : 0);
  const count = await buildingCount(env, orgId);
  if (count < limit) return;
  if (limit > plan.buildings) throw badRequest(`Kvoten er ${limit} bygg, og de er i bruk.`);
  const next = SELF_SERVE_PLAN_IDS.map((id) => PLANS[id]).find((candidate) => rank(candidate) > rank(plan));
  const more = next ? `${next.name} dekker ${next.buildings} bygg.` : "Ta kontakt for flere bygg.";
  if (!seesProPlan() && !hasPaidAccess(org?.billing_status)) {
    throw badRequest(`Uten abonnement er det plass til ${limit} bygg, og de er i bruk. Start abonnementet under Abonnement for å legge til flere. ${more}`);
  }
  throw badRequest(`${plan.name} dekker ${limit} bygg, og alle er i bruk. ${more}`);
}

export function billingLabel(status: BillingStatus): string {
  switch (status) {
    case "active":
      return "Betaler";
    case "past_due":
      return "Forfalt";
    case "canceled":
      return "Avsluttet";
    case "demo":
      return "Demo";
    default:
      return "Ikke startet";
  }
}
