import type { Env, SessionUser } from "../env";
import { logActivity } from "../lib/activity";
import { emailFrom } from "../lib/brand";
import { lookupBrreg, normalizeOrgNr } from "../lib/brreg";
import { all, first } from "../lib/db";
import { emailConfigured, emailLayout, sendEmail } from "../lib/email";
import { ApiError, badRequest, forbidden, notFound } from "../lib/http";
import { escapeHtml, newId, now } from "../lib/util";
import { createLoginLink, INVITE_TTL_MS } from "../routes/auth";
import type { Brand } from "../../shared/brand";
import type {
  AreaSuppliers,
  SupplierArea,
  SupplierDetail,
  SupplierDocument,
  SupplierHome,
  SupplierLinkStatus,
  SupplierMember,
  SupplierPlace,
  SupplierRole,
  SupplierSummary,
} from "../../shared/types";

/** Hvor e-postene sendes fra og lenkene peker */
export interface MailContext {
  brand: Brand;
  origin: string;
}

type Who = Pick<SessionUser, "id" | "email" | "name">;
const nameOf = (u: Who) => u.name ?? u.email;
const normEmail = (email: string) => email.trim().toLowerCase();

// ─── Tilgang ─────────────────────────────────────────────────────────────────

/** Brukerens rolle i leverandørfirmaet. Kaster 404 hvis brukeren ikke jobber der. */
export async function supplierRole(env: Env, supplierId: string, userId: string): Promise<{ supplier: SupplierSummary }> {
  const row = await first<SupplierSummary>(
    env.DB,
    `SELECT s.id, s.name, s.org_nr, m.role FROM suppliers s JOIN supplier_members m ON m.supplier_id = s.id WHERE s.id = ? AND m.user_id = ?`,
    supplierId,
    userId,
  );
  if (!row) throw notFound("Leverandøren");
  return { supplier: row };
}

export async function assertSupplierAdmin(env: Env, supplierId: string, userId: string): Promise<SupplierSummary> {
  const { supplier } = await supplierRole(env, supplierId, userId);
  if (supplier.role !== "admin") throw forbidden("Bare administratorer i firmaet kan gjøre dette");
  return supplier;
}

/** Området leverandøren kan legge inn i nå. Stengte områder og avsluttede koblinger gir 404. */
export async function activeArea(env: Env, supplierId: string, orgId: string): Promise<{ id: string; name: string }> {
  const org = await first<{ id: string; name: string }>(
    env.DB,
    `SELECT o.id, o.name FROM supplier_links l JOIN orgs o ON o.id = l.org_id
     WHERE l.supplier_id = ? AND l.org_id = ? AND l.status = 'active' AND o.suspended_at IS NULL`,
    supplierId,
    orgId,
  );
  if (!org) throw notFound("Området");
  return org;
}

// ─── E-post ──────────────────────────────────────────────────────────────────

/** Sender, eller skriver lenken i loggen lokalt. Feil stopper ikke handlingen. */
async function mail(env: Env, ctx: MailContext, to: string[], subject: string, title: string, body: string, cta?: { label: string; url: string }) {
  if (!to.length) return;
  if (!emailConfigured(env)) {
    if (env.DEV_MODE === "true") console.log(`[plank] E-post til ${to.join(", ")}: ${subject}${cta ? ` – ${cta.url}` : ""}`);
    return;
  }
  await sendEmail(env, {
    to,
    from: emailFrom(env, ctx.brand),
    subject,
    html: emailLayout({ brand: ctx.brand.name, title, bodyHtml: body, cta }),
    text: `${title}\n\n${body.replace(/<[^>]+>/g, "")}${cta ? `\n\n${cta.label}: ${cta.url}` : ""}`,
  }).catch((err) => console.error("Kunne ikke sende e-post", subject, err));
}

async function areaAdmins(env: Env, orgId: string): Promise<string[]> {
  const rows = await all<{ email: string }>(
    env.DB,
    `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role IN ('owner', 'admin') AND u.blocked_at IS NULL`,
    orgId,
  );
  return rows.map((r) => r.email);
}

async function supplierEmails(env: Env, supplierId: string): Promise<string[]> {
  const rows = await all<{ email: string }>(
    env.DB,
    `SELECT u.email FROM supplier_members m JOIN users u ON u.id = m.user_id WHERE m.supplier_id = ? AND u.blocked_at IS NULL`,
    supplierId,
  );
  return rows.map((r) => r.email);
}

async function userByEmail(env: Env, email: string, name: string | null = null): Promise<{ id: string; email: string; name: string | null }> {
  const existing = await first<{ id: string; email: string; name: string | null }>(env.DB, `SELECT id, email, name FROM users WHERE email = ?`, email);
  if (existing) return existing;
  const id = newId("usr");
  await env.DB.prepare(`INSERT OR IGNORE INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`).bind(id, email, name, now()).run();
  return (await first<{ id: string; email: string; name: string | null }>(env.DB, `SELECT id, email, name FROM users WHERE email = ?`, email))!;
}

// ─── Leverandørsiden ─────────────────────────────────────────────────────────

export async function mySuppliers(env: Env, userId: string): Promise<SupplierSummary[]> {
  return all<SupplierSummary>(
    env.DB,
    `SELECT s.id, s.name, s.org_nr, m.role FROM supplier_members m JOIN suppliers s ON s.id = m.supplier_id WHERE m.user_id = ? ORDER BY s.name`,
    userId,
  );
}

export async function supplierHome(env: Env, user: Who): Promise<SupplierHome> {
  const [suppliers, invites] = await Promise.all([
    mySuppliers(env, user.id),
    all<SupplierHome["invites"][number]>(
      env.DB,
      `SELECT i.id, i.org_id, o.name AS org_name, i.company, COALESCE(u.name, u.email) AS invited_by_name, i.created_at
       FROM supplier_invites i JOIN orgs o ON o.id = i.org_id LEFT JOIN users u ON u.id = i.invited_by
       WHERE lower(i.email) = ? AND i.accepted_at IS NULL AND o.suspended_at IS NULL ORDER BY i.created_at DESC`,
      normEmail(user.email),
    ),
  ]);
  return { suppliers, invites };
}

/** Registrerer firmaet. Den som registrerer, blir administrator. */
export async function createSupplier(env: Env, user: Who, orgNrInput: string): Promise<SupplierSummary> {
  const orgNr = normalizeOrgNr(orgNrInput);
  const taken = await first<{ name: string }>(env.DB, `SELECT name FROM suppliers WHERE org_nr = ?`, orgNr);
  if (taken) throw new ApiError(409, `${taken.name} er allerede registrert. Be en kollega som bruker Plank om å legge deg til i firmaet.`);
  const company = await lookupBrreg(orgNr);
  const id = newId("sup");
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO suppliers (id, name, org_nr, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(id, company.name.slice(0, 200), orgNr, user.id, t, t),
    env.DB.prepare(`INSERT INTO supplier_members (supplier_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)`).bind(id, user.id, t),
  ]);
  return { id, name: company.name, org_nr: orgNr, role: "admin" };
}

export async function supplierDetail(env: Env, supplierId: string, userId: string): Promise<SupplierDetail> {
  const { supplier } = await supplierRole(env, supplierId, userId);
  const [members, areas] = await Promise.all([
    all<SupplierMember>(
      env.DB,
      `SELECT u.id AS user_id, u.email, u.name, m.role, m.created_at FROM supplier_members m JOIN users u ON u.id = m.user_id
       WHERE m.supplier_id = ? ORDER BY m.role, u.email`,
      supplierId,
    ),
    all<SupplierArea>(
      env.DB,
      `SELECT l.org_id, o.name AS org_name, l.status, l.created_at,
         (SELECT COUNT(*) FROM documents d WHERE d.org_id = l.org_id AND d.supplier_id = l.supplier_id) AS documents,
         (SELECT MAX(d.created_at) FROM documents d WHERE d.org_id = l.org_id AND d.supplier_id = l.supplier_id) AS last_upload_at
       FROM supplier_links l JOIN orgs o ON o.id = l.org_id
       WHERE l.supplier_id = ? AND l.status IN ('active', 'requested') AND o.suspended_at IS NULL
       ORDER BY CASE l.status WHEN 'active' THEN 0 ELSE 1 END, o.name`,
      supplierId,
    ),
  ]);
  return { supplier, members, areas };
}

/** Administrator legger til en kollega. Kollegaen får en innloggingslenke på e-post. */
export async function addSupplierMember(env: Env, ctx: MailContext, actor: Who, supplierId: string, emailInput: string, role: SupplierRole): Promise<void> {
  const supplier = await assertSupplierAdmin(env, supplierId, actor.id);
  const email = normEmail(emailInput);
  const user = await userByEmail(env, email);
  const res = await env.DB.prepare(`INSERT OR IGNORE INTO supplier_members (supplier_id, user_id, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(supplierId, user.id, role, actor.id, now())
    .run();
  if (!res.meta.changes) throw badRequest(`${email} er allerede med i ${supplier.name}`);
  const link = await createLoginLink(env, email, "/leverandor", INVITE_TTL_MS, "login", null, ctx.origin);
  await mail(
    env,
    ctx,
    [email],
    `Du er lagt til i ${supplier.name}`,
    `Du er lagt til i ${supplier.name}`,
    `<p>${escapeHtml(nameOf(actor))} har lagt deg til i <b>${escapeHtml(supplier.name)}</b> i ${escapeHtml(ctx.brand.name)}. Der legger dere inn FDV-dokumentasjon hos kundene deres.</p><p>Lenken virker i 7 dager og kan brukes én gang. Senere logger du inn med e-postadressen din.</p>`,
    { label: "Åpne leverandørsiden", url: link },
  );
}

export async function removeSupplierMember(env: Env, actor: Who, supplierId: string, userId: string): Promise<void> {
  if (userId !== actor.id) await assertSupplierAdmin(env, supplierId, actor.id);
  else await supplierRole(env, supplierId, actor.id);
  const admins = await first<{ n: number }>(
    env.DB,
    `SELECT COUNT(*) AS n FROM supplier_members WHERE supplier_id = ? AND role = 'admin' AND user_id != ?`,
    supplierId,
    userId,
  );
  const target = await first<{ role: SupplierRole }>(env.DB, `SELECT role FROM supplier_members WHERE supplier_id = ? AND user_id = ?`, supplierId, userId);
  if (!target) throw notFound("Personen");
  if (target.role === "admin" && !admins?.n) throw badRequest("Firmaet må ha minst én administrator. Gjør en annen til administrator først.");
  await env.DB.prepare(`DELETE FROM supplier_members WHERE supplier_id = ? AND user_id = ?`).bind(supplierId, userId).run();
}

export async function setSupplierMemberRole(env: Env, actor: Who, supplierId: string, userId: string, role: SupplierRole): Promise<void> {
  await assertSupplierAdmin(env, supplierId, actor.id);
  if (role === "member") {
    const others = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM supplier_members WHERE supplier_id = ? AND role = 'admin' AND user_id != ?`, supplierId, userId);
    if (!others?.n) throw badRequest("Firmaet må ha minst én administrator");
  }
  const res = await env.DB.prepare(`UPDATE supplier_members SET role = ? WHERE supplier_id = ? AND user_id = ?`).bind(role, supplierId, userId).run();
  if (!res.meta.changes) throw notFound("Personen");
}

/** Leverandøren ber om tilgang til et område med organisasjonsnummeret til kunden */
export async function requestArea(env: Env, ctx: MailContext, user: Who, supplierId: string, orgNrInput: string, message: string | null): Promise<{ status: SupplierLinkStatus; orgName: string }> {
  const { supplier } = await supplierRole(env, supplierId, user.id);
  const orgNr = normalizeOrgNr(orgNrInput);
  const org = await first<{ id: string; name: string }>(env.DB, `SELECT id, name FROM orgs WHERE org_nr = ? AND suspended_at IS NULL ORDER BY created_at LIMIT 1`, orgNr);
  if (!org) throw new ApiError(404, "Fant ingen kunde i Plank med det organisasjonsnummeret. Be kunden invitere dere.");
  const existing = await first<{ status: SupplierLinkStatus }>(env.DB, `SELECT status FROM supplier_links WHERE supplier_id = ? AND org_id = ?`, supplierId, org.id);
  if (existing?.status === "active" || existing?.status === "requested") return { status: existing.status, orgName: org.name };
  const t = now();
  await env.DB.prepare(
    `INSERT INTO supplier_links (supplier_id, org_id, status, message, requested_by, created_at, updated_at) VALUES (?1, ?2, 'requested', ?3, ?4, ?5, ?5)
     ON CONFLICT (supplier_id, org_id) DO UPDATE SET status = 'requested', message = ?3, requested_by = ?4, decided_by = NULL, decided_at = NULL, updated_at = ?5`,
  )
    .bind(supplierId, org.id, message, user.id, t)
    .run();
  await logActivity(env, {
    orgId: org.id,
    actor: { type: "user", id: user.id, name: `${nameOf(user)} (${supplier.name})` },
    action: "supplier.requested",
    summary: `${supplier.name} ber om å få legge inn dokumentasjon`,
  });
  const page = `${ctx.origin.replace(/\/$/, "")}/o/${org.id}/tilganger?fane=leverandorer`;
  await mail(
    env,
    ctx,
    await areaAdmins(env, org.id),
    `${supplier.name} ber om å legge inn dokumentasjon`,
    `${supplier.name} vil legge inn dokumentasjon`,
    `<p><b>${escapeHtml(supplier.name)}</b>${supplier.org_nr ? ` (org.nr ${escapeHtml(supplier.org_nr)})` : ""} ber om å få legge inn FDV-dokumentasjon i ${escapeHtml(org.name)}. Forespørselen kommer fra ${escapeHtml(user.email)}.</p>` +
      (message ? `<p>«${escapeHtml(message)}»</p>` : "") +
      `<p>Leverandøren ser bare byggene og dokumentene de selv legger inn.</p>`,
    { label: "Se forespørselen", url: page },
  );
  return { status: "requested", orgName: org.name };
}

/** Personen tar imot en invitasjon på vegne av et firma de jobber i */
export async function acceptInvite(env: Env, user: Who, inviteId: string, supplierId: string): Promise<{ orgId: string; orgName: string }> {
  const invite = await first<{ id: string; org_id: string; email: string; accepted_at: number | null; org_name: string }>(
    env.DB,
    `SELECT i.id, i.org_id, i.email, i.accepted_at, o.name AS org_name FROM supplier_invites i JOIN orgs o ON o.id = i.org_id WHERE i.id = ? AND o.suspended_at IS NULL`,
    inviteId,
  );
  if (!invite || normEmail(invite.email) !== normEmail(user.email)) throw notFound("Invitasjonen");
  if (invite.accepted_at) throw badRequest("Invitasjonen er allerede tatt imot");
  const { supplier } = await supplierRole(env, supplierId, user.id);
  const t = now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO supplier_links (supplier_id, org_id, status, requested_by, decided_at, created_at, updated_at) VALUES (?1, ?2, 'active', ?3, ?4, ?4, ?4)
       ON CONFLICT (supplier_id, org_id) DO UPDATE SET status = 'active', decided_at = ?4, updated_at = ?4`,
    ).bind(supplierId, invite.org_id, user.id, t),
    env.DB.prepare(`UPDATE supplier_invites SET accepted_at = ?, supplier_id = ? WHERE id = ?`).bind(t, supplierId, invite.id),
  ]);
  await logActivity(env, {
    orgId: invite.org_id,
    actor: { type: "user", id: user.id, name: `${nameOf(user)} (${supplier.name})` },
    action: "supplier.joined",
    summary: `${supplier.name} tok imot invitasjonen og kan legge inn dokumentasjon`,
  });
  return { orgId: invite.org_id, orgName: invite.org_name };
}

/** Eiendommer og bygg i området, med søk. Leverandøren trenger navn og adresse for å velge riktig sted. */
export async function areaPlaces(env: Env, orgId: string, q: string | null): Promise<SupplierPlace[]> {
  const term = q?.trim().toLowerCase();
  const like = term ? `%${term.replace(/[%_]/g, "")}%` : null;
  return all<SupplierPlace>(
    env.DB,
    `SELECT p.id AS property_id, p.name AS property_name, b.id AS building_id, b.name AS building_name,
       p.address, p.city
     FROM properties p LEFT JOIN buildings b ON b.property_id = p.id AND b.org_id = p.org_id
     WHERE p.org_id = ?1 ${like ? "AND (lower(p.name) LIKE ?2 OR lower(COALESCE(b.name, '')) LIKE ?2 OR lower(COALESCE(p.address, '')) LIKE ?2 OR COALESCE(b.building_number, '') LIKE ?2)" : ""}
     ORDER BY p.name, b.name LIMIT 80`,
    ...(like ? [orgId, like] : [orgId]),
  );
}

const SUPPLIER_DOC_SELECT = `
  SELECT d.id, d.title, d.filename, d.kind, d.status, d.size, d.property_id, d.building_id, d.created_at, d.updated_at,
    p.name AS property_name, b.name AS building_name, COALESCE(u.name, u.email) AS uploaded_by_name
  FROM documents d
  LEFT JOIN properties p ON p.id = d.property_id
  LEFT JOIN buildings b ON b.id = d.building_id
  LEFT JOIN users u ON u.id = d.uploaded_by`;

export async function supplierDocuments(env: Env, supplierId: string, orgId: string): Promise<SupplierDocument[]> {
  return all<SupplierDocument>(env.DB, `${SUPPLIER_DOC_SELECT} WHERE d.org_id = ? AND d.supplier_id = ? ORDER BY d.created_at DESC LIMIT 1000`, orgId, supplierId);
}

/** Ett av leverandørens egne dokumenter. Andres dokumenter finnes ikke, sett herfra. */
export async function supplierDocument(env: Env, supplierId: string, orgId: string, id: string): Promise<SupplierDocument & { r2_key: string; mime: string }> {
  const d = await first<SupplierDocument & { r2_key: string; mime: string }>(
    env.DB,
    `${SUPPLIER_DOC_SELECT.replace("SELECT d.id,", "SELECT d.r2_key, d.mime, d.id,")} WHERE d.id = ? AND d.org_id = ? AND d.supplier_id = ?`,
    id,
    orgId,
    supplierId,
  );
  if (!d) throw notFound("Dokumentet");
  return d;
}

// ─── Området ─────────────────────────────────────────────────────────────────

export async function areaSuppliers(env: Env, orgId: string): Promise<AreaSuppliers> {
  const [suppliers, invites] = await Promise.all([
    all<AreaSuppliers["suppliers"][number]>(
      env.DB,
      `SELECT l.supplier_id, s.name, s.org_nr, l.status, l.message, u.email AS requested_by_email, l.created_at, l.updated_at,
         (SELECT COUNT(*) FROM documents d WHERE d.org_id = l.org_id AND d.supplier_id = l.supplier_id) AS documents,
         (SELECT MAX(d.created_at) FROM documents d WHERE d.org_id = l.org_id AND d.supplier_id = l.supplier_id) AS last_upload_at
       FROM supplier_links l JOIN suppliers s ON s.id = l.supplier_id LEFT JOIN users u ON u.id = l.requested_by
       WHERE l.org_id = ? AND l.status IN ('requested', 'active')
       ORDER BY CASE l.status WHEN 'requested' THEN 0 ELSE 1 END, s.name`,
      orgId,
    ),
    all<AreaSuppliers["invites"][number]>(
      env.DB,
      `SELECT i.id, i.email, i.company, COALESCE(u.name, u.email) AS invited_by_name, i.created_at
       FROM supplier_invites i LEFT JOIN users u ON u.id = i.invited_by WHERE i.org_id = ? AND i.accepted_at IS NULL ORDER BY i.created_at DESC`,
      orgId,
    ),
  ]);
  return { suppliers, invites };
}

/** Området inviterer en kontaktperson hos leverandøren. Personen velger firmaet sitt når invitasjonen tas imot. */
export async function inviteSupplier(env: Env, ctx: MailContext, actor: Who, orgId: string, emailInput: string, company: string | null): Promise<void> {
  const email = normEmail(emailInput);
  const org = await first<{ name: string }>(env.DB, `SELECT name FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Området");
  const open = await first<{ id: string }>(env.DB, `SELECT id FROM supplier_invites WHERE org_id = ? AND lower(email) = ? AND accepted_at IS NULL`, orgId, email);
  const id = open?.id ?? newId("sin");
  if (!open) {
    await env.DB.prepare(`INSERT INTO supplier_invites (id, org_id, email, company, invited_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(id, orgId, email, company, actor.id, now())
      .run();
  }
  await userByEmail(env, email);
  const link = await createLoginLink(env, email, `/leverandor?invitasjon=${id}`, INVITE_TTL_MS, "login", null, ctx.origin);
  await mail(
    env,
    ctx,
    [email],
    `${org.name} inviterer ${company ?? "dere"} til å legge inn dokumentasjon`,
    `Legg inn dokumentasjonen hos ${org.name}`,
    `<p>${escapeHtml(nameOf(actor))} i <b>${escapeHtml(org.name)}</b> ber ${company ? `<b>${escapeHtml(company)}</b>` : "dere"} om å legge inn FDV-dokumentasjon i ${escapeHtml(ctx.brand.name)}.</p>` +
      `<p>Dere ser bare byggene og dokumentene dere selv legger inn, og kan ha mange kunder på samme innlogging.</p>` +
      `<p>Lenken virker i 7 dager og kan brukes én gang. Senere logger du inn med e-postadressen din.</p>`,
    { label: "Ta imot invitasjonen", url: link },
  );
  await logActivity(env, {
    orgId,
    actor: { type: "user", id: actor.id, name: nameOf(actor) },
    action: "supplier.invited",
    summary: `Inviterte ${company ? `${company} (${email})` : email} til å legge inn dokumentasjon`,
  });
}

export async function cancelSupplierInvite(env: Env, orgId: string, inviteId: string): Promise<void> {
  const res = await env.DB.prepare(`DELETE FROM supplier_invites WHERE id = ? AND org_id = ? AND accepted_at IS NULL`).bind(inviteId, orgId).run();
  if (!res.meta.changes) throw notFound("Invitasjonen");
}

/** Godkjenn eller avslå en forespørsel, eller avslutt en leverandør som har tilgang */
export async function decideSupplier(
  env: Env,
  ctx: MailContext,
  actor: Who,
  orgId: string,
  supplierId: string,
  decision: "active" | "rejected" | "revoked",
): Promise<void> {
  const link = await first<{ status: SupplierLinkStatus; name: string; org_name: string }>(
    env.DB,
    `SELECT l.status, s.name, o.name AS org_name FROM supplier_links l JOIN suppliers s ON s.id = l.supplier_id JOIN orgs o ON o.id = l.org_id
     WHERE l.supplier_id = ? AND l.org_id = ?`,
    supplierId,
    orgId,
  );
  if (!link) throw notFound("Leverandøren");
  if (decision !== "revoked" && link.status !== "requested") throw badRequest("Forespørselen er allerede behandlet");
  if (decision === "revoked" && link.status !== "active") throw badRequest("Leverandøren har ikke tilgang");
  const t = now();
  await env.DB.prepare(`UPDATE supplier_links SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE supplier_id = ? AND org_id = ?`)
    .bind(decision, actor.id, t, t, supplierId, orgId)
    .run();
  const what = decision === "active" ? "ga tilgang til" : decision === "rejected" ? "avslo forespørselen fra" : "avsluttet tilgangen til";
  await logActivity(env, { orgId, actor: { type: "user", id: actor.id, name: nameOf(actor) }, action: `supplier.${decision}`, summary: `${nameOf(actor)} ${what} ${link.name}` });
  if (decision === "active") {
    await mail(
      env,
      ctx,
      await supplierEmails(env, supplierId),
      `Dere kan legge inn dokumentasjon hos ${link.org_name}`,
      `Tilgangen er godkjent`,
      `<p>${escapeHtml(link.org_name)} har godkjent at <b>${escapeHtml(link.name)}</b> legger inn FDV-dokumentasjon.</p>`,
      { label: "Legg inn dokumentasjon", url: `${ctx.origin.replace(/\/$/, "")}/leverandor/${supplierId}/${orgId}` },
    );
  }
}
