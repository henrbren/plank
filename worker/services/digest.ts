import type { Env } from "../env";
import { FOCUS_LABEL } from "../../shared/focus";
import type { Findings, ShowcaseIdea } from "../../shared/types";
import { brandById, brandOrigin, emailFrom } from "../lib/brand";
import { all, first } from "../lib/db";
import { emailConfigured, emailLayout, sendEmail } from "../lib/email";
import { escapeHtml, now, truncate } from "../lib/util";
import { orgFindings } from "./findings";
import { orgFocus } from "./focus";
import { logFunnel } from "./funnel";
import { ideasFor, n, system } from "./showcase";
import { parseOrgModules } from "../../shared/modules";

const DAY = 86_400_000;
/** Ukesbrevet går bare de første ukene av prøveperioden */
const MAX_DIGESTS = 6;
const ORGS_PER_RUN = 15;

interface DigestOrg {
  id: string;
  name: string;
  brand: string | null;
  modules: string | null;
  gift_conversation_id: string | null;
  digest_count: number;
}

interface Recipient {
  user_id: string;
  email: string;
  name: string | null;
  digest_token: string | null;
}

/** Mandag mellom 07 og 11 norsk tid. Cron går hvert kvarter, så alle rekker å få brevet. */
function digestWindow(at = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const weekday = parts.find((p) => p.type === "weekday")?.value;
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  return weekday === "Mon" && hour >= 7 && hour < 11;
}

/** Ukesbrev til organisasjoner som prøver: hva agentene fant, hva som forfaller og ett forslag til noe å bygge */
export async function sendTrialDigests(env: Env, opts: { force?: boolean } = {}): Promise<number> {
  if (!emailConfigured(env) || (!opts.force && !digestWindow())) return 0;
  const t = now();
  const orgs = await all<DigestOrg>(
    env.DB,
    `SELECT o.id, o.name, o.brand, o.modules, o.gift_conversation_id, o.digest_count
     FROM orgs o
     WHERE o.billing_status = 'none' AND o.suspended_at IS NULL
       AND (o.legacy_source IS NULL OR o.claimed_at IS NOT NULL)
       AND o.digest_count < ?1 AND (o.digest_sent_at IS NULL OR o.digest_sent_at < ?2)
       AND o.created_at < ?3
       AND EXISTS (SELECT 1 FROM documents d WHERE d.org_id = o.id AND d.status = 'ready')
     ORDER BY o.digest_sent_at IS NOT NULL, o.digest_sent_at LIMIT ?4`,
    MAX_DIGESTS,
    t - 6 * DAY,
    t - DAY,
    ORGS_PER_RUN,
  );
  let sent = 0;
  for (const org of orgs) {
    // Kravet om sist sendt sørger for at to cron-kjøringer ikke sender samme brev
    const claim = await env.DB.prepare(
      `UPDATE orgs SET digest_sent_at = ?, digest_count = digest_count + 1 WHERE id = ? AND (digest_sent_at IS NULL OR digest_sent_at < ?)`,
    )
      .bind(t, org.id, t - 6 * DAY)
      .run();
    if (!claim.meta.changes) continue;
    try {
      sent += await sendDigest(env, org);
    } catch (err) {
      console.error("Ukesbrev feilet", org.id, err);
    }
  }
  return sent;
}

async function sendDigest(env: Env, org: DigestOrg): Promise<number> {
  const recipients = await all<Recipient>(
    env.DB,
    `SELECT u.id AS user_id, u.email, u.name, m.digest_token
     FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.org_id = ? AND m.role IN ('owner', 'admin') AND m.digest_off = 0
       AND u.email IS NOT NULL AND u.last_login_at IS NOT NULL`,
    org.id,
  );
  if (!recipients.length) return 0;
  const digest = await digestFor(env, org);
  let sent = 0;
  for (const r of recipients) {
    const token = r.digest_token ?? crypto.randomUUID().replaceAll("-", "");
    if (!r.digest_token) await env.DB.prepare(`UPDATE memberships SET digest_token = ? WHERE org_id = ? AND user_id = ?`).bind(token, org.id, r.user_id).run();
    const unsubscribe = `${digest.origin}/api/hooks/digest/${token}`;
    await sendEmail(env, {
      to: r.email,
      from: emailFrom(env, digest.brand),
      ...digest.mail(r.name, unsubscribe),
      headers: { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      idempotencyKey: `digest-${org.id}-${r.user_id}-${new Date().toISOString().slice(0, 10)}`,
    });
    await logFunnel(env, org.id, "digest_sent", { userId: r.user_id });
    sent++;
  }
  return sent;
}

async function digestFor(env: Env, org: DigestOrg) {
  const focus = await orgFocus(env, org.id);
  const [findings, fresh] = await Promise.all([
    orgFindings(env, org.id, focus.focus),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND status = 'ready' AND updated_at > ?`, org.id, now() - 7 * DAY),
  ]);
  // Et nytt forslag hver uke
  const pages = ideasFor(focus.focus, findings, parseOrgModules(org.modules).includes("utleie")).filter((i) => i.kind === "page");
  const idea = pages.length ? pages[org.digest_count % pages.length]! : null;
  const brand = brandById(org.brand);
  const origin = brandOrigin(env, org.brand);
  const mail = (name: string | null, unsubscribe: string) =>
    digestEmail({
      brand: brand.name,
      orgName: org.name,
      firstName: name?.trim().split(/\s+/)[0] || null,
      focus: FOCUS_LABEL[focus.focus],
      findings,
      fresh: fresh?.n ?? 0,
      idea,
      giftLeft: !org.gift_conversation_id,
      buildUrl: idea ? `${origin}/o/${org.id}?bygg=${idea.key}&fra=epost` : `${origin}/o/${org.id}?fra=epost`,
      openUrl: `${origin}/o/${org.id}?fra=epost`,
      unsubscribe,
    });
  return { brand, origin, mail };
}

/** Forhåndsvisning i admin. Sender ingenting og endrer ingenting. */
export async function previewDigest(env: Env, orgId: string): Promise<{ subject: string; html: string } | null> {
  const org = await first<DigestOrg>(env.DB, `SELECT id, name, brand, modules, gift_conversation_id, digest_count FROM orgs WHERE id = ?`, orgId);
  if (!org) return null;
  const owner = await first<{ name: string | null }>(
    env.DB,
    `SELECT u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner' LIMIT 1`,
    orgId,
  );
  const digest = await digestFor(env, org);
  const { subject, html } = digest.mail(owner?.name ?? null, `${digest.origin}/api/hooks/digest/forhandsvisning`);
  return { subject, html };
}

interface DigestInput {
  brand: string;
  orgName: string;
  firstName: string | null;
  focus: string;
  findings: Findings;
  fresh: number;
  idea: ShowcaseIdea | null;
  giftLeft: boolean;
  buildUrl: string;
  openUrl: string;
  unsubscribe: string;
}

export function digestEmail(d: DigestInput): { subject: string; html: string; text: string } {
  const f = d.findings;
  const due = f.serviceOverdue + f.serviceSoon;
  const subject =
    due > 0
      ? `${d.orgName}: ${n(due, "komponent", "komponenter")} skal ha service snart`
      : d.fresh > 0
        ? `${d.orgName}: ${n(d.fresh, "nytt dokument", "nye dokumenter")} lest denne uka`
        : `Dette vet agentene om ${d.orgName}`;

  const facts: [string, string][] = [
    ["Dokumenter lest", f.waiting > 0 ? `${f.read.toLocaleString("nb-NO")} av ${f.documents.toLocaleString("nb-NO")}` : f.read.toLocaleString("nb-NO")],
  ];
  if (f.components > 0) facts.push(["Komponenter funnet", f.components.toLocaleString("nb-NO")]);
  if (f.supplierCount > 0) facts.push(["Leverandører", f.supplierCount.toLocaleString("nb-NO")]);
  if (f.warranties.active > 0) facts.push(["Garantier som gjelder", f.warranties.active.toLocaleString("nb-NO")]);
  if (f.openTasks > 0) facts.push(["Åpne oppgaver", f.openTasks.toLocaleString("nb-NO")]);

  const watch: string[] = [];
  if (f.serviceOverdue > 0) watch.push(`${n(f.serviceOverdue, "komponent har", "komponenter har")} service på overtid`);
  if (f.serviceSoon > 0) watch.push(`${n(f.serviceSoon, "komponent skal", "komponenter skal")} ha service de neste 60 dagene`);
  if (f.warranties.expiring > 0) watch.push(`${n(f.warranties.expiring, "garanti løper", "garantier løper")} ut innen ett år`);
  if (f.missing.length) watch.push(`Ingen dokumenter for ${f.missing.slice(0, 3).map(system).join(", ")}`);

  const lead = `${d.firstName ? `Hei ${escapeHtml(d.firstName)}. ` : ""}Her er det agentene vet om <b>${escapeHtml(d.orgName)}</b> denne uka.`;
  const table = `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:16px 0;border-collapse:collapse">${facts
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 0;border-bottom:1px solid #e4ded4;color:#7a7368">${escapeHtml(label)}</td><td style="padding:6px 0;border-bottom:1px solid #e4ded4;text-align:right;font-weight:600">${escapeHtml(value)}</td></tr>`,
    )
    .join("")}</table>`;
  const watchHtml = watch.length ? `<p style="margin:20px 0 6px;font-weight:600">Verdt å se på</p><ul style="margin:0;padding-left:20px">${watch.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>` : "";
  const highlight = f.highlights[0];
  const highlightHtml = highlight
    ? `<p style="margin:20px 0 6px;font-weight:600">Fra dokumentene</p><p style="margin:0"><b>${escapeHtml(highlight.title)}</b>${highlight.building_name ? ` (${escapeHtml(highlight.building_name)})` : ""}: ${escapeHtml(truncate(highlight.summary, 220))}</p>`
    : "";
  const waitingHtml =
    f.waiting > 0
      ? `<p style="margin:20px 0 0">${escapeHtml(n(f.waiting, "dokument venter", "dokumenter venter"))} på å bli lest. ${
          f.projection
            ? escapeHtml(`Ut fra de første ${f.read} regner vi med rundt ${f.projection.components} komponenter og ${f.projection.suppliers} leverandører når alt er lest.`)
            : "Med abonnement leser agentene resten også."
        }</p>`
      : "";
  const pitch = d.idea?.pitch.replace(/\.$/, "") ?? "";
  const ideaHtml = d.idea
    ? `<p style="margin:24px 0 6px;font-weight:600">Prøv dette: ${escapeHtml(d.idea.title)}</p><p style="margin:0">${escapeHtml(pitch)}. Agenten bygger siden av dokumentene deres, og den holder seg oppdatert.${
        d.giftLeft ? " Den første siden er gratis." : ""
      }</p>`
    : "";
  const footer = `Du får denne e-posten på mandager mens ${escapeHtml(d.orgName)} prøver ${escapeHtml(d.brand)}, tilpasset ${escapeHtml(d.focus.toLowerCase())}. <a href="${escapeHtml(d.unsubscribe)}" style="color:#7a7368">Meld deg av</a>.`;

  const html = emailLayout({
    brand: d.brand,
    title: subject.replace(`${d.orgName}: `, ""),
    bodyHtml: `<p style="margin:0">${lead}</p>${table}${watchHtml}${highlightHtml}${waitingHtml}${ideaHtml}`,
    cta: d.idea ? { label: `Bygg ${d.idea.title.toLowerCase()}`, url: d.buildUrl } : { label: `Åpne ${d.brand}`, url: d.openUrl },
    footer,
  });

  const text = [
    `${d.firstName ? `Hei ${d.firstName}. ` : ""}Her er det agentene vet om ${d.orgName} denne uka.`,
    "",
    ...facts.map(([label, value]) => `${label}: ${value}`),
    ...(watch.length ? ["", "Verdt å se på:", ...watch.map((w) => `- ${w}`)] : []),
    ...(f.waiting > 0 ? ["", `${n(f.waiting, "dokument venter", "dokumenter venter")} på å bli lest.`] : []),
    ...(d.idea ? ["", `Prøv dette: ${d.idea.title}. ${pitch}.${d.giftLeft ? " Den første siden er gratis." : ""}`, d.buildUrl] : ["", d.openUrl]),
    "",
    `Meld deg av: ${d.unsubscribe}`,
  ].join("\n");

  return { subject, html, text };
}

/** Avmelding fra lenken i e-posten. Tokenet er knyttet til medlemskapet. */
export async function unsubscribeDigest(env: Env, token: string): Promise<boolean> {
  const res = await env.DB.prepare(`UPDATE memberships SET digest_off = 1 WHERE digest_token = ?`).bind(token).run();
  return Boolean(res.meta.changes);
}
