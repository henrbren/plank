import { Hono, type Context } from "hono";
import { z } from "zod";
import { getCookie } from "hono/cookie";
import { sha256 } from "../lib/util";
import { endAllSessions, endSession, listAccessRequests, listShares, securitySnapshot, stopShare } from "../services/adminSecurity";
import type { AppEnv } from "../env";
import { setMembersFrom } from "../services/orgLinks";
import { askPendingForWorkEmail } from "../services/accessRequests";
import { ADMIN_SESSION_COOKIE, createImpersonationSession, IMPERSONATION_TTL_MS, SESSION_COOKIE, setSessionCookie } from "../lib/auth";
import { isPlatformAdmin, setPlan } from "../lib/billing";
import { all, first } from "../lib/db";
import { ApiError, badRequest, body, forbidden, notFound } from "../lib/http";
import { listLegacyCustomers, processLegacyQueue, queueLegacy, syncLegacyCustomers, unqueueLegacy } from "../services/legacy";
import { listSameier, setupSameie } from "../services/sameie";
import {
  addMember,
  adminLog,
  deleteOrg,
  grantCredits,
  logSupportView,
  removeMember,
  setMemberRole,
  setOrgSuspended,
  setUserBlocked,
  signOutUser,
  updateOrgIdentity,
} from "../services/admin";
import { listAdminLog, listOrgs, listUsers, opsSnapshot, orgDetail, usageReport, userDetail } from "../services/adminReports";
import { forgetAiPause } from "../lib/usage";
import { behaviorReport } from "../services/clicks";
import { previewDigest } from "../services/digest";
import { listDomains, verifyDomainByPlatform } from "../services/domains";
import { outreach } from "./outreach";
import { setKommunepakke } from "../services/kommunepakke";
import { PLANS, SELF_SERVE_PLAN_IDS, type OrgSummary, type PlanId, type SelfServePlanId } from "../../shared/types";
import { BRANDS, type BrandId } from "../../shared/brand";

export const admin = new Hono<AppEnv>();

admin.use("*", async (c, next) => {
  const email = c.get("user").email;
  if (!isPlatformAdmin(c.env, email)) throw forbidden("Bare plattformadministrator har tilgang");
  await next();
});

admin.route("/outreach", outreach);

const ROLE = z.enum(["owner", "admin", "member"]);
const BRAND_IDS = Object.keys(BRANDS) as [BrandId, ...BrandId[]];

admin.get("/", async (c) => c.json(await listOrgs(c.env)));

admin.get("/signups", async (c) => {
  const rows = await all<{
    id: string;
    org_nr: string;
    org_name: string | null;
    org_form: string | null;
    brand: string;
    status: string;
    email: string;
    name: string | null;
    created_at: number;
  }>(c.env.DB, `SELECT id, org_nr, org_name, org_form, brand, status, email, name, created_at FROM brand_signups ORDER BY created_at DESC LIMIT 100`);
  return c.json({ signups: rows });
});

// ─── Flytting fra Næringsmappa ───────────────────────────────────────────────

admin.get("/migration", async (c) => c.json({ customers: await listLegacyCustomers(c.env) }));

admin.post("/migration/sync", async (c) => {
  try {
    const res = await syncLegacyCustomers(c.env);
    await adminLog(c.env, c.get("user"), { action: "migration.synced", summary: `Hentet kundelisten fra Næringsmappa (${res.total} kunder)` });
    return c.json(res);
  } catch (err) {
    throw new ApiError(502, err instanceof Error ? err.message : "Fikk ikke hentet kundelisten fra boligmappa-ms");
  }
});

admin.post("/migration/queue", async (c) => {
  const input = await body(c, z.object({ orgNrs: z.array(z.string().regex(/^\d{9}$/)).max(2000).optional() }));
  const queued = await queueLegacy(c.env, input.orgNrs?.length ? input.orgNrs : null);
  await adminLog(c.env, c.get("user"), {
    action: "migration.queued",
    summary: input.orgNrs?.length === 1 ? `La ${input.orgNrs[0]} i flyttekøen` : `La ${queued} kunder i flyttekøen`,
  });
  c.executionCtx.waitUntil(processLegacyQueue(c.env, c.executionCtx).catch((err) => console.error("Flyttekøen stoppet", err)));
  return c.json({ queued });
});

admin.post("/migration/unqueue", async (c) => {
  const unqueued = await unqueueLegacy(c.env);
  await adminLog(c.env, c.get("user"), { action: "migration.unqueued", summary: `Stoppet flyttekøen (${unqueued} tatt ut)` });
  return c.json({ unqueued });
});

// ─── Sameier ─────────────────────────────────────────────────────────────────

admin.get("/sameier", async (c) => c.json({ sameier: await listSameier(c.env) }));

admin.post("/sameier", async (c) => {
  const input = await body(
    c,
    z.object({
      orgNr: z.string().min(9).max(20),
      matrikkel: z.string().max(200).optional(),
      buildings: z
        .array(z.object({ number: z.string().regex(/^\d{4,12}$/, "Bygningsnummeret skal bare ha siffer"), bmn: z.string().max(40).optional() }))
        .min(1)
        .max(200),
    }),
  );
  const res = await setupSameie(c.env, input, c.executionCtx);
  const made = res.buildings.filter((b) => b.status === "created").length;
  await adminLog(c.env, c.get("user"), {
    action: res.created ? "sameie.created" : "sameie.updated",
    orgId: res.orgId,
    orgName: res.name,
    summary: res.created ? `Satte opp sameiet ${res.name} med ${made} bygg` : `La inn ${made} bygg i ${res.name}`,
  });
  return c.json(res);
});

// ─── Drift, bruk og logg ─────────────────────────────────────────────────────

admin.get("/ops", async (c) => c.json(await opsSnapshot(c.env)));

/** Ukesbrevet slik eieren ville fått det nå */
admin.get("/digest/:orgId", async (c) => {
  const preview = await previewDigest(c.env, c.req.param("orgId"));
  if (!preview) throw notFound("Organisasjonen");
  return c.json(preview);
});

admin.get("/behavior", async (c) => {
  const days = Math.min(30, Math.max(1, Number(c.req.query("days")) || 30));
  return c.json(await behaviorReport(c.env, days, c.req.query("org") || null));
});

admin.get("/usage", async (c) => {
  const days = Math.min(365, Math.max(1, Number(c.req.query("days")) || 30));
  return c.json(await usageReport(c.env, days));
});

admin.get("/log", async (c) => {
  const before = Number(c.req.query("before"));
  return c.json({ entries: await listAdminLog(c.env, { q: c.req.query("q") ?? null, before: Number.isFinite(before) && before > 0 ? before : null }) });
});

// ─── Sikkerhet ───────────────────────────────────────────────────────────────

async function currentSessionHash(c: Context<AppEnv>): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  return token ? sha256(token) : null;
}

admin.get("/security", async (c) => c.json(await securitySnapshot(c.env, await currentSessionHash(c))));

admin.delete("/sessions/:id", async (c) => {
  await endSession(c.env, c.get("user"), c.req.param("id"), await currentSessionHash(c));
  return c.json({ ok: true });
});

admin.post("/sessions/end-all", async (c) => {
  const input = await body(c, z.object({ confirm: z.string() }));
  if (input.confirm.trim().toUpperCase() !== "LOGG UT ALLE") throw badRequest("Skriv LOGG UT ALLE for å bekrefte");
  const current = await currentSessionHash(c);
  if (!current || c.get("user").impersonator) throw forbidden();
  return c.json({ sessions: await endAllSessions(c.env, c.get("user"), current) });
});

admin.get("/shares", async (c) => c.json({ shares: await listShares(c.env) }));

admin.delete("/shares/:kind/:id", async (c) => {
  const kind = z.enum(["document", "folder", "artifact"]).safeParse(c.req.param("kind"));
  if (!kind.success) throw badRequest("Ukjent type deling");
  await stopShare(c.env, c.get("user"), kind.data, c.req.param("id"));
  return c.json({ ok: true });
});

admin.get("/access-requests", async (c) => c.json({ requests: await listAccessRequests(c.env) }));

/** Ber kommuneforespørsler med privat e-post om å logge inn med adressen i kommunen i stedet */
admin.post("/access-requests/ask-work-email", async (c) => {
  const { ids } = await body(c, z.object({ ids: z.array(z.string().max(40)).min(1).max(200) }));
  const res = await askPendingForWorkEmail(c.env, ids);
  if (res.sent) {
    await adminLog(c.env, c.get("user"), {
      action: "access.work_email_asked",
      summary: `Ba ${res.sent} ${res.sent === 1 ? "kommuneforespørsel" : "kommuneforespørsler"} med privat e-post bruke e-post fra kommunen`,
      targetType: ids.length === 1 ? "access_request" : null,
      targetId: ids.length === 1 ? ids[0] : null,
    });
  }
  return c.json(res);
});

// ─── Brukere ─────────────────────────────────────────────────────────────────

admin.get("/users", async (c) => c.json({ users: await listUsers(c.env, c.req.query("q") ?? null) }));

admin.get("/users/:userId", async (c) => c.json(await userDetail(c.env, c.req.param("userId"), await currentSessionHash(c))));

admin.post("/users/:userId/block", async (c) => {
  const input = await body(c, z.object({ blocked: z.boolean(), reason: z.string().trim().max(300).nullable().optional() }));
  await setUserBlocked(c.env, c.get("user"), c.req.param("userId"), input.blocked, input.reason || null);
  return c.json({ ok: true });
});

/** «Logg inn som»: plattformadmin får en kortvarig økt som brukeren. Egen økt ligger i en egen cookie til det avsluttes. */
admin.post("/users/:userId/impersonate", async (c) => {
  const input = await body(c, z.object({ orgId: z.string().min(1).optional() }));
  const me = c.get("user");
  const target = await first<{ id: string; email: string }>(c.env.DB, `SELECT id, email FROM users WHERE id = ?`, c.req.param("userId"));
  if (!target) throw notFound("Brukeren");
  if (target.id === me.id) throw badRequest("Det er deg selv");
  if (isPlatformAdmin(c.env, target.email)) throw forbidden("Du kan ikke logge inn som en annen plattformadministrator");
  let org: { id: string; name: string } | null = null;
  if (input.orgId) {
    org = await first<{ id: string; name: string }>(
      c.env.DB,
      `SELECT o.id, o.name FROM orgs o JOIN memberships m ON m.org_id = o.id WHERE o.id = ? AND m.user_id = ?`,
      input.orgId,
      target.id,
    );
    if (!org) throw badRequest("Brukeren er ikke medlem av denne organisasjonen");
  }
  const adminToken = getCookie(c, SESSION_COOKIE);
  if (!adminToken) throw forbidden();
  const token = await createImpersonationSession(c.env, target.id, me.id, c.req.header("user-agent") ?? null, c.req.header("cf-connecting-ip") ?? null);
  setSessionCookie(c, adminToken, ADMIN_SESSION_COOKIE, IMPERSONATION_TTL_MS);
  setSessionCookie(c, token, SESSION_COOKIE, IMPERSONATION_TTL_MS);
  await adminLog(c.env, me, {
    action: "user.impersonated",
    orgId: org?.id,
    orgName: org?.name,
    targetType: "user",
    targetId: target.id,
    summary: `Logget inn som ${target.email}${org ? ` i ${org.name}` : ""}`,
  });
  return c.json({ redirect: org ? `/o/${org.id}` : "/" });
});

admin.post("/users/:userId/signout", async (c) => c.json({ sessions: await signOutUser(c.env, c.get("user"), c.req.param("userId")) }));

// ─── Organisasjoner ──────────────────────────────────────────────────────────

admin.get("/orgs/:orgId", async (c) => c.json(await orgDetail(c.env, c.req.param("orgId"))));

/** Det arbeidsflaten trenger for å vise kunden med lesetilgang */
admin.get("/orgs/:orgId/view", async (c) => {
  const orgId = c.req.param("orgId");
  const org = await first<{ id: string; name: string }>(c.env.DB, `SELECT id, name FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Organisasjonen");
  await logSupportView(c.env, c.get("user"), orgId);
  const summary: OrgSummary = { id: org.id, name: org.name, role: "member", can_edit: false, limited: false, expires_on: null, bm_notify: false, support: true };
  return c.json(summary);
});

admin.patch("/orgs/:orgId", async (c) => {
  const orgId = c.req.param("orgId");
  const input = await body(
    c,
    z.object({
      name: z.string().trim().min(1).max(200).optional(),
      brand: z.enum(BRAND_IDS).nullable().optional(),
      org_nr: z.string().regex(/^\d{9}$/, "Organisasjonsnummeret må ha 9 siffer").nullable().optional(),
      building_limit: z.number().int().min(0).max(10000).optional(),
      billing_note: z.string().trim().max(500).nullable().optional(),
      plan: z.enum(SELF_SERVE_PLAN_IDS as [SelfServePlanId, ...SelfServePlanId[]]).optional(),
    }),
  );
  const org = await first<{ name: string; stripe_subscription_id: string | null; building_limit: number; billing_note: string | null; plan: PlanId }>(
    c.env.DB,
    `SELECT name, stripe_subscription_id, building_limit, billing_note, plan FROM orgs WHERE id = ?`,
    orgId,
  );
  if (!org) throw notFound("Organisasjonen");
  const actor = c.get("user");

  if (input.name !== undefined || input.brand !== undefined || input.org_nr !== undefined) {
    await updateOrgIdentity(c.env, actor, orgId, { name: input.name, brand: input.brand, org_nr: input.org_nr });
  }

  const changes: string[] = [];
  const limit = input.building_limit ?? org.building_limit;
  const note = input.billing_note !== undefined ? input.billing_note || null : org.billing_note;
  if (limit !== org.building_limit) changes.push(`kvoten fra ${org.building_limit} til ${limit} bygg`);
  if (note !== org.billing_note) changes.push(note ? `notatet til «${note}»` : "fjernet notatet");
  if (changes.length) {
    await c.env.DB.prepare(`UPDATE orgs SET building_limit = ?, billing_note = ?, limit_by_admin = CASE WHEN ? THEN 1 ELSE limit_by_admin END WHERE id = ?`)
      .bind(limit, note, limit !== org.building_limit ? 1 : 0, orgId)
      .run();
  }
  // Med Stripe-abonnement styres planen av prisen i Stripe, ellers settes den her.
  if (input.plan && input.plan !== org.plan && !org.stripe_subscription_id) {
    await setPlan(c.env, orgId, input.plan);
    forgetAiPause(orgId);
    changes.push(`planen til ${PLANS[input.plan].name}`);
  }
  if (changes.length) {
    await adminLog(c.env, actor, { action: "org.billing", orgId, orgName: input.name ?? org.name, summary: `${input.name ?? org.name}: Endret ${changes.join(", ")}` });
  }
  return c.json({ ok: true });
});

/** Kommunepakken: avtalt abonnement uten Stripe. Notatet er avtalen (pris, periode, kontaktperson). */
admin.put("/orgs/:orgId/kommunepakke", async (c) => {
  const input = await body(c, z.object({ on: z.boolean(), note: z.string().trim().max(500).nullable().optional() }));
  await setKommunepakke(c.env, c.get("user"), c.req.param("orgId"), input.on, input.note || null);
  return c.json({ ok: true });
});

admin.put("/orgs/:orgId/members-from", async (c) => {
  const input = await body(c, z.object({ source: z.string().trim().max(64).nullable() }));
  return c.json(await setMembersFrom(c.env, c.get("user"), c.req.param("orgId"), input.source || null));
});

admin.get("/orgs/:orgId/domains", async (c) => c.json(await listDomains(c.env, c.req.param("orgId"))));

/** Når kunden ikke får lagt inn TXT-posten selv. Bare etter at eierskapet til domenet er sjekket på annen måte. */
admin.post("/orgs/:orgId/domains/:id/verify", async (c) => {
  const orgId = c.req.param("orgId");
  const domain = await verifyDomainByPlatform(c.env, orgId, c.req.param("id"), c.get("user"));
  await adminLog(c.env, c.get("user"), { action: "domain.verified", orgId, summary: `Bekreftet domenet ${domain} manuelt` });
  return c.json({ ok: true });
});

admin.post("/orgs/:orgId/suspend", async (c) => {
  const input = await body(c, z.object({ suspended: z.boolean(), reason: z.string().trim().max(300).nullable().optional() }));
  await setOrgSuspended(c.env, c.get("user"), c.req.param("orgId"), input.suspended, input.reason || null);
  return c.json({ ok: true });
});

admin.delete("/orgs/:orgId", async (c) => {
  const orgId = c.req.param("orgId");
  const input = await body(c, z.object({ confirm: z.string() }));
  const org = await first<{ name: string; stripe_subscription_id: string | null; billing_status: string }>(
    c.env.DB,
    `SELECT name, stripe_subscription_id, billing_status FROM orgs WHERE id = ?`,
    orgId,
  );
  if (!org) throw notFound("Organisasjonen");
  if (input.confirm.trim() !== org.name) throw badRequest("Skriv navnet på organisasjonen nøyaktig for å bekrefte");
  if (org.stripe_subscription_id && org.billing_status !== "canceled") {
    throw badRequest("Kunden har et aktivt Stripe-abonnement. Avslutt det i Stripe først, så det ikke trekkes mer.");
  }
  return c.json(await deleteOrg(c.env, c.get("user"), orgId, c.executionCtx));
});

admin.post("/orgs/:orgId/members", async (c) => {
  const input = await body(c, z.object({ email: z.string().trim().email("Ugyldig e-postadresse"), role: ROLE }));
  return c.json(await addMember(c.env, c.get("user"), c.req.param("orgId"), input.email, input.role), 201);
});

admin.patch("/orgs/:orgId/members/:userId", async (c) => {
  const input = await body(c, z.object({ role: ROLE }));
  await setMemberRole(c.env, c.get("user"), c.req.param("orgId"), c.req.param("userId"), input.role);
  return c.json({ ok: true });
});

admin.delete("/orgs/:orgId/members/:userId", async (c) => {
  await removeMember(c.env, c.get("user"), c.req.param("orgId"), c.req.param("userId"));
  return c.json({ ok: true });
});

admin.post("/orgs/:orgId/credits", async (c) => {
  const input = await body(
    c,
    z.object({ amountNok: z.number().int().min(1).max(100_000), months: z.number().int().min(1).max(24), note: z.string().trim().max(200).nullable().optional() }),
  );
  await grantCredits(c.env, c.get("user"), c.req.param("orgId"), input.amountNok, input.months, input.note || null);
  return c.json({ ok: true });
});
