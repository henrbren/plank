/**
 * Flytting fra Næringsmappa på lite.laft.io.
 *
 * Kundelisten (org.nr med koblede Boligmappa-bygg) kommer fra boligmappa-ms. Hver kunde blir en
 * organisasjon uten eier, og dokumentene hentes fra Boligmappa før noen logger inn.
 * Første person med rolle i Brønnøysund blir eier, de neste blir administratorer.
 * Brukere fra Næringsmappa-området blir medlemmer når eieren eller en administrator logger inn med LAFT.
 */
import type { Env } from "../env";
import { logActivity } from "../lib/activity";
import { emailAllowed } from "../lib/auth";
import { nextRunAt } from "../agent/schedule";
import { AGENT_TEMPLATES } from "../agent/templates";
import { boligmappaConfigured, connectBoligmappa, releaseHeldDocuments, startBoligmappaTransfer, type BmActor } from "../lib/boligmappa";
import { fetchLegacyCustomers } from "../lib/boligmappaMs";
import { brandOrigin, emailFrom } from "../lib/brand";
import { brregRoles, lookupBrreg, nameMatches, type BrregCompany } from "../lib/brreg";
import { all, first } from "../lib/db";
import { emailConfigured, sendEmail } from "../lib/email";
import { ApiError } from "../lib/http";
import { hostOf, laftAreaOrgNr, laftAreaUsers, type LaftAccountRow } from "../lib/laft";
import { escapeHtml, newId, now } from "../lib/util";
import { BRANDS, type BrandId } from "../../shared/brand";
import type { LegacyCustomer, LegacyStatus, Role } from "../../shared/types";
import { createOrg } from "../routes/orgs";
import { connectOrg, grantAgents } from "./laft";

export const LEGACY_HOST = "lite.laft.io";
/** Samme vilkår som i Næringsmappa: ingen byggkvote å snakke om */
const LEGACY_BUILDING_LIMIT = 10_000;
const LEGACY_NOTE = "Flyttet fra Næringsmappa (lite.laft.io). Samme vilkår som før.";
/** Boligmappa-API-et er tregt. Flyttingen skal ikke fortrenge kunder som henter selv. */
const MAX_ACTIVE_IMPORTS = 3;
const PER_TICK = 2;
const STUCK_MS = 15 * 60 * 1000;
const BACKFILL_STALE_MS = 60 * 60 * 1000;
const MAX_AREA_USERS = 500;

const IMPORT_ACTOR: BmActor = { type: "agent", id: "boligmappa", name: "Boligmappa-henting" };
const MIGRATION_ACTOR = { type: "system" as const, name: "Flytting fra Næringsmappa" };

export function isLegacyServer(serverUrl: string): boolean {
  return hostOf(serverUrl) === LEGACY_HOST;
}

function brandFor(company: BrregCompany): BrandId {
  return company.orgFormKode === "ESEK" || company.orgFormKode === "BRL" ? "sameie" : "naeringsmappa";
}

// ─── Kundelisten ─────────────────────────────────────────────────────────────

export async function syncLegacyCustomers(env: Env): Promise<{ total: number; existing: number }> {
  const customers = await fetchLegacyCustomers(env, LEGACY_HOST);
  const t = now();
  const rows = customers
    .filter((c) => /^\d{9}$/.test(c.orgNr))
    .map((c) => ({
      orgNr: c.orgNr,
      buildings: c.buildings,
      buildingCount: c.buildings.length,
      documents: Number(c.documents) || 0,
      contactEmail: c.contactEmail?.trim().toLowerCase() || null,
      contactName: c.contactName?.trim() || null,
    }));
  // json_each holder oss under grensen på 100 parametere per spørring
  for (let i = 0; i < rows.length; i += 200) {
    await env.DB.prepare(
      `INSERT INTO legacy_customers (org_nr, host, buildings, building_count, document_count, contact_email, contact_name, status, synced_at, created_at, updated_at)
       SELECT json_extract(j.value, '$.orgNr'), ?1, json(json_extract(j.value, '$.buildings')), json_extract(j.value, '$.buildingCount'),
              json_extract(j.value, '$.documents'), json_extract(j.value, '$.contactEmail'), json_extract(j.value, '$.contactName'), 'new', ?2, ?2, ?2
         FROM json_each(?3) j WHERE true
       ON CONFLICT(org_nr) DO UPDATE SET
         buildings = excluded.buildings, building_count = excluded.building_count, document_count = excluded.document_count,
         contact_email = excluded.contact_email, contact_name = excluded.contact_name, synced_at = excluded.synced_at, updated_at = excluded.updated_at`,
    )
      .bind(LEGACY_HOST, t, JSON.stringify(rows.slice(i, i + 200)))
      .run();
  }
  // Kunder som allerede har en organisasjon i Plank (f.eks. registrert via Vipps) får ingen ny
  await env.DB.prepare(
    `UPDATE legacy_customers
        SET status = 'existing', org_id = (SELECT o.id FROM orgs o WHERE o.org_nr = legacy_customers.org_nr ORDER BY o.created_at LIMIT 1), updated_at = ?
      WHERE status IN ('new', 'error') AND EXISTS (SELECT 1 FROM orgs o WHERE o.org_nr = legacy_customers.org_nr)`,
  )
    .bind(t)
    .run();
  const existing = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM legacy_customers WHERE status = 'existing'`);
  return { total: rows.length, existing: existing?.n ?? 0 };
}

export async function listLegacyCustomers(env: Env): Promise<LegacyCustomer[]> {
  const rows = await all<{
    org_nr: string;
    org_name: string | null;
    org_form: string | null;
    building_count: number;
    document_count: number;
    contact_email: string | null;
    contact_name: string | null;
    status: LegacyStatus;
    org_id: string | null;
    error: string | null;
    updated_at: number;
    claimed_at: number | null;
    members: number | null;
    buildings: number | null;
    documents: number | null;
    import_status: string | null;
  }>(
    env.DB,
    `SELECT l.org_nr, COALESCE(o.name, l.org_name) AS org_name, l.org_form, l.building_count, l.document_count, l.contact_email, l.contact_name,
            l.status, l.org_id, l.error, l.updated_at, o.claimed_at,
            (SELECT COUNT(*) FROM memberships m WHERE m.org_id = o.id) AS members,
            (SELECT COUNT(*) FROM buildings b WHERE b.org_id = o.id) AS buildings,
            (SELECT COUNT(*) FROM documents d WHERE d.org_id = o.id) AS documents,
            (SELECT s.status FROM bm_sources s WHERE s.org_id = o.id) AS import_status
       FROM legacy_customers l LEFT JOIN orgs o ON o.id = l.org_id
      ORDER BY l.org_name IS NULL, l.org_name, l.org_nr`,
  );
  return rows.map((r) => ({
    orgNr: r.org_nr,
    name: r.org_name,
    orgForm: r.org_form,
    linkedBuildings: r.building_count,
    laftDocuments: r.document_count,
    contactEmail: r.contact_email,
    contactName: r.contact_name,
    status: r.status,
    orgId: r.org_id,
    error: r.error,
    updatedAt: r.updated_at,
    claimed: Boolean(r.claimed_at) || (r.status === "existing" && (r.members ?? 0) > 0),
    members: r.members ?? 0,
    buildings: r.buildings ?? 0,
    documents: r.documents ?? 0,
    importStatus: r.import_status,
  }));
}

/** Legger kunder i kø. Tom liste betyr alle som ikke er opprettet ennå. */
export async function queueLegacy(env: Env, orgNrs: string[] | null): Promise<number> {
  const t = now();
  const stuck = t - STUCK_MS;
  const where = `(status IN ('new', 'error') OR (status = 'creating' AND updated_at < ?2))`;
  const res = orgNrs
    ? await env.DB.prepare(`UPDATE legacy_customers SET status = 'queued', error = NULL, updated_at = ?1 WHERE ${where} AND org_nr IN (SELECT value FROM json_each(?3))`)
        .bind(t, stuck, JSON.stringify(orgNrs))
        .run()
    : await env.DB.prepare(`UPDATE legacy_customers SET status = 'queued', error = NULL, updated_at = ?1 WHERE ${where}`).bind(t, stuck).run();
  return res.meta.changes ?? 0;
}

export async function unqueueLegacy(env: Env): Promise<number> {
  const res = await env.DB.prepare(`UPDATE legacy_customers SET status = 'new', updated_at = ? WHERE status = 'queued'`).bind(now()).run();
  return res.meta.changes ?? 0;
}

/** Kjøres fra cron. Oppretter noen få om gangen, og bare når Boligmappa-køen fra flyttingen har plass. */
export async function processLegacyQueue(env: Env, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<number> {
  // Etterhentingen av bygg fra Næringsmappa går som en sjekk (auto_import = 0). En sjekk som har stått stille lenge, teller ikke.
  const active = await first<{ n: number }>(
    env.DB,
    `SELECT COUNT(*) AS n FROM orgs o JOIN bm_sources s ON s.org_id = o.id
      WHERE o.legacy_source IS NOT NULL AND o.claimed_at IS NULL AND (
        (s.status IN ('idle', 'syncing') AND s.auto_import = 1 AND s.transfer_mail_at IS NULL)
        OR (s.status = 'syncing' AND s.auto_import = 0 AND s.updated_at > ?)
      )`,
    now() - BACKFILL_STALE_MS,
  );
  const slots = Math.min(PER_TICK, MAX_ACTIVE_IMPORTS - (active?.n ?? 0));
  if (slots <= 0) return 0;
  const rows = await all<{ org_nr: string }>(env.DB, `SELECT org_nr FROM legacy_customers WHERE status = 'queued' ORDER BY building_count, org_nr LIMIT ?`, slots);
  let created = 0;
  for (const row of rows) {
    if (await createLegacyOrg(env, row.org_nr, ctx)) created += 1;
  }
  return created;
}

async function setLegacy(env: Env, orgNr: string, patch: { status: LegacyStatus; org_id?: string | null; error?: string | null; org_name?: string | null; org_form?: string | null }) {
  await env.DB.prepare(
    `UPDATE legacy_customers SET status = ?, org_id = COALESCE(?, org_id), error = ?, org_name = COALESCE(?, org_name), org_form = COALESCE(?, org_form), updated_at = ? WHERE org_nr = ?`,
  )
    .bind(patch.status, patch.org_id ?? null, patch.error ?? null, patch.org_name ?? null, patch.org_form ?? null, now(), orgNr)
    .run();
}

/** Oppretter én kunde. Returnerer true hvis det ble laget en ny organisasjon. */
export async function createLegacyOrg(env: Env, orgNr: string, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<boolean> {
  const claim = await env.DB.prepare(`UPDATE legacy_customers SET status = 'creating', updated_at = ? WHERE org_nr = ? AND status = 'queued'`).bind(now(), orgNr).run();
  if (!claim.meta.changes) return false;
  try {
    const existing = await first<{ id: string; name: string }>(env.DB, `SELECT id, name FROM orgs WHERE org_nr = ? ORDER BY created_at LIMIT 1`, orgNr);
    if (existing) {
      await setLegacy(env, orgNr, { status: "existing", org_id: existing.id, org_name: existing.name });
      return false;
    }
    let company: BrregCompany;
    try {
      company = await lookupBrreg(orgNr);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        await setLegacy(env, orgNr, { status: "skipped", error: "Finnes ikke i Brønnøysundregistrene (slettet?)" });
        return false;
      }
      throw err;
    }
    const org = await createMigratedOrg(env, company, null, ctx);
    await setLegacy(env, orgNr, { status: "created", org_id: org.id, org_name: company.name, org_form: company.orgForm });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await setLegacy(env, orgNr, { status: "error", error: message.slice(0, 300) });
    return false;
  }
}

/** Ny organisasjon på samme vilkår som i Næringsmappa, med henting fra Boligmappa i gang */
async function createMigratedOrg(env: Env, company: BrregCompany, ownerId: string | null, ctx?: { waitUntil(promise: Promise<unknown>): void }) {
  const org = await createOrg(env, company.name.slice(0, 100), ownerId);
  const t = now();
  await env.DB.prepare(
    `UPDATE orgs SET org_nr = ?, brand = ?, legacy_source = ?, claimed_at = ?, building_limit = MAX(building_limit, ?), billing_note = COALESCE(billing_note, ?) WHERE id = ?`,
  )
    .bind(company.orgNr, brandFor(company), LEGACY_HOST, ownerId ? t : null, LEGACY_BUILDING_LIMIT, LEGACY_NOTE, org.id)
    .run();
  await logActivity(env, {
    orgId: org.id,
    actor: MIGRATION_ACTOR,
    action: "org.migrated",
    entityType: "org",
    entityId: org.id,
    summary: `Flyttet fra Næringsmappa (${LEGACY_HOST})`,
  });
  // Byggene fra Næringsmappa og tilgangslistene kommer med når hentingen har lest lista fra Boligmappa (addGrantedBuildings)
  if (boligmappaConfigured(env)) {
    await connectBoligmappa(env, org.id, company.orgNr, { autoImport: true });
    await grantAgents(env, org.id, ["boligmappa"]);
    await startBoligmappaTransfer(env, org.id, IMPORT_ACTOR, ctx);
  }
  return org;
}

// ─── Inn i organisasjonen ────────────────────────────────────────────────────

export type JoinVia = "brreg" | "laft";

interface Joiner {
  id: string;
  email: string;
  name: string | null;
}

/**
 * Finnes det allerede en organisasjon med org.nr, går brukeren inn i den i stedet for å lage en ny.
 * Rolle i Brønnøysund: eier hvis ingen eier finnes, ellers administrator (eierne får e-post).
 * Bruker i Næringsmappa-området uten rolle: medlem.
 */
export async function joinByOrgNr(
  env: Env,
  user: Joiner,
  orgNr: string,
  via: JoinVia,
  opts: { laftRole?: string | null; detail?: string | null; ownerOk?: boolean } = {},
): Promise<{ orgId: string; role: Role; joined: boolean } | null> {
  const org = await first<{ id: string; name: string; brand: string | null }>(env.DB, `SELECT id, name, brand FROM orgs WHERE org_nr = ? ORDER BY created_at LIMIT 1`, orgNr);
  if (!org) return null;
  const owner = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM memberships WHERE org_id = ? AND role = 'owner'`, org.id);
  const hasOwner = (owner?.n ?? 0) > 0;
  const role: Role = via === "brreg" ? (hasOwner || opts.ownerOk === false ? "admin" : "owner") : "member";

  const member = await first<{ role: Role }>(env.DB, `SELECT role FROM memberships WHERE org_id = ? AND user_id = ?`, org.id, user.id);
  if (member) {
    // Kom inn som medlem fra Næringsmappa, og har nå vist rolle i Brønnøysund
    if (via === "brreg" && member.role === "member") {
      await env.DB.prepare(`UPDATE memberships SET role = ?, can_edit = 1, scope = 'all', expires_at = NULL, updated_at = ? WHERE org_id = ? AND user_id = ?`)
        .bind(role, now(), org.id, user.id)
        .run();
      if (role === "owner") await startClaimedOrg(env, org.id, user.id);
      const who = user.name ?? user.email;
      await logActivity(env, {
        orgId: org.id,
        actor: { type: "user", id: user.id, name: who },
        action: role === "owner" ? "org.claimed" : "member.promoted",
        summary: `${who} ble ${role === "owner" ? "eier" : "administrator"} (${opts.detail ?? "rolle i Brønnøysund"})`,
      });
      return { orgId: org.id, role, joined: false };
    }
    return { orgId: org.id, role: member.role, joined: false };
  }
  const canEdit = via === "brreg" || laftCanEdit(opts.laftRole) ? 1 : 0;
  const t = now();
  const res = await env.DB.prepare(`INSERT OR IGNORE INTO memberships (org_id, user_id, role, can_edit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(org.id, user.id, role, canEdit, t, t)
    .run();
  if (!res.meta.changes) return { orgId: org.id, role, joined: false };

  if (role === "owner") await startClaimedOrg(env, org.id, user.id);
  const who = user.name ?? user.email;
  const why = opts.detail ?? (via === "brreg" ? "rolle i Brønnøysund" : "bruker i Næringsmappa");
  await logActivity(env, {
    orgId: org.id,
    actor: { type: "user", id: user.id, name: who },
    action: role === "owner" ? "org.claimed" : "member.joined",
    summary: role === "owner" ? `${who} overtok organisasjonen (${why})` : `${who} ble med som ${role === "admin" ? "administrator" : "medlem"} (${why})`,
  });
  if (role === "admin") await notifyOwners(env, org, who, why);
  return { orgId: org.id, role, joined: true };
}

function laftCanEdit(title: string | null | undefined): boolean {
  return !/les|innsyn|read|gjest|guest/i.test(title ?? "");
}

/** Eieren er på plass: hjelpeagenten får tidsplanen den skulle hatt fra start */
async function startClaimedOrg(env: Env, orgId: string, userId: string): Promise<void> {
  const t = now();
  await env.DB.prepare(`UPDATE orgs SET claimed_at = COALESCE(claimed_at, ?) WHERE id = ?`).bind(t, orgId).run();
  // Før overtakelsen ble ingen dokumenter lest. Nå får eieren den gratis kvoten.
  await releaseHeldDocuments(env, orgId).catch((err) => console.error("Kunne ikke slippe dokumenter", orgId, err));
  const help = AGENT_TEMPLATES.find((a) => a.key === "hjelp");
  if (help?.schedule) {
    await env.DB.prepare(`UPDATE agents SET schedule = ?, next_run_at = ?, created_by = COALESCE(created_by, ?) WHERE org_id = ? AND template = 'hjelp' AND schedule IS NULL`)
      .bind(help.schedule, nextRunAt(help.schedule, t) ?? null, userId, orgId)
      .run();
  }
}

async function notifyOwners(env: Env, org: { id: string; name: string; brand: string | null }, who: string, why: string): Promise<void> {
  if (!emailConfigured(env)) return;
  const owners = await all<{ email: string }>(
    env.DB,
    `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner' AND u.email IS NOT NULL`,
    org.id,
  );
  if (!owners.length) return;
  const brand = BRANDS[(org.brand as BrandId) in BRANDS ? (org.brand as BrandId) : "plank"];
  const url = `${brandOrigin(env, org.brand)}/o/${org.id}/settings/members`;
  await sendEmail(env, {
    to: owners.map((o) => o.email),
    from: emailFrom(env, brand),
    subject: `${who} har fått tilgang til ${org.name}`,
    html: `<p>${escapeHtml(who)} logget inn og ble administrator i <b>${escapeHtml(org.name)}</b> (${escapeHtml(why)}).</p><p>Er det feil, kan du endre eller fjerne tilgangen under <a href="${url}">Medlemmer</a>.</p>`,
    text: `${who} logget inn og ble administrator i ${org.name} (${why}).\n\nEr det feil, kan du endre eller fjerne tilgangen under Medlemmer: ${url}`,
  }).catch((err) => console.error("Kunne ikke varsle eierne", org.id, err));
}

// ─── Innlogging med Næringsmappa-konto ───────────────────────────────────────

/**
 * Brukeren logget inn med en konto på lite.laft.io. Finn organisasjonen for området og gå inn i den.
 * Har brukeren rolle i Brønnøysund (Vipps-navnet), lages organisasjonen hvis den mangler.
 * Administratorer i Næringsmappa tar med seg brukerne på området, og arkivet kobles til.
 */
export async function adoptLegacyArea(
  env: Env,
  userId: string,
  account: LaftAccountRow,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<string | null> {
  if (!isLegacyServer(account.server_url)) return null;
  const orgNr = await laftAreaOrgNr(env, account);
  if (!orgNr) return null;
  const user = await first<Joiner & { vipps_name: string | null }>(env.DB, `SELECT id, email, name, vipps_name FROM users WHERE id = ?`, userId);
  if (!user) return null;

  const role = user.vipps_name ? (await brregRoles(orgNr).catch(() => [])).find((r) => nameMatches(user.vipps_name!, r.name)) : undefined;
  const via: JoinVia = role ? "brreg" : "laft";
  const detail = role ? `${role.title} i Brønnøysund` : `${account.role ?? "bruker"} i Næringsmappa`;
  let joined = await joinByOrgNr(env, user, orgNr, via, { laftRole: account.role, detail });

  if (!joined && role) {
    const company = await lookupBrreg(orgNr).catch(() => null);
    if (company) {
      const org = await createMigratedOrg(env, company, user.id, ctx);
      await env.DB.prepare(`UPDATE legacy_customers SET status = 'existing', org_id = ?, org_name = ?, updated_at = ? WHERE org_nr = ? AND org_id IS NULL`)
        .bind(org.id, company.name, now(), orgNr)
        .run();
      await logActivity(env, { orgId: org.id, actor: { type: "user", id: user.id, name: user.name ?? user.email }, action: "org.claimed", summary: `${user.name ?? user.email} overtok organisasjonen (${detail})` });
      joined = { orgId: org.id, role: "owner", joined: true };
    }
  }
  if (!joined) return null;

  if (/admin/i.test(account.role ?? "") && joined.role !== "member") {
    await bringAreaUsers(env, joined.orgId, account, user).catch((err) => console.warn("Fikk ikke hentet brukerne fra Næringsmappa", joined!.orgId, err));
    const linked = await first<{ laft_account_id: string | null }>(env.DB, `SELECT laft_account_id FROM orgs WHERE id = ?`, joined.orgId);
    if (!linked?.laft_account_id) {
      await connectOrg(env, joined.orgId, account, { type: "user", id: user.id, name: user.name ?? user.email });
    }
  }
  return joined.orgId;
}

/** Brukerne på Næringsmappa-området blir medlemmer. Ingen e-post: de merker det når de logger inn. */
async function bringAreaUsers(env: Env, orgId: string, account: LaftAccountRow, by: Joiner): Promise<number> {
  const users = (await laftAreaUsers(env, account)).filter((u) => u.email !== by.email && emailAllowed(env, u.email)).slice(0, MAX_AREA_USERS);
  if (!users.length) return 0;
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  for (const u of users) {
    stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`).bind(newId("usr"), u.email, u.name, t));
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO memberships (org_id, user_id, role, can_edit, invited_by, created_at, updated_at)
         SELECT ?, id, 'member', ?, ?, ?, ? FROM users WHERE email = ?`,
      ).bind(orgId, laftCanEdit(u.role) ? 1 : 0, by.id, t, t, u.email),
    );
  }
  let added = 0;
  for (let i = 0; i < stmts.length; i += 50) {
    const results = await env.DB.batch(stmts.slice(i, i + 50));
    added += results.filter((_, k) => (i + k) % 2 === 1).reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
  }
  if (added > 0) {
    await logActivity(env, {
      orgId,
      actor: { type: "user", id: by.id, name: by.name ?? by.email },
      action: "member.imported",
      summary: `${added} ${added === 1 ? "bruker" : "brukere"} fra Næringsmappa ble medlemmer`,
    });
  }
  return added;
}
