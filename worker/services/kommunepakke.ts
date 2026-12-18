import type { Env, SessionUser } from "../env";
import { first } from "../lib/db";
import { badRequest, notFound } from "../lib/http";
import { escapeHtml, now } from "../lib/util";
import { logActivity } from "../lib/activity";
import { setPlan } from "../lib/billing";
import { forgetAiPause } from "../lib/usage";
import { releaseHeldDocuments } from "../lib/boligmappa";
import { emailConfigured, emailLayout, sendEmail } from "../lib/email";
import { brandById, brandOrigin, emailFrom } from "../lib/brand";
import { adminLog } from "./admin";
import { logFunnel } from "./funnel";
import { KOMMUNE_FEATURES } from "../../shared/types";

const DAY = 24 * 60 * 60 * 1000;

function staffEmails(env: Env): string[] {
  return (env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

interface OrgRow {
  name: string;
  org_nr: string | null;
  brand: string | null;
  billing_status: string;
  plan: string;
  stripe_subscription_id: string | null;
  quote_requested_at: number | null;
  quote_requested_by: string | null;
}

const ORG_SQL = `SELECT name, org_nr, brand, billing_status, plan, stripe_subscription_id, quote_requested_at, quote_requested_by FROM orgs WHERE id = ?`;

/** Kunden ber om tilbud. Plattformadmin får e-post med det som trengs for å ta kontakt, høyst én gang i døgnet per organisasjon. */
export async function requestKommuneQuote(
  env: Env,
  user: SessionUser,
  orgId: string,
  input: { phone: string | null; message: string | null },
): Promise<{ quote_requested_at: number }> {
  const org = await first<OrgRow>(env.DB, ORG_SQL, orgId);
  if (!org) throw notFound("Organisasjonen");
  if (org.plan === "kommune" && org.billing_status === "active") throw badRequest("Kommunepakken er allerede slått på.");
  const t = now();
  await env.DB.prepare(`UPDATE orgs SET quote_requested_at = ?, quote_requested_by = ? WHERE id = ?`).bind(t, user.id, orgId).run();
  await logActivity(env, {
    orgId,
    actor: { type: "user", id: user.id, name: user.name ?? user.email },
    action: "billing.quote_requested",
    entityType: "org",
    entityId: orgId,
    summary: "Ba om tilbud på kommunepakken",
  });

  const staff = staffEmails(env);
  if (staff.length && emailConfigured(env) && !(org.quote_requested_at && t - org.quote_requested_at < DAY)) {
    const buildings = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM buildings WHERE org_id = ?`, orgId);
    const who = user.name ? `${user.name} (${user.email})` : user.email;
    const lines = [
      `${who} ber om tilbud på kommunepakken for ${org.name}${org.org_nr ? ` (${org.org_nr})` : ""}.`,
      `Bygg i Plank nå: ${buildings?.n ?? 0}.`,
      input.phone ? `Telefon: ${input.phone}` : null,
      input.message ? `Melding: ${input.message}` : null,
      "",
      `Slå på pakken under Abonnement i admin: ${brandOrigin(env, null)}/admin/orgs/${orgId}`,
    ].filter((l): l is string => l !== null);
    await sendEmail(env, {
      to: staff,
      from: emailFrom(env, brandById(org.brand)),
      replyTo: user.email,
      idempotencyKey: `kommune-quote-${orgId}-${Math.floor(t / DAY)}`,
      subject: `Kommunepakke: ${org.name} vil ha tilbud`,
      html: lines.map((l) => (l ? `<p>${escapeHtml(l)}</p>` : "")).join(""),
      text: lines.join("\n"),
    }).catch((err) => console.error("Kunne ikke sende tilbudsforespørsel", orgId, err));
  }
  return { quote_requested_at: t };
}

/**
 * Plattformadmin slår kommunepakken på eller av. På: avtalt abonnement uten Stripe, AI-bruken faktureres ikke,
 * og dokumentene som ventet på abonnement, leses. Av: kontoen går tilbake til prøve, og ingenting slettes.
 */
export async function setKommunepakke(env: Env, admin: SessionUser, orgId: string, on: boolean, note: string | null): Promise<void> {
  const org = await first<OrgRow>(env.DB, ORG_SQL, orgId);
  if (!org) throw notFound("Organisasjonen");
  const active = org.plan === "kommune" && org.billing_status === "active";

  if (on) {
    if (org.stripe_subscription_id && (org.billing_status === "active" || org.billing_status === "past_due")) {
      throw badRequest("Kunden har et aktivt Stripe-abonnement. Avslutt det i Stripe først, så de ikke betaler to ganger.");
    }
    await env.DB.prepare(
      `UPDATE orgs SET billing_status = 'active', billing_note = ?, stripe_subscription_id = NULL, quote_requested_at = NULL, quote_requested_by = NULL WHERE id = ?`,
    )
      .bind(note, orgId)
      .run();
    await setPlan(env, orgId, "kommune");
    forgetAiPause(orgId);
    if (active) {
      await adminLog(env, admin, { action: "org.billing", orgId, orgName: org.name, summary: `${org.name}: Endret avtalen for kommunepakken${note ? ` til «${note}»` : ""}` });
      return;
    }
    await releaseHeldDocuments(env, orgId).catch((err) => console.error("Kunne ikke slippe dokumenter", orgId, err));
    await logFunnel(env, orgId, "paid", { userId: admin.id, detail: "kommune", once: "ever" });
    await logActivity(env, {
      orgId,
      actor: { type: "system", name: "Plank" },
      action: "billing.kommune_started",
      entityType: "org",
      entityId: orgId,
      summary: "Kommunepakken er slått på",
    });
    await adminLog(env, admin, { action: "org.billing", orgId, orgName: org.name, summary: `${org.name}: Slo på kommunepakken${note ? ` («${note}»)` : ""}` });
    await welcome(env, orgId, org);
    return;
  }

  if (!active) throw badRequest("Kommunepakken er ikke slått på.");
  await env.DB.prepare(`UPDATE orgs SET billing_status = 'canceled', billing_note = NULL WHERE id = ?`).bind(orgId).run();
  await setPlan(env, orgId, "standard");
  forgetAiPause(orgId);
  await logActivity(env, {
    orgId,
    actor: { type: "system", name: "Plank" },
    action: "billing.kommune_ended",
    entityType: "org",
    entityId: orgId,
    summary: "Kommunepakken er avsluttet",
  });
  await adminLog(env, admin, { action: "org.billing", orgId, orgName: org.name, summary: `${org.name}: Avsluttet kommunepakken` });
}

/** Til eieren og den som ba om tilbud */
async function welcome(env: Env, orgId: string, org: OrgRow): Promise<void> {
  if (!emailConfigured(env)) return;
  const owner = await first<{ email: string }>(
    env.DB,
    `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner' ORDER BY m.created_at LIMIT 1`,
    orgId,
  );
  const asker = org.quote_requested_by ? await first<{ email: string }>(env.DB, `SELECT email FROM users WHERE id = ?`, org.quote_requested_by) : null;
  const to = [...new Set([owner?.email, asker?.email].filter((e): e is string => Boolean(e)))];
  if (!to.length) return;
  const brand = brandById(org.brand);
  const url = `${brandOrigin(env, org.brand)}/o/${orgId}`;
  const body =
    `<p>Kommunepakken er slått på for <b>${escapeHtml(org.name)}</b>.</p>` +
    `<ul>${KOMMUNE_FEATURES.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>` +
    "<p>AI-en leser nå alle dokumentene, og agentene jobber uten grense for bruk. Prisen følger avtalen, og fakturaen kommer fra oss.</p>" +
    "<p>Inviter kollegaene fra innstillingene. De som har e-post på kommunens domene, kan også be om tilgang selv.</p>";
  const text = [
    `Kommunepakken er slått på for ${org.name}.`,
    "",
    ...KOMMUNE_FEATURES.map((f) => `- ${f}`),
    "",
    "AI-en leser nå alle dokumentene, og agentene jobber uten grense for bruk. Prisen følger avtalen, og fakturaen kommer fra oss.",
    "",
    url,
  ].join("\n");
  await sendEmail(env, {
    to,
    from: emailFrom(env, brand),
    idempotencyKey: `kommune-started-${orgId}`,
    subject: `Kommunepakken i ${brand.name} er slått på`,
    html: emailLayout({ title: "Kommunepakken er slått på", bodyHtml: body, cta: { label: `Åpne ${brand.name}`, url }, brand: brand.name }),
    text,
  }).catch((err) => console.warn("Kunne ikke sende velkomst for kommunepakken", orgId, err));
}
