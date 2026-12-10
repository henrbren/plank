import type { Env, SessionUser } from "../env";
import { logActivity } from "../lib/activity";
import { brandOrigin, emailFrom } from "../lib/brand";
import { all, first } from "../lib/db";
import { emailConfigured, emailLayout, sendEmail } from "../lib/email";
import { ApiError, badRequest, notFound } from "../lib/http";
import { escapeHtml, newId, now, randomToken } from "../lib/util";
import { BRANDS, type BrandId } from "../../shared/brand";
import type { DomainJoinMode, DomainJoinRequest, JoinableOrg, MemberPlace, OrgDomain } from "../../shared/types";
import { resolveMemberAccess } from "./members";

const MAX_DOMAINS = 10;
const TXT_PREFIX = "plank-verifisering=";

/** Åpne e-posttjenester. Ingen organisasjon kan gi tilgang til alle som har en adresse der. */
const OPEN_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "outlook.no", "hotmail.com", "hotmail.no", "hotmail.se", "hotmail.co.uk", "live.com", "live.no", "live.se",
  "msn.com", "yahoo.com", "yahoo.no", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com",
  "gmx.net", "mail.com", "zoho.com", "yandex.com", "mail.ru", "tutanota.com", "fastmail.com", "hey.com", "online.no", "start.no", "frisurf.no",
  "broadpark.no", "getmail.no", "c2i.net", "lyse.net", "altibox.no", "tele2.no", "chello.no", "netcom.no", "bluewin.ch", "web.de",
]);

const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** «@Drammen.Kommune.no», «https://www.drammen.kommune.no/» og «drammen.kommune.no» blir det samme */
export function normalizeDomain(raw: string): string {
  let d = raw.trim().toLowerCase().replace(/^.*@/, "").replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
  try {
    d = new URL(`http://${d}`).hostname;
  } catch {
    throw badRequest("Ugyldig domene");
  }
  d = d.replace(/^www\./, "");
  if (!DOMAIN_RE.test(d)) throw badRequest("Skriv domenet slik det står etter @ i e-postadressene, f.eks. drammen.kommune.no");
  if (OPEN_MAIL.has(d)) throw badRequest(`${d} er en åpen e-posttjeneste der hvem som helst kan lage en adresse. Bruk organisasjonens eget domene.`);
  return d;
}

/** Domenet i en e-postadresse, eller null */
export function emailDomain(email: string): string | null {
  const at = email.trim().toLowerCase().split("@")[1];
  if (!at) return null;
  try {
    return new URL(`http://${at}`).hostname || null;
  } catch {
    return null;
  }
}

type DomainRow = {
  id: string;
  org_id: string;
  domain: string;
  verify_token: string;
  verified_at: number | null;
  verified_via: "dns" | "plattform" | null;
  join_mode: DomainJoinMode;
  can_edit: number;
  scope: "all" | "limited";
  created_at: number;
};

const joinedVia = (domain: string) => `domene:${domain}`;

export async function listDomains(env: Env, orgId: string): Promise<OrgDomain[]> {
  const rows = await all<DomainRow & { members: number; pending: number }>(
    env.DB,
    `SELECT d.*,
       (SELECT COUNT(*) FROM memberships m WHERE m.org_id = d.org_id AND m.joined_via = 'domene:' || d.domain) AS members,
       (SELECT COUNT(*) FROM domain_joins j WHERE j.org_id = d.org_id AND j.domain = d.domain AND j.status = 'pending') AS pending
     FROM org_domains d WHERE d.org_id = ? ORDER BY d.created_at`,
    orgId,
  );
  const places = await all<{ domain_id: string; entity_type: "property" | "building"; entity_id: string; name: string | null; property_name: string | null }>(
    env.DB,
    `SELECT s.domain_id, s.entity_type, s.entity_id, COALESCE(p.name, b.name) AS name, bp.name AS property_name
     FROM org_domain_scope s JOIN org_domains d ON d.id = s.domain_id
     LEFT JOIN properties p ON s.entity_type = 'property' AND p.id = s.entity_id AND p.org_id = d.org_id
     LEFT JOIN buildings b ON s.entity_type = 'building' AND b.id = s.entity_id AND b.org_id = d.org_id
     LEFT JOIN properties bp ON bp.id = b.property_id
     WHERE d.org_id = ?`,
    orgId,
  );
  return rows.map((r) => ({
    id: r.id,
    domain: r.domain,
    verified: r.verified_at != null,
    verified_at: r.verified_at,
    verified_via: r.verified_via,
    txt_value: `${TXT_PREFIX}${r.verify_token}`,
    join_mode: r.join_mode,
    can_edit: r.can_edit === 1,
    scope: r.scope,
    places: places
      .filter((p) => p.domain_id === r.id && p.name)
      .map((p): MemberPlace => ({ type: p.entity_type, id: p.entity_id, name: p.name!, property_name: p.property_name })),
    members: r.members,
    pending: r.pending,
    created_at: r.created_at,
  }));
}

async function domainRow(env: Env, orgId: string, id: string): Promise<DomainRow> {
  const row = await first<DomainRow>(env.DB, `SELECT * FROM org_domains WHERE id = ? AND org_id = ?`, id, orgId);
  if (!row) throw notFound("Domenet");
  return row;
}

const actorOf = (user: Pick<SessionUser, "id" | "email" | "name">) => ({ type: "user" as const, id: user.id, name: user.name ?? user.email });

export async function addDomain(env: Env, orgId: string, raw: string, user: SessionUser): Promise<OrgDomain> {
  const domain = normalizeDomain(raw);
  const count = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM org_domains WHERE org_id = ?`, orgId);
  if ((count?.n ?? 0) >= MAX_DOMAINS) throw badRequest(`En organisasjon kan ha opptil ${MAX_DOMAINS} domener`);
  const t = now();
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO org_domains (id, org_id, domain, verify_token, join_mode, can_edit, scope, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'request', 0, 'all', ?, ?, ?)`,
  )
    .bind(newId("dom"), orgId, domain, randomToken(18), user.id, t, t)
    .run();
  if (!res.meta.changes) throw new ApiError(409, `${domain} er allerede lagt til`);
  await logActivity(env, { orgId, actor: actorOf(user), action: "domain.added", summary: `La til domenet ${domain} (venter på bekreftelse i DNS)` });
  return (await listDomains(env, orgId)).find((d) => d.domain === domain)!;
}

/** TXT-postene på domenet, slått sammen per post (lange poster deles i flere strenger) */
async function txtRecords(domain: string): Promise<string[]> {
  let res: Response;
  try {
    res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=TXT`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    throw new ApiError(503, "Fikk ikke slått opp domenet i DNS akkurat nå. Prøv igjen om litt.");
  }
  if (!res.ok) throw new ApiError(503, "Fikk ikke slått opp domenet i DNS akkurat nå. Prøv igjen om litt.");
  const data = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
  if (data.Status !== 0) return [];
  return (data.Answer ?? [])
    .filter((a) => a.type === 16)
    .map((a) => {
      const parts = [...a.data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\(.)/g, "$1"));
      return (parts.length ? parts.join("") : a.data).trim();
    });
}

export async function verifyDomain(env: Env, orgId: string, id: string, user: SessionUser): Promise<{ verified: boolean; found: string[] }> {
  const row = await domainRow(env, orgId, id);
  if (row.verified_at) return { verified: true, found: [] };
  const records = await txtRecords(row.domain);
  const ok = records.some((r) => r === `${TXT_PREFIX}${row.verify_token}`);
  if (!ok) return { verified: false, found: records.filter((r) => r.startsWith(TXT_PREFIX)) };
  await env.DB.prepare(`UPDATE org_domains SET verified_at = ?, verified_via = 'dns', updated_at = ? WHERE id = ? AND verified_at IS NULL`).bind(now(), now(), id).run();
  await logActivity(env, { orgId, actor: actorOf(user), action: "domain.verified", summary: `Bekreftet domenet ${row.domain} med TXT-post i DNS` });
  return { verified: true, found: [] };
}

/** Plattformadmin bekrefter domenet (f.eks. når kommunens IT ikke kan legge inn TXT-posten) */
export async function verifyDomainByPlatform(env: Env, orgId: string, id: string, admin: SessionUser): Promise<string> {
  const row = await domainRow(env, orgId, id);
  if (!row.verified_at) {
    await env.DB.prepare(`UPDATE org_domains SET verified_at = ?, verified_via = 'plattform', updated_at = ? WHERE id = ?`).bind(now(), now(), id).run();
    await logActivity(env, { orgId, actor: { type: "system", name: "Plank" }, action: "domain.verified", summary: `Domenet ${row.domain} ble bekreftet av ${admin.name ?? admin.email} hos Plank` });
  }
  return row.domain;
}

export interface DomainSettings {
  join_mode?: DomainJoinMode;
  can_edit?: boolean;
  scope?: "all" | "limited";
  property_ids?: string[];
  building_ids?: string[];
}

const MODE_TEXT: Record<DomainJoinMode, string> = { off: "av", request: "etter godkjenning", auto: "rett inn" };

export async function updateDomain(env: Env, orgId: string, id: string, input: DomainSettings, user: SessionUser): Promise<void> {
  const row = await domainRow(env, orgId, id);
  const mode = input.join_mode ?? row.join_mode;
  if (mode !== "off" && !row.verified_at) throw badRequest("Bekreft domenet i DNS før det kan gi tilgang");
  const current = await all<{ entity_type: "property" | "building"; entity_id: string }>(env.DB, `SELECT entity_type, entity_id FROM org_domain_scope WHERE domain_id = ?`, id);
  // Samme kontroll som ved invitasjon: eiendommene og byggene må høre til organisasjonen
  const access = await resolveMemberAccess(env, orgId, {
    role: "member",
    can_edit: input.can_edit ?? row.can_edit === 1,
    scope: input.scope ?? row.scope,
    property_ids: input.property_ids ?? current.filter((r) => r.entity_type === "property").map((r) => r.entity_id),
    building_ids: input.building_ids ?? current.filter((r) => r.entity_type === "building").map((r) => r.entity_id),
    expires_on: null,
  });
  const ofType = (type: MemberPlace["type"]) => JSON.stringify(access.places.filter((p) => p.type === type).map((p) => p.id));
  await env.DB.batch([
    env.DB.prepare(`UPDATE org_domains SET join_mode = ?, can_edit = ?, scope = ?, updated_at = ? WHERE id = ?`).bind(mode, access.canEdit ? 1 : 0, access.scope, now(), id),
    env.DB.prepare(`DELETE FROM org_domain_scope WHERE domain_id = ?`).bind(id),
    env.DB.prepare(`INSERT INTO org_domain_scope (domain_id, entity_type, entity_id) SELECT ?, 'property', value FROM json_each(?)`).bind(id, ofType("property")),
    env.DB.prepare(`INSERT INTO org_domain_scope (domain_id, entity_type, entity_id) SELECT ?, 'building', value FROM json_each(?)`).bind(id, ofType("building")),
  ]);
  const where = access.scope === "all" ? "hele porteføljen" : `${access.places.length} utvalgte`;
  await logActivity(env, {
    orgId,
    actor: actorOf(user),
    action: "domain.updated",
    summary: `Tilgang for @${row.domain}: ${MODE_TEXT[mode]}, ${access.canEdit ? "redigere" : "lese"}, ${where}`,
  });
}

export async function deleteDomain(env: Env, orgId: string, id: string, user: SessionUser): Promise<void> {
  const row = await domainRow(env, orgId, id);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM org_domains WHERE id = ?`).bind(id),
    env.DB.prepare(`DELETE FROM domain_joins WHERE org_id = ? AND domain = ? AND status = 'pending'`).bind(orgId, row.domain),
  ]);
  await logActivity(env, { orgId, actor: actorOf(user), action: "domain.removed", summary: `Fjernet domenet ${row.domain}. De som allerede er med, beholder tilgangen.` });
}

// ─── Brukerens side ──────────────────────────────────────────────────────────

type MatchRow = { id: string; org_id: string; org_name: string; domain: string; join_mode: "request" | "auto"; can_edit: number; scope: "all" | "limited"; status: string | null };

async function matches(env: Env, userId: string, domain: string, orgId?: string): Promise<MatchRow[]> {
  return all<MatchRow>(
    env.DB,
    `SELECT d.id, d.org_id, o.name AS org_name, d.domain, d.join_mode, d.can_edit, d.scope, j.status
     FROM org_domains d JOIN orgs o ON o.id = d.org_id
     LEFT JOIN domain_joins j ON j.org_id = d.org_id AND j.user_id = ?1
     WHERE d.domain = ?2 AND d.verified_at IS NOT NULL AND d.join_mode != 'off' AND o.suspended_at IS NULL
       AND (?3 IS NULL OR d.org_id = ?3)
       AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = d.org_id AND m.user_id = ?1)
     ORDER BY o.name`,
    userId,
    domain,
    orgId ?? null,
  );
}

/** Organisasjoner brukeren kan bli med i. Krever e-post bekreftet med innloggingslenke. */
export async function joinableFor(env: Env, user: Pick<SessionUser, "id" | "email">): Promise<{ joinable: JoinableOrg[]; needsVerifiedEmail: boolean }> {
  const domain = emailDomain(user.email);
  if (!domain) return { joinable: [], needsVerifiedEmail: false };
  const rows = (await matches(env, user.id, domain)).filter((r) => r.status !== "rejected" && r.status !== "removed");
  if (!rows.length) return { joinable: [], needsVerifiedEmail: false };
  const verified = await first<{ email_verified_at: number | null }>(env.DB, `SELECT email_verified_at FROM users WHERE id = ?`, user.id);
  if (!verified?.email_verified_at) return { joinable: [], needsVerifiedEmail: true };
  return {
    joinable: rows.map((r) => ({
      org_id: r.org_id,
      org_name: r.org_name,
      domain: r.domain,
      mode: r.join_mode,
      pending: r.status === "pending",
      can_edit: r.can_edit === 1,
      limited: r.scope === "limited",
    })),
    needsVerifiedEmail: false,
  };
}

/** SQL-ledd: medlemskapet ble opprettet via domenet i akkurat denne operasjonen (?1 org, ?2 bruker, ?4 tid, ?5 joined_via) */
const FRESH = `EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = ?1 AND m.user_id = ?2 AND m.created_at = ?4 AND m.joined_via = ?5)`;

/**
 * Legger inn medlemskapet med standardtilgangen for domenet.
 * Er personen allerede medlem (f.eks. invitert i mellomtiden), røres ikke tilgangen.
 */
function membershipStatements(env: Env, orgId: string, userId: string, d: { id: string | null; domain: string; can_edit: number; scope: "all" | "limited" }, t: number) {
  return [
    env.DB.prepare(
      `INSERT OR IGNORE INTO memberships (org_id, user_id, role, can_edit, scope, joined_via, created_at, updated_at) VALUES (?, ?, 'member', ?, ?, ?, ?, ?)`,
    ).bind(orgId, userId, d.can_edit, d.scope, joinedVia(d.domain), t, t),
    env.DB.prepare(
      `INSERT OR IGNORE INTO membership_scope (org_id, user_id, entity_type, entity_id)
       SELECT ?1, ?2, s.entity_type, s.entity_id FROM org_domain_scope s
       WHERE s.domain_id = ?3 AND ${FRESH}
         AND ((s.entity_type = 'property' AND EXISTS (SELECT 1 FROM properties p WHERE p.id = s.entity_id AND p.org_id = ?1))
           OR (s.entity_type = 'building' AND EXISTS (SELECT 1 FROM buildings b WHERE b.id = s.entity_id AND b.org_id = ?1)))`,
    ).bind(orgId, userId, d.id, t, joinedVia(d.domain)),
  ];
}

export async function joinByDomain(
  env: Env,
  user: Pick<SessionUser, "id" | "email" | "name">,
  orgId: string,
): Promise<{ status: "joined" | "pending"; orgId: string }> {
  const verified = await first<{ email_verified_at: number | null }>(env.DB, `SELECT email_verified_at FROM users WHERE id = ?`, user.id);
  if (!verified?.email_verified_at) throw new ApiError(403, "Bekreft e-postadressen din med en innloggingslenke først");
  const member = await first(env.DB, `SELECT 1 FROM memberships WHERE org_id = ? AND user_id = ?`, orgId, user.id);
  if (member) return { status: "joined", orgId };
  const domain = emailDomain(user.email);
  const d = domain ? (await matches(env, user.id, domain, orgId))[0] : undefined;
  if (!d) throw notFound("Tilgangen via e-postdomenet");
  if (d.status === "rejected") throw new ApiError(403, "Forespørselen din ble avslått. Be en administrator om en invitasjon.");
  if (d.status === "removed") throw new ApiError(403, "En administrator har stoppet tilgangen din via e-postdomenet. Be om en invitasjon.");
  if (d.status === "pending") return { status: "pending", orgId };
  if (d.join_mode === "request") await requestJoin(env, user, orgId, d.domain);
  else await joinNow(env, user, orgId, d);
  return { status: d.join_mode === "request" ? "pending" : "joined", orgId };
}

type Joining = Pick<SessionUser, "id" | "email" | "name">;

async function requestJoin(env: Env, user: Joining, orgId: string, domain: string): Promise<void> {
  const t = now();
  const who = user.name ?? user.email;
  await env.DB.prepare(
    `INSERT INTO domain_joins (org_id, user_id, domain, status, created_at) VALUES (?, ?, ?, 'pending', ?)
     ON CONFLICT (org_id, user_id) DO UPDATE SET status = 'pending', domain = excluded.domain, created_at = excluded.created_at, decided_at = NULL, decided_by = NULL`,
  )
    .bind(orgId, user.id, domain, t)
    .run();
  await logActivity(env, { orgId, actor: actorOf(user), action: "member.requested", summary: `${who} ba om tilgang (e-post på ${domain})` });
  await notifyAdmins(env, orgId, {
    subject: (org) => `${who} ber om tilgang til ${org}`,
    title: "Ny forespørsel om tilgang",
    lead: (org) => `${who} (${user.email}) ber om tilgang til ${org}. Adressen er bekreftet, og domenet er godkjent av dere.`,
    body: "Godkjenner du, får personen standardtilgangen dere har valgt for domenet. Du kan endre den etterpå.",
    cta: "Se forespørselen",
  });
}

async function joinNow(env: Env, user: Joining, orgId: string, d: { id: string | null; domain: string; can_edit: number; scope: "all" | "limited" }): Promise<void> {
  const t = now();
  await env.DB.batch([
    ...membershipStatements(env, orgId, user.id, d, t),
    env.DB.prepare(
      `INSERT INTO domain_joins (org_id, user_id, domain, status, created_at, decided_at) VALUES (?, ?, ?, 'joined', ?, ?)
       ON CONFLICT (org_id, user_id) DO UPDATE SET status = 'joined', domain = excluded.domain, decided_at = excluded.decided_at, decided_by = NULL`,
    ).bind(orgId, user.id, d.domain, t, t),
  ]);
  await logActivity(env, {
    orgId,
    actor: actorOf(user),
    action: "member.joined",
    summary: `${user.name ?? user.email} ble med via e-postdomenet ${d.domain} (${d.can_edit === 1 ? "redigere" : "lese"}, ${d.scope === "all" ? "hele porteføljen" : "utvalgte"})`,
  });
}

// ─── Kommuner i Næringsmappa ─────────────────────────────────────────────────

export type MunicipalPlan =
  | { kind: "new" }
  | { kind: "member"; orgId: string }
  | { kind: "pending"; orgId: string }
  | { kind: "blocked"; orgId: string; reason: string }
  | { kind: "request"; orgId: string; canEdit: boolean; limited: boolean; configured: true }
  | { kind: "join"; orgId: string; canEdit: boolean; limited: boolean; configured: boolean };

/**
 * Hva skjer når noen med e-post på kommunens domene (fra Brønnøysund) henter en kommune som allerede finnes.
 * Har administratorene bekreftet domenet, gjelder valgene deres. Ellers blir det lesetilgang til hele porteføljen.
 * Aldri administrator – det krever rolle i Brønnøysund eller invitasjon.
 */
export async function municipalPlan(env: Env, user: Pick<SessionUser, "id" | "email">, orgNr: string): Promise<MunicipalPlan> {
  const org = await first<{ id: string; name: string }>(env.DB, `SELECT id, name FROM orgs WHERE org_nr = ? ORDER BY created_at LIMIT 1`, orgNr);
  if (!org) return { kind: "new" };
  const orgId = org.id;
  if (await first(env.DB, `SELECT 1 FROM memberships WHERE org_id = ? AND user_id = ?`, orgId, user.id)) return { kind: "member", orgId };
  const join = await first<{ status: string }>(env.DB, `SELECT status FROM domain_joins WHERE org_id = ? AND user_id = ?`, orgId, user.id);
  if (join?.status === "pending") return { kind: "pending", orgId };
  if (join?.status === "rejected") return { kind: "blocked", orgId, reason: `Forespørselen din ble avslått. Be en administrator i ${org.name} om en invitasjon.` };
  if (join?.status === "removed") return { kind: "blocked", orgId, reason: `En administrator i ${org.name} har fjernet tilgangen din. Be om en invitasjon.` };
  const domain = emailDomain(user.email);
  const d = domain
    ? await first<{ join_mode: DomainJoinMode; can_edit: number; scope: "all" | "limited" }>(
        env.DB,
        `SELECT join_mode, can_edit, scope FROM org_domains WHERE org_id = ? AND domain = ? AND verified_at IS NOT NULL`,
        orgId,
        domain,
      )
    : null;
  if (!d) return { kind: "join", orgId, canEdit: false, limited: false, configured: false };
  if (d.join_mode === "off") return { kind: "blocked", orgId, reason: `Administratorene i ${org.name} har slått av tilgang via e-postdomenet. Be dem om en invitasjon.` };
  const access = { orgId, canEdit: d.can_edit === 1, limited: d.scope === "limited", configured: true as const };
  return d.join_mode === "request" ? { kind: "request", ...access } : { kind: "join", ...access };
}

/** Gjennomfører planen. Returnerer «joined» eller «pending». */
export async function joinMunicipality(env: Env, user: Joining, plan: MunicipalPlan): Promise<"joined" | "pending"> {
  if (plan.kind === "new") throw badRequest("Kommunen finnes ikke ennå");
  if (plan.kind === "blocked") throw new ApiError(403, plan.reason);
  if (plan.kind === "member") return "joined";
  if (plan.kind === "pending") return "pending";
  const verified = await first<{ email_verified_at: number | null }>(env.DB, `SELECT email_verified_at FROM users WHERE id = ?`, user.id);
  if (!verified?.email_verified_at) throw new ApiError(403, "Bekreft e-postadressen din med en innloggingslenke først");
  const domain = emailDomain(user.email);
  if (!domain) throw badRequest("Ugyldig e-postadresse");
  if (plan.kind === "request") {
    await requestJoin(env, user, plan.orgId, domain);
    return "pending";
  }
  const d = plan.configured ? await first<{ id: string }>(env.DB, `SELECT id FROM org_domains WHERE org_id = ? AND domain = ?`, plan.orgId, domain) : null;
  await joinNow(env, user, plan.orgId, { id: d?.id ?? null, domain, can_edit: plan.canEdit ? 1 : 0, scope: plan.limited ? "limited" : "all" });
  if (!plan.configured) {
    const who = user.name ?? user.email;
    await notifyAdmins(env, plan.orgId, {
      subject: (org) => `${who} ble med i ${org}`,
      title: "Ny kollega med lesetilgang",
      lead: (org) => `${who} (${user.email}) har e-post på kommunens domene og ble med i ${org} med lesetilgang til hele porteføljen.`,
      body: "Du kan gi mer tilgang, fjerne personen, eller velge selv hva som skal skje med nye fra domenet under Brukere og tilganger → Domene.",
      cta: "Se brukerne",
    });
  }
  return "joined";
}

async function orgBrand(env: Env, orgId: string) {
  const org = await first<{ name: string; brand: string | null }>(env.DB, `SELECT name, brand FROM orgs WHERE id = ?`, orgId);
  const brand = BRANDS[(org?.brand as BrandId) in BRANDS ? (org!.brand as BrandId) : "plank"];
  return { name: org?.name ?? brand.name, brand, origin: brandOrigin(env, org?.brand) };
}

type AdminNotice = { subject: (org: string) => string; title: string; lead: (org: string) => string; body: string; cta: string };

async function notifyAdmins(env: Env, orgId: string, notice: AdminNotice) {
  if (!emailConfigured(env)) return;
  try {
    const admins = await all<{ email: string }>(
      env.DB,
      `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role IN ('owner', 'admin') LIMIT 20`,
      orgId,
    );
    if (!admins.length) return;
    const org = await orgBrand(env, orgId);
    const url = `${org.origin}/o/${orgId}/tilganger`;
    const lead = notice.lead(org.name);
    await sendEmail(env, {
      to: admins.map((a) => a.email),
      from: emailFrom(env, org.brand),
      subject: notice.subject(org.name),
      html: emailLayout({
        brand: org.brand.name,
        title: notice.title,
        bodyHtml: `<p>${escapeHtml(lead)}</p><p>${escapeHtml(notice.body)}</p>`,
        cta: { label: notice.cta, url },
        footer: "Du får denne e-posten fordi du er administrator.",
      }),
      text: `${lead}\n\n${notice.body}\n\n${notice.cta}: ${url}`,
    });
  } catch (err) {
    console.error("Kunne ikke varsle administratorene", orgId, err);
  }
}

// ─── Administratorens side ───────────────────────────────────────────────────

export async function listJoinRequests(env: Env, orgId: string): Promise<DomainJoinRequest[]> {
  return all<DomainJoinRequest>(
    env.DB,
    `SELECT j.user_id, u.email, u.name, j.domain, j.created_at FROM domain_joins j JOIN users u ON u.id = j.user_id
     WHERE j.org_id = ? AND j.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = j.org_id AND m.user_id = j.user_id)
     ORDER BY j.created_at`,
    orgId,
  );
}

export async function decideJoinRequest(env: Env, orgId: string, userId: string, approve: boolean, actor: SessionUser): Promise<void> {
  const req = await first<{ domain: string; email: string; name: string | null }>(
    env.DB,
    `SELECT j.domain, u.email, u.name FROM domain_joins j JOIN users u ON u.id = j.user_id WHERE j.org_id = ? AND j.user_id = ? AND j.status = 'pending'`,
    orgId,
    userId,
  );
  if (!req) throw notFound("Forespørselen");
  const t = now();
  const who = req.name ?? req.email;
  const decided = env.DB.prepare(`UPDATE domain_joins SET status = ?, decided_at = ?, decided_by = ? WHERE org_id = ? AND user_id = ?`);
  if (!approve) {
    await decided.bind("rejected", t, actor.id, orgId, userId).run();
    await logActivity(env, { orgId, actor: actorOf(actor), action: "member.request_rejected", summary: `Avslo forespørselen fra ${who}` });
    return;
  }
  // Uten domeneinnstillinger (domenet er fjernet) blir det lesetilgang til hele porteføljen
  const d = (await first<{ id: string; can_edit: number; scope: "all" | "limited" }>(
    env.DB,
    `SELECT id, can_edit, scope FROM org_domains WHERE org_id = ? AND domain = ?`,
    orgId,
    req.domain,
  )) ?? { id: null, can_edit: 0, scope: "all" as const };
  await env.DB.batch([
    ...membershipStatements(env, orgId, userId, { ...d, domain: req.domain }, t),
    env.DB.prepare(`UPDATE memberships SET invited_by = ?3 WHERE org_id = ?1 AND user_id = ?2 AND created_at = ?4 AND joined_via = ?5`).bind(
      orgId,
      userId,
      actor.id,
      t,
      joinedVia(req.domain),
    ),
    decided.bind("joined", t, actor.id, orgId, userId),
  ]);
  await logActivity(env, {
    orgId,
    actor: actorOf(actor),
    action: "member.request_approved",
    summary: `Ga ${who} tilgang (${d.can_edit === 1 ? "redigere" : "lese"}, ${d.scope === "all" ? "hele porteføljen" : "utvalgte"})`,
  });
  if (emailConfigured(env)) {
    const org = await orgBrand(env, orgId);
    const url = `${org.origin}/o/${orgId}`;
    await sendEmail(env, {
      to: req.email,
      from: emailFrom(env, org.brand),
      subject: `Du har fått tilgang til ${org.name}`,
      html: emailLayout({
        brand: org.brand.name,
        title: `Velkommen til ${org.name}`,
        bodyHtml: `<p>${escapeHtml(actor.name ?? actor.email)} har godkjent forespørselen din.</p>`,
        cta: { label: `Åpne ${org.brand.name}`, url },
      }),
      text: `${actor.name ?? actor.email} har godkjent forespørselen din.\n\n${url}`,
    }).catch((err) => console.error("Kunne ikke sende godkjenningen", orgId, err));
  }
}

/** Fjernet av en administrator: kan ikke komme tilbake via domenet, bare med invitasjon */
export async function blockDomainRejoin(env: Env, orgId: string, userId: string, email: string): Promise<void> {
  const domain = emailDomain(email);
  if (!domain) return;
  await env.DB.prepare(
    `INSERT INTO domain_joins (org_id, user_id, domain, status, created_at, decided_at) VALUES (?, ?, ?, 'removed', ?, ?)
     ON CONFLICT (org_id, user_id) DO UPDATE SET status = 'removed', decided_at = excluded.decided_at`,
  )
    .bind(orgId, userId, domain, now(), now())
    .run();
}

/** En invitasjon opphever en tidligere stopp */
export async function clearDomainBlock(env: Env, orgId: string, userId: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM domain_joins WHERE org_id = ? AND user_id = ?`).bind(orgId, userId).run();
}
