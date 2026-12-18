import { Hono, type Context } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { z } from "zod";
import { SUPPLIER_PORTAL } from "../../shared/features";
import type { AppEnv, Env } from "../env";
import { ADMIN_SESSION_COOKIE, clearSessionCookie, createSession, destroySession, emailAllowed, getSessionUser, requireUser, SESSION_COOKIE, sessionOrigin, setSessionCookie } from "../lib/auth";
import { all, first } from "../lib/db";
import { demoInviteEmail, emailConfigured, laftLinkEmail, magicLinkEmail, sendEmail } from "../lib/email";
import { seedDemo } from "../lib/demo";
import { logActivity } from "../lib/activity";
import { ApiError, badRequest, body } from "../lib/http";
import { getAccount, laftIdLogin, laftLookup, laftServer, laftWhoAmI, upsertAccount, type LaftAccountRow } from "../lib/laft";
import { connectOrg } from "../services/laft";
import { newId, normalizeEmail, now, osloDay, randomToken, sha256 } from "../lib/util";
import type { Me, OrgSummary, Role } from "../../shared/types";
import { isPlatformAdmin } from "../lib/billing";
import { createOrg } from "./orgs";
import { brandOf, emailFrom, laftHost, publicOrigin } from "../lib/brand";
import { brregRoles, lookupBrreg, municipalEmailDomain, municipalEmailDomains, nameMatches, type BrregCompany } from "../lib/brreg";
import { isOpenMail } from "../../shared/email";
import { grantedBuildingCount } from "../lib/boligmappaMs";
import { boligmappaConfigured, connectBoligmappa, setBoligmappaNotify, startBoligmappaTransfer } from "../lib/boligmappa";
import { grantAgents } from "../services/laft";
import { syncLinkedMemberships } from "../services/orgLinks";
import { createAccessRequest, notifyNewMunicipality, orgNrProof, pendingRequestFor } from "../services/accessRequests";
import { isLaftCustomer, LAFT_CUSTOMER_REASON, laftCustomerMessage } from "../services/laftCustomers";
import { adoptLegacyArea, isLegacyServer, joinByOrgNr } from "../services/legacy";
import { adminLog } from "../services/admin";
import { joinableFor, joinByDomain, joinMunicipality, municipalPlan, type MunicipalPlan } from "../services/domains";

const LOGIN_TTL_MS = 15 * 60 * 1000;
const DEMO_TTL_MS = 48 * 60 * 60 * 1000;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const auth = new Hono<AppEnv>();

/** Lager en innloggingslenke og lagrer hash av token */
export async function createLoginLink(
  env: Env,
  email: string,
  redirect: string | null,
  ttlMs = LOGIN_TTL_MS,
  kind: "login" | "demo" | "laft" | "vipps" = "login",
  payload: string | null = null,
  origin?: string,
): Promise<string> {
  const token = randomToken(32);
  await env.DB.prepare(`INSERT INTO login_tokens (token_hash, email, redirect, expires_at, created_at, kind, payload) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(await sha256(token), email, redirect, now() + ttlMs, now(), kind, payload)
    .run();
  const base = (origin ?? env.APP_URL).replace(/\/$/, "");
  return `${base}/auth/verify?token=${encodeURIComponent(token)}`;
}

function safeRedirect(r: string | null | undefined): string | null {
  return r && r.startsWith("/") && !r.startsWith("//") && !r.startsWith("/\\") ? r : null;
}

/** Områder og leverandørfirmaer. Uten noen av delene skal brukeren gjennom oppstarten. */
const WORKSPACE_COUNT_SQL = `SELECT (SELECT COUNT(*) FROM memberships WHERE user_id = ?1) + (SELECT COUNT(*) FROM supplier_members WHERE user_id = ?1) AS n`;

const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase());

/**
 * Vipps og LAFT oppgir e-postadressen selv. Før de kobles til en Plank-konto som finnes fra før,
 * må eieren av adressen bekrefte med en lenke, ellers kunne hvem som helst med samme adresse hos LAFT tatt over kontoen.
 */
async function confirmByEmail(c: Context<AppEnv>, email: string, kind: "laft" | "vipps", payload: string | null, redirect: string | null, label: string) {
  const link = await createLoginLink(c.env, email, redirect, LOGIN_TTL_MS, kind, payload, publicOrigin(c));
  if (emailConfigured(c.env)) {
    await sendEmail(c.env, { to: email, from: emailFrom(c.env, brandOf(c)), ...laftLinkEmail(link, label, brandOf(c).name) });
    return c.json({ ok: true, confirmEmail: true, email });
  }
  if (c.env.DEV_MODE === "true") {
    console.log(`[plank] Bekreftelse for ${email}: ${link}`);
    return c.json({ ok: true, confirmEmail: true, email, devLink: link });
  }
  throw new ApiError(503, "E-post er ikke konfigurert (RESEND_API_KEY mangler)");
}

/** Teller forsøk per nøkkel og avviser når grensen er nådd */
export async function throttle(env: Env, key: string, max: number, windowMs: number, message: string): Promise<void> {
  const t = now();
  const row = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM auth_attempts WHERE key = ? AND created_at > ?`, key, t - windowMs);
  if ((row?.n ?? 0) >= max) throw new ApiError(429, message);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO auth_attempts (key, created_at) VALUES (?, ?)`).bind(key, t),
    env.DB.prepare(`DELETE FROM auth_attempts WHERE key = ? AND created_at < ?`).bind(key, t - 24 * 60 * 60 * 1000),
  ]);
}

const INSTANCE_NAMES: Record<string, string> = { kommune: "Kommune", privat: "Privat", app: "App", lite: "Næringsmappa", tyr: "Tyr" };

export function instanceName(host: string, given?: string | null): string {
  const clean = given?.replace(/[^\p{L}\p{N} .\-]/gu, "").trim().slice(0, 60);
  return clean || INSTANCE_NAMES[host.split(".")[0] ?? ""] || host;
}

export const laftLoginSchema = z.object({
  email: z.string().trim().email("Ugyldig e-postadresse").max(200),
  password: z.string().min(1, "Skriv passordet").max(500),
  otp: z.string().trim().max(20).optional(),
  url: z.string().max(200),
  name: z.string().max(80).optional(),
});

/** Etter LAFT-innlogging: ny bruker får en organisasjon koblet til LAFT, ellers går vi dit LAFT kan kobles til. */
async function laftLanding(
  env: Env,
  userId: string,
  account: LaftAccountRow,
  redirect: string | null,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<{ redirect: string | null; needsOnboarding: boolean }> {
  // Næringsmappa (lite.laft.io) flyttes til Plank: brukeren går inn i organisasjonen for området sitt
  const adopted = await adoptLegacyArea(env, userId, account, ctx).catch((err) => {
    console.warn("Kunne ikke flytte Næringsmappa-brukeren", account.id, err);
    return null;
  });
  if (adopted) return { redirect: redirect ?? `/o/${adopted}`, needsOnboarding: false };
  const orgs = await all<{ id: string; role: string; laft_account_id: string | null }>(
    env.DB,
    `SELECT o.id, m.role, o.laft_account_id FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY m.created_at`,
    userId,
  );
  if (orgs.length === 0 && isLegacyServer(account.server_url)) return { redirect: null, needsOnboarding: true };
  if (orgs.length === 0) {
    const user = await first<{ name: string | null; email: string }>(env.DB, `SELECT name, email FROM users WHERE id = ?`, userId);
    const org = await createOrg(env, (account.area_name || "Min portefølje").slice(0, 100), userId);
    await connectOrg(env, org.id, account, { type: "user", id: userId, name: user?.name ?? user?.email ?? "Bruker" });
    return { redirect: `/o/${org.id}/laft?welcome=1`, needsOnboarding: false };
  }
  if (redirect) return { redirect, needsOnboarding: false };
  if (orgs.some((o) => o.laft_account_id === account.id)) return { redirect: null, needsOnboarding: false };
  const open = orgs.find((o) => o.role !== "member" && !o.laft_account_id);
  return { redirect: open ? `/o/${open.id}/laft` : null, needsOnboarding: false };
}

auth.post("/laft/lookup", async (c) => {
  const { email } = await body(c, z.object({ email: z.string().trim().email("Ugyldig e-postadresse").max(200) }));
  await throttle(c.env, `laft-lookup:${c.req.header("cf-connecting-ip") ?? "ukjent"}`, 40, 15 * 60 * 1000, "For mange oppslag. Vent litt og prøv igjen.");
  return c.json({ instances: await laftLookup(c.env, normalizeEmail(email)) });
});

auth.post("/laft/login", async (c) => {
  const input = await body(c, laftLoginSchema.extend({ redirect: z.string().max(300).optional() }));
  const email = normalizeEmail(input.email);
  const server = laftServer(input.url);
  if (!server) throw badRequest("Ukjent LAFT-instans");
  const ip = c.req.header("cf-connecting-ip") ?? "ukjent";
  const wait = "For mange innloggingsforsøk. Vent et kvarter og prøv igjen.";
  await throttle(c.env, `laft-login:${email}`, 8, 15 * 60 * 1000, wait);
  await throttle(c.env, `laft-login-ip:${ip}`, 30, 15 * 60 * 1000, wait);

  const tokens = await laftIdLogin(c.env, { email, password: input.password, otp: input.otp, url: server.url });
  const who = await laftWhoAmI(server.url, tokens.jwt);
  const account = await upsertAccount(c.env, { url: server.url, name: instanceName(server.host, input.name) }, who, tokens);
  const redirect = safeRedirect(input.redirect);

  let userId = account.user_id;
  if (!userId) {
    const loginEmail = who.email || email;
    const existing = await first<{ id: string; email: string }>(c.env.DB, `SELECT id, email FROM users WHERE email = ?`, loginEmail);
    if (existing) {
      // Plank-kontoen finnes allerede: eieren av e-postadressen bekrefter koblingen én gang.
      const label = [who.name, account.area_name ?? account.server_name].filter(Boolean).join(", ");
      return confirmByEmail(c, existing.email, "laft", account.id, redirect, label);
    }
    if (!emailAllowed(c.env, loginEmail)) throw new ApiError(403, "Denne e-postadressen har ikke tilgang. Be en administrator om en invitasjon.");
    userId = newId("usr");
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`).bind(userId, loginEmail, who.name || null, now()),
      c.env.DB.prepare(`UPDATE laft_accounts SET user_id = ? WHERE id = ? AND user_id IS NULL`).bind(userId, account.id),
    ]);
  }
  const session = await createSession(c.env, userId, c.req.header("user-agent") ?? null, sessionOrigin(c, "laft"));
  setSessionCookie(c, session);
  const landing = await laftLanding(c.env, userId, (await getAccount(c.env, account.id)) ?? account, redirect, c.executionCtx);
  return c.json({ ok: true, ...landing });
});

auth.post("/request", async (c) => {
  const input = await body(c, z.object({ email: z.string().trim().email("Ugyldig e-postadresse").max(200), redirect: z.string().max(300).optional() }));
  return c.json(await sendLoginLink(c, normalizeEmail(input.email), input.redirect));
});

async function sendLoginLink(c: Context<AppEnv>, email: string, redirect: string | null | undefined): Promise<{ ok: true; devLink?: string }> {
  await throttle(c.env, `login-ip:${c.req.header("cf-connecting-ip") ?? "ukjent"}`, 20, 15 * 60 * 1000, "For mange forsøk. Vent noen minutter og prøv igjen.");
  const existing = await first<{ id: string }>(c.env.DB, `SELECT id FROM users WHERE email = ?`, email);
  if (!existing && !emailAllowed(c.env, email)) {
    throw new ApiError(403, "Denne e-postadressen har ikke tilgang. Be en administrator om en invitasjon.");
  }

  const recent = await first<{ n: number }>(
    c.env.DB,
    `SELECT COUNT(*) AS n FROM login_tokens WHERE email = ? AND created_at > ?`,
    email,
    now() - LOGIN_TTL_MS,
  );
  if ((recent?.n ?? 0) >= 5) throw new ApiError(429, "For mange forsøk. Vent noen minutter og prøv igjen.");

  const link = await createLoginLink(c.env, email, safeRedirect(redirect), LOGIN_TTL_MS, "login", null, publicOrigin(c));

  if (emailConfigured(c.env)) {
    const mail = magicLinkEmail(link, brandOf(c).name, brandOf(c).accent);
    await sendEmail(c.env, { to: email, from: emailFrom(c.env, brandOf(c)), ...mail });
    return { ok: true };
  }
  if (c.env.DEV_MODE === "true") {
    console.log(`[plank] Innloggingslenke for ${email}: ${link}`);
    return { ok: true, devLink: link };
  }
  throw new ApiError(503, "E-post er ikke konfigurert (RESEND_API_KEY mangler)");
}

/** Sender en 48-timers demolenke. Nye brukere får en ferdig demoportefølje ved innlogging. */
auth.post("/demo", async (c) => {
  const input = await body(c, z.object({ email: z.string().trim().email("Ugyldig e-postadresse").max(200), self: z.boolean().optional() }));
  const email = normalizeEmail(input.email);
  await throttle(c.env, `demo-ip:${c.req.header("cf-connecting-ip") ?? "ukjent"}`, 5, 60 * 60 * 1000, "For mange demoer fra samme sted. Prøv igjen om en time.");
  const t = now();
  const perEmail = await first<{ n: number }>(
    c.env.DB,
    `SELECT COUNT(*) AS n FROM login_tokens WHERE kind = 'demo' AND email = ? AND created_at > ?`,
    email,
    t - 24 * 60 * 60 * 1000,
  );
  if ((perEmail?.n ?? 0) >= 3) throw new ApiError(429, "Det er allerede sendt en demo til denne adressen i dag. Prøv igjen i morgen.");
  const recent = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM login_tokens WHERE kind = 'demo' AND created_at > ?`, t - 60 * 60 * 1000);
  if ((recent?.n ?? 0) >= 40) throw new ApiError(429, "For mange demoer er sendt den siste timen. Prøv igjen om litt.");

  const link = await createLoginLink(c.env, email, null, DEMO_TTL_MS, "demo");
  if (emailConfigured(c.env)) {
    await sendEmail(c.env, { to: email, ...demoInviteEmail(link, input.self === true) });
    return c.json({ ok: true });
  }
  if (c.env.DEV_MODE === "true") {
    console.log(`[plank] Demolenke for ${email}: ${link}`);
    return c.json({ ok: true, devLink: link });
  }
  throw new ApiError(503, "E-post er ikke konfigurert (RESEND_API_KEY mangler)");
});

/** Brukte og utløpte lenker kan byttes mot en ny, men bare til samme adresse og innen denne fristen */
const RESEND_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

type TokenRow = { email: string; redirect: string | null; expires_at: number; used_at: number | null; kind: string; payload: string | null; created_at: number };

function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}${"•".repeat(Math.max(2, Math.min(local.length - 1, 6)))}@${domain}`;
}

/** Svar når lenken ikke kan brukes. Er man alt innlogget som samme person, slipper man videre. */
async function deadLink(c: Context<AppEnv>, row: TokenRow | null, reason: "used" | "expired") {
  if (row) {
    const current = await getSessionUser(c.env, getCookie(c, SESSION_COOKIE));
    if (current && current.email === row.email) {
      const orgCount = await first<{ n: number }>(c.env.DB, WORKSPACE_COUNT_SQL, current.id);
      return c.json({ ok: true, redirect: row.redirect, needsOnboarding: (orgCount?.n ?? 0) === 0 && !row.redirect?.startsWith("/leverandor") });
    }
  }
  const resendable = Boolean(row && row.created_at > now() - RESEND_WINDOW_MS);
  return c.json({ ok: false, reason, email: resendable ? maskEmail(row!.email) : null, canResend: resendable });
}

auth.post("/verify", async (c) => {
  const { token } = await body(c, z.object({ token: z.string().min(10).max(200) }));
  const tokenHash = await sha256(token);
  const row = await first<TokenRow>(
    c.env.DB,
    `SELECT email, redirect, expires_at, used_at, kind, payload, created_at FROM login_tokens WHERE token_hash = ?`,
    tokenHash,
  );
  if (!row) throw badRequest("Lenken er ugyldig. Be om en ny innloggingslenke.");
  if (row.used_at) return deadLink(c, row, "used");
  if (row.expires_at < now()) return deadLink(c, row, "expired");
  // Marker som brukt (atomisk – bare én forespørsel vinner)
  const upd = await c.env.DB.prepare(`UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL`).bind(now(), tokenHash).run();
  if (!upd.meta.changes) return deadLink(c, row, "used");

  let user = await first<{ id: string }>(c.env.DB, `SELECT id FROM users WHERE email = ?`, row.email);
  if (!user) {
    user = { id: newId("usr") };
    await c.env.DB.prepare(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, NULL, ?)`).bind(user.id, row.email, now()).run();
  }
  await c.env.DB.prepare(`UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?`).bind(now(), user.id).run();
  if (row.kind === "vipps" && row.payload) {
    await c.env.DB.prepare(`UPDATE users SET vipps_name = ?, vipps_verified_at = ?, name = COALESCE(name, ?) WHERE id = ?`).bind(row.payload, now(), row.payload, user.id).run();
  }
  const session = await createSession(c.env, user.id, c.req.header("user-agent") ?? null, sessionOrigin(c, row.kind === "demo" ? "demo" : row.kind === "vipps" ? "vipps" : "lenke"));
  setSessionCookie(c, session);

  if (row.kind === "laft" && row.payload) {
    await c.env.DB.prepare(`UPDATE laft_accounts SET user_id = ? WHERE id = ? AND user_id IS NULL`).bind(user.id, row.payload).run();
    const account = await getAccount(c.env, row.payload);
    if (account?.user_id === user.id) return c.json({ ok: true, ...(await laftLanding(c.env, user.id, account, row.redirect, c.executionCtx)) });
  }

  const orgCount = await first<{ n: number }>(c.env.DB, WORKSPACE_COUNT_SQL, user.id);
  const memberships = row.kind === "demo" ? await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?`, user.id) : null;
  if (row.kind === "demo" && (memberships?.n ?? 0) === 0) {
    const org = await createOrg(c.env, "Demoportefølje", user.id);
    try {
      await c.env.DB.prepare(`UPDATE orgs SET billing_status = 'demo' WHERE id = ?`).bind(org.id).run();
      await seedDemo(c.env, org.id, user.id);
      await logActivity(c.env, {
        orgId: org.id,
        actor: { type: "system", name: "Plank" },
        action: "demo.seeded",
        summary: "Satte opp demoportefølje",
      });
    } catch (err) {
      console.error("Kunne ikke laste demodata for demoinvitasjon", err);
    }
    return c.json({ ok: true, redirect: `/o/${org.id}`, needsOnboarding: false });
  }
  return c.json({ ok: true, redirect: row.redirect, needsOnboarding: (orgCount?.n ?? 0) === 0 && !row.redirect?.startsWith("/leverandor") });
});

/** Ny lenke for en brukt eller utløpt lenke. Sendes alltid til adressen den opprinnelige lenken gikk til. */
auth.post("/resend", async (c) => {
  const { token } = await body(c, z.object({ token: z.string().min(10).max(200) }));
  const ip = c.req.header("cf-connecting-ip") ?? "ukjent";
  await throttle(c.env, `resend-ip:${ip}`, 10, 60 * 60 * 1000, "For mange forsøk. Vent litt og prøv igjen.");
  const row = await first<TokenRow>(
    c.env.DB,
    `SELECT email, redirect, expires_at, used_at, kind, payload, created_at FROM login_tokens WHERE token_hash = ?`,
    await sha256(token),
  );
  if (!row || row.created_at < now() - RESEND_WINDOW_MS) throw badRequest("Lenken er for gammel. Logg inn med e-postadressen din i stedet.");
  const recent = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM login_tokens WHERE email = ? AND created_at > ?`, row.email, now() - LOGIN_TTL_MS);
  if ((recent?.n ?? 0) >= 5) throw new ApiError(429, "For mange forsøk. Vent noen minutter og prøv igjen.");

  const link = await createLoginLink(c.env, row.email, row.redirect, LOGIN_TTL_MS, row.kind === "demo" ? "demo" : row.kind === "laft" ? "laft" : "login", row.payload, publicOrigin(c));
  if (emailConfigured(c.env)) {
    await sendEmail(c.env, { to: row.email, from: emailFrom(c.env, brandOf(c)), ...magicLinkEmail(link, brandOf(c).name, brandOf(c).accent) });
    return c.json({ ok: true, email: maskEmail(row.email) });
  }
  if (c.env.DEV_MODE === "true") return c.json({ ok: true, email: maskEmail(row.email), devLink: link });
  throw new ApiError(503, "E-post er ikke konfigurert (RESEND_API_KEY mangler)");
});

auth.get("/vipps/config", async (c) => {
  const idUrl = (c.env.LAFT_ID_URL || "https://id.laft.io").replace(/\/$/, "");
  const res = await fetch(`${idUrl}/auth/vipps-config`);
  if (!res.ok) throw new ApiError(503, "Vipps er ikke satt opp ennå");
  const data = (await res.json()) as { clientId?: string };
  if (!data.clientId) throw new ApiError(503, "Vipps er ikke satt opp ennå");
  return c.json({ clientId: data.clientId, idUrl, callback: `${idUrl}/auth/vipps/callback` });
});

auth.post("/vipps", async (c) => {
  const input = await body(c, z.object({ code: z.string().min(8).max(400), codeVerifier: z.string().min(16).max(200), redirect: z.string().max(300).optional() }));
  const idUrl = (c.env.LAFT_ID_URL || "https://id.laft.io").replace(/\/$/, "");
  const ip = c.req.header("cf-connecting-ip") ?? "ukjent";
  await throttle(c.env, `vipps:${ip}`, 20, 15 * 60 * 1000, "For mange Vipps-forsøk. Vent litt og prøv igjen.");

  const res = await fetch(`${idUrl}/auth/vipps-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: input.code, redirectUri: `${idUrl}/auth/vipps/callback`, codeVerifier: input.codeVerifier, client: "plank" }),
  });
  const data = (await res.json().catch(() => null)) as {
    error?: boolean;
    errorMessage?: string;
    errorCode?: string;
    isNewUser?: boolean;
    /** Finnes i Næringsmappa med e-post og passord. Vi får Vipps-identiteten, men ingen LAFT-sesjon. */
    vippsOnly?: boolean;
    vippsEmail?: string;
    vippsFirstname?: string;
    vippsLastname?: string;
    vippsProof?: string;
    jwt?: string;
    refreshToken?: string;
    loginUrl?: string;
    email?: string;
  } | null;
  if (!res.ok || !data || data.error) {
    throw new ApiError(res.status === 401 ? 401 : 400, data?.errorMessage || "Vipps-innloggingen feilet");
  }

  if (data.isNewUser || data.vippsOnly) {
    const email = normalizeEmail(data.vippsEmail || "");
    if (!email) throw new ApiError(400, "Vipps ga ingen e-postadresse");
    if (!emailAllowed(c.env, email)) throw new ApiError(403, "Denne e-postadressen har ikke tilgang.");
    const name = [data.vippsFirstname, data.vippsLastname].filter(Boolean).join(" ") || null;
    let user = await first<{ id: string; vipps_name: string | null }>(c.env.DB, `SELECT id, vipps_name FROM users WHERE email = ?`, email);
    // Samme person som har logget inn med Vipps før, slipper rett inn. Ellers bekrefter eieren av adressen først.
    if (user && !sameName(user.vipps_name, name)) {
      return confirmByEmail(c, email, "vipps", name, safeRedirect(input.redirect), name ? `${name} (Vipps)` : "Vipps");
    }
    if (!user) {
      user = { id: newId("usr"), vipps_name: null };
      await c.env.DB.prepare(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`).bind(user.id, email, name, now()).run();
    }
    if (name) {
      await c.env.DB.prepare(`UPDATE users SET vipps_name = ?, vipps_verified_at = ? WHERE id = ?`).bind(name, now(), user.id).run();
    }
    const session = await createSession(c.env, user.id, c.req.header("user-agent") ?? null, sessionOrigin(c, "vipps"));
    setSessionCookie(c, session);
    const orgCount = await first<{ n: number }>(c.env.DB, WORKSPACE_COUNT_SQL, user.id);
    return c.json({
      ok: true,
      needsOnboarding: (orgCount?.n ?? 0) === 0,
      name,
      email,
      redirect: (orgCount?.n ?? 0) === 0 ? null : safeRedirect(input.redirect),
    });
  }

  if (!data.jwt || !data.refreshToken || !data.loginUrl) throw new ApiError(400, "Vipps svarte uten sesjon");
  const server = laftServer(data.loginUrl);
  if (!server) throw badRequest("Ukjent Næringsmappa-instans");
  const who = await laftWhoAmI(server.url, data.jwt);
  const account = await upsertAccount(c.env, { url: server.url, name: instanceName(server.host, "Næringsmappa") }, who, { jwt: data.jwt, refreshToken: data.refreshToken });
  let userId = account.user_id;
  if (!userId) {
    const loginEmail = who.email || normalizeEmail(data.email || data.vippsEmail || "");
    const existing = await first<{ id: string; email: string }>(c.env.DB, `SELECT id, email FROM users WHERE email = ?`, loginEmail);
    if (existing) {
      const label = [who.name, account.area_name ?? account.server_name].filter(Boolean).join(", ");
      return confirmByEmail(c, existing.email, "laft", account.id, safeRedirect(input.redirect), label);
    } else {
      if (!emailAllowed(c.env, loginEmail)) throw new ApiError(403, "Denne e-postadressen har ikke tilgang.");
      userId = newId("usr");
      await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`).bind(userId, loginEmail, who.name || null, now()),
        c.env.DB.prepare(`UPDATE laft_accounts SET user_id = ? WHERE id = ? AND user_id IS NULL`).bind(userId, account.id),
      ]);
    }
  }
  // Brønnøysund-sjekken skal bruke navnet Vipps har bekreftet, ikke navnet i LAFT-profilen
  const vippsName = [data.vippsFirstname, data.vippsLastname].filter(Boolean).join(" ").trim();
  if (vippsName) {
    await c.env.DB.prepare(`UPDATE users SET vipps_name = ?, vipps_verified_at = ?, name = COALESCE(name, ?) WHERE id = ?`).bind(vippsName, now(), vippsName, userId).run();
  }
  const session = await createSession(c.env, userId, c.req.header("user-agent") ?? null, sessionOrigin(c, "vipps"));
  setSessionCookie(c, session);
  return c.json({ ok: true, ...(await laftLanding(c.env, userId, (await getAccount(c.env, account.id)) ?? account, safeRedirect(input.redirect), c.executionCtx)) });
});

/** Navn og organisasjonsform fra Brønnøysund, for skjemaet som brukes uten innlogging */
auth.post("/org-name", async (c) => {
  const { orgNr } = await body(c, z.object({ orgNr: z.string().trim().min(9).max(20) }));
  await throttle(c.env, `org-name:${c.req.header("cf-connecting-ip") ?? "ukjent"}`, 40, 15 * 60 * 1000, "For mange oppslag. Vent litt og prøv igjen.");
  const company = await lookupBrreg(orgNr);
  const laft = await isLaftCustomer(c.env, company.orgNr);
  return c.json({
    ...company,
    emailDomains: company.municipal ? municipalEmailDomains(company) : [],
    ...(laft ? { laftCustomer: laftCustomerMessage(company.name, company.municipal) } : {}),
  });
});

/**
 * Står navnet i en rolle i Brønnøysund? Brukes bare til å foreslå Vipps i skjemaet uten Vipps.
 * Navnet er selvoppgitt, så treff gir aldri tilgang i seg selv.
 */
auth.post("/role-check", async (c) => {
  const input = await body(c, z.object({ orgNr: z.string().trim().min(9).max(20), name: z.string().trim().min(3).max(120) }));
  await throttle(c.env, `role-check:${c.req.header("cf-connecting-ip") ?? "ukjent"}`, 40, 15 * 60 * 1000, "For mange oppslag. Vent litt og prøv igjen.");
  const company = await lookupBrreg(input.orgNr);
  if (company.municipal) return c.json({ role: null });
  const hit = (await brregRoles(company.orgNr).catch(() => [])).find((r) => nameMatches(input.name, r.name));
  return c.json({ role: hit?.title ?? null });
});

/** Tilgang uten Vipps: navn, e-post og samtykke. LAFT godkjenner i boligmappa-ms. */
auth.post("/access-request", async (c) => {
  if (!laftHost(c)) throw badRequest("Tilgangsforespørsler gjelder bare LAFT-domenene");
  const input = await body(
    c,
    z.object({
      orgNr: z.string().trim().min(9).max(20),
      name: z.string().trim().min(3, "Skriv fullt navn").max(120),
      email: z.string().trim().email("Ugyldig e-postadresse").max(200),
      consent: z.boolean().refine((v) => v, "Du må bekrefte at du har lov til å hente dokumentene"),
      bmNotify: z.boolean().optional(),
    }),
  );
  const ip = c.req.header("cf-connecting-ip") ?? null;
  await throttle(c.env, `access-request-ip:${ip ?? "ukjent"}`, 8, 60 * 60 * 1000, "For mange forespørsler. Vent en time og prøv igjen.");
  const user = await getSessionUser(c.env, getCookie(c, SESSION_COOKIE));
  const email = user ? user.email : normalizeEmail(input.email);
  await throttle(c.env, `access-request:${email}`, 5, 24 * 60 * 60 * 1000, "Du har sendt mange forespørsler i dag. Vent til i morgen, eller ta kontakt med LAFT.");
  const company = await lookupBrreg(input.orgNr);
  if (await isLaftCustomer(c.env, company.orgNr)) throw new ApiError(409, laftCustomerMessage(company.name, company.municipal));
  // E-post på kommunens domene trenger ingen godkjenning: send innloggingslenke, så kommer de rett inn etter innlogging
  if (!user && company.municipal && municipalEmailDomain(email, company)) {
    const sent = await sendLoginLink(c, email, `/onboarding?org=${company.orgNr}`);
    return c.json({ ok: true, kind: "login", email, orgName: company.name, orgNr: company.orgNr, devLink: sent.devLink });
  }
  const { row, deliver } = await createAccessRequest(c.env, {
    company,
    brand: brandOf(c),
    origin: publicOrigin(c),
    email,
    name: input.name,
    user,
    ip,
    bmNotify: input.bmNotify,
  });
  c.executionCtx.waitUntil(deliver().catch((e) => console.warn("Tilgangsforespørsel ble ikke levert", row.id, e)));
  return c.json({ ok: true, id: row.id, kind: row.kind, email, orgName: company.name, orgNr: company.orgNr }, 201);
});

/** Avslutter «logg inn som» og gir plattformadmin tilbake sin egen økt. False når økten ikke er en slik økt. */
async function endImpersonation(c: Context<AppEnv>): Promise<boolean> {
  const token = getCookie(c, SESSION_COOKIE);
  const user = await getSessionUser(c.env, token);
  if (!user?.impersonator) return false;
  await destroySession(c.env, token);
  const adminToken = getCookie(c, ADMIN_SESSION_COOKIE);
  deleteCookie(c, ADMIN_SESSION_COOKIE, { path: "/" });
  const admin = await getSessionUser(c.env, adminToken);
  if (adminToken && admin?.id === user.impersonator.id) setSessionCookie(c, adminToken);
  else clearSessionCookie(c);
  await adminLog(c.env, { id: user.impersonator.id, email: user.impersonator.email, name: user.impersonator.name }, {
    action: "user.impersonation_ended",
    targetType: "user",
    targetId: user.id,
    summary: `Logget ut som ${user.email}`,
  });
  return true;
}

auth.post("/impersonate/stop", async (c) => {
  if (!(await endImpersonation(c))) throw badRequest("Du er ikke logget inn som en annen bruker");
  return c.json({ ok: true });
});

auth.post("/logout", async (c) => {
  if (await endImpersonation(c)) return c.json({ ok: true, restored: true });
  await destroySession(c.env, getCookie(c, SESSION_COOKIE));
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// ─── /api/me ──────────────────────────────────────────────────────────────────

export const me = new Hono<AppEnv>();
me.use("*", requireUser);

me.get("/", async (c) => {
  const user = c.get("user");
  await syncLinkedMemberships(c.env, user).catch((err) => console.warn("Fikk ikke koblet medlemskap", user.id, err));
  const rows = await all<{
    id: string;
    name: string;
    role: Role;
    can_edit: number;
    scope: "all" | "limited";
    expires_at: number | null;
    bm_notify: number;
    suspended_at: number | null;
    suspended_reason: string | null;
  }>(
    c.env.DB,
    `SELECT o.id, o.name, m.role, m.can_edit, m.scope, m.expires_at, m.bm_notify, o.suspended_at, o.suspended_reason FROM memberships m JOIN orgs o ON o.id = m.org_id
     WHERE m.user_id = ? AND (m.role != 'member' OR m.expires_at IS NULL OR m.expires_at > ?) ORDER BY o.name`,
    user.id,
    now(),
  );
  const orgs: OrgSummary[] = rows.map((r) => {
    const member = r.role === "member";
    return {
      id: r.id,
      name: r.name,
      role: r.role,
      can_edit: !member || r.can_edit === 1,
      limited: member && r.scope === "limited",
      expires_on: member && r.expires_at ? osloDay(r.expires_at - 1) : null,
      bm_notify: r.bm_notify === 1,
      ...(r.suspended_at ? { suspended: true, ...(r.suspended_reason === LAFT_CUSTOMER_REASON ? { laft_customer: true } : {}) } : {}),
    };
  });
  const suppliers = SUPPLIER_PORTAL
    ? await all<{ id: string; name: string }>(
        c.env.DB,
        `SELECT s.id, s.name FROM supplier_members m JOIN suppliers s ON s.id = m.supplier_id WHERE m.user_id = ? ORDER BY s.name`,
        user.id,
      )
    : [];
  const domainJoin = await joinableFor(c.env, user).catch((err) => {
    console.warn("Fikk ikke sjekket e-postdomenet", user.id, err);
    return { joinable: [], needsVerifiedEmail: false };
  });
  const result: Me = {
    user: { id: user.id, email: user.email, name: user.name },
    orgs,
    suppliers,
    platformAdmin: isPlatformAdmin(c.env, user.email),
    impersonator: user.impersonator ? { email: user.impersonator.email, name: user.impersonator.name } : null,
    joinable: domainJoin.joinable,
    ...(domainJoin.needsVerifiedEmail ? { joinNeedsVerifiedEmail: true } : {}),
  };
  return c.json(result);
});

/** Bli med (eller be om tilgang) via e-postdomenet */
me.post("/join/:orgId", async (c) => {
  const user = c.get("user");
  if (user.impersonator) throw new ApiError(403, "Du kan ikke bli med på vegne av en annen bruker");
  await throttle(c.env, `domain-join:${user.id}`, 20, 60 * 60 * 1000, "For mange forsøk. Vent litt og prøv igjen.");
  return c.json(await joinByDomain(c.env, user, c.req.param("orgId")));
});

me.patch("/", async (c) => {
  const input = await body(c, z.object({ name: z.string().trim().max(100) }));
  await c.env.DB.prepare(`UPDATE users SET name = ? WHERE id = ?`).bind(input.name || null, c.get("user").id).run();
  return c.json({ ok: true });
});

type OrgAccess =
  | { access: "kommune" }
  | { access: "domain"; domain: string; plan: MunicipalPlan }
  | { access: "vipps" }
  | { access: "none"; vippsName: string }
  | { access: "role"; role: string; vippsName: string | null }
  | { access: "granted"; granted: number; vippsName: string };

/**
 * Samme regel som Næringsmappa-appen: Vipps-navnet må stå i en rolle, eller Boligmappa må ha gitt virksomheten tilgang.
 * Kommuner kommer i tillegg inn med e-post på kommunens eget domene, og ellers etter godkjenning («kommune»).
 * Med e-post på domenet blir man medlem av en kommune som finnes fra før (se municipalPlan), aldri administrator.
 */
async function orgAccess(env: Env, user: { id: string; email: string }, company: BrregCompany): Promise<OrgAccess> {
  if (isPlatformAdmin(env, user.email)) return { access: "role", role: "Plattformadministrator", vippsName: null };
  if (company.municipal) {
    const row = await first<{ vipps_name: string | null; email_verified_at: number | null }>(env.DB, `SELECT vipps_name, email_verified_at FROM users WHERE id = ?`, user.id);
    const vippsName = row?.vipps_name?.trim();
    const hit = vippsName ? (await brregRoles(company.orgNr).catch(() => [])).find((r) => nameMatches(vippsName, r.name)) : undefined;
    if (hit && vippsName) return { access: "role", role: hit.title, vippsName };
    const domain = row?.email_verified_at ? municipalEmailDomain(user.email, company) : null;
    if (domain) return { access: "domain", domain, plan: await municipalPlan(env, user, company.orgNr) };
    return { access: "kommune" };
  }
  const row = await first<{ vipps_name: string | null }>(env.DB, `SELECT vipps_name FROM users WHERE id = ?`, user.id);
  const vippsName = row?.vipps_name?.trim();
  if (!vippsName) return { access: "vipps" };
  const hit = (await brregRoles(company.orgNr)).find((r) => nameMatches(vippsName, r.name));
  if (hit) return { access: "role", role: hit.title, vippsName };
  const granted = await grantedBuildingCount(env, company.orgNr);
  if (granted === null) throw new ApiError(503, "Boligmappa svarer ikke akkurat nå, så vi får ikke sjekket tilgangen. Prøv igjen om litt.");
  if (granted > 0) return { access: "granted", granted, vippsName };
  return { access: "none", vippsName };
}

/** Opprett ny organisasjon (brukeren blir eier). På LAFT-domenene må kommuner uten e-post på eget domene godkjennes først. */
me.post("/orgs", async (c) => {
  const input = await body(
    c,
    z.object({ name: z.string().trim().max(100).optional(), orgNr: z.string().trim().max(20).optional(), bmNotify: z.boolean().optional(), consent: z.boolean().optional() }),
  );
  const user = c.get("user");
  const brand = brandOf(c);
  const rememberNotify = async (orgId: string) => {
    if (input.bmNotify === undefined) return;
    await setBoligmappaNotify(c.env, orgId, user.id, input.bmNotify);
  };
  const refuseLaftCustomer = async (company: BrregCompany) => {
    if (!isPlatformAdmin(c.env, user.email) && (await isLaftCustomer(c.env, company.orgNr))) {
      throw new ApiError(409, laftCustomerMessage(company.name, company.municipal));
    }
  };

  if (laftHost(c)) {
    if (!input.orgNr) throw badRequest("Skriv organisasjonsnummeret");
    const company = await lookupBrreg(input.orgNr);
    await refuseLaftCustomer(company);
    const access = await orgAccess(c.env, user, company);
    if (access.access === "kommune") {
      if (input.consent !== true) throw badRequest("Du må bekrefte at du har lov til å hente dokumentene");
      const { row, deliver } = await createAccessRequest(c.env, {
        company,
        brand,
        origin: publicOrigin(c),
        email: user.email,
        name: user.name || user.email,
        user,
        ip: c.req.header("cf-connecting-ip") ?? null,
      });
      c.executionCtx.waitUntil(deliver().catch((e) => console.warn("Kommuneforespørselen ble ikke levert", row.id, e)));
      return c.json({ queued: true, kind: "kommune", name: company.name, orgNr: company.orgNr }, 202);
    }
    if (access.access === "vipps") throw new ApiError(403, "Logg inn med Vipps først, så vi kan sjekke rollen din i Brønnøysund.");
    if (access.access === "none") {
      throw new ApiError(403, `Vi fant ingen registrert rolle for ${access.vippsName} i ${company.name}. Du må ha en rolle i Brønnøysundregistrene for å hente dokumentene.`);
    }
    // At virksomheten har tilgang i Boligmappa, sier ikke at akkurat denne personen representerer den
    if (access.access === "granted") throw new ApiError(403, `Du står ikke med en rolle i ${company.name}. Be LAFT om tilgang, så går vi gjennom det.`);
    if (access.access === "domain" && access.plan.kind !== "new") {
      const status = await joinMunicipality(c.env, user, access.plan);
      if (status === "pending") return c.json({ pending: true, name: company.name, orgNr: company.orgNr }, 202);
      await rememberNotify(access.plan.orgId);
      return c.json({ id: access.plan.orgId, name: company.name, orgNr: company.orgNr, autoImport: true, existing: true });
    }
    // Finnes organisasjonen (flyttet fra Næringsmappa eller laget av en annen i styret), går brukeren inn i den
    const staff = isPlatformAdmin(c.env, user.email);
    const joined = await joinByOrgNr(c.env, user, company.orgNr, "brreg", {
      detail: staff
        ? "plattformadministrator"
        : access.access === "role"
          ? `${access.role} i Brønnøysund`
          : access.access === "domain"
            ? `e-post på ${access.domain}`
            : "tilgang gitt i Boligmappa",
      ownerOk: !staff,
    });
    if (joined) {
      await rememberNotify(joined.orgId);
      return c.json({ id: joined.orgId, name: company.name, orgNr: company.orgNr, autoImport: true, existing: true });
    }
    const org = await createOrg(c.env, (input.name || company.name).slice(0, 100), user.id);
    await c.env.DB.prepare(`UPDATE orgs SET org_nr = ?, brand = ?, public_sector = ? WHERE id = ?`)
      .bind(company.orgNr, brand.id, company.municipal ? 1 : null, org.id)
      .run();
    await rememberNotify(org.id);
    if (company.municipal) c.executionCtx.waitUntil(notifyNewMunicipality(c.env, brand, company, user, org.id));
    let autoImport = false;
    if (boligmappaConfigured(c.env)) {
      try {
        await connectBoligmappa(c.env, org.id, company.orgNr, { autoImport: true });
        await grantAgents(c.env, org.id, ["boligmappa"]);
        await startBoligmappaTransfer(c.env, org.id, { type: "user", id: user.id, name: user.name ?? user.email }, c.executionCtx);
        autoImport = true;
      } catch (err) {
        console.error("Kunne ikke koble Boligmappa på ny organisasjon", err);
      }
    }
    return c.json({ ...org, name: input.name || company.name, orgNr: company.orgNr, autoImport }, 201);
  }

  if (input.orgNr) {
    const company = await lookupBrreg(input.orgNr);
    await refuseLaftCustomer(company);
    const proof = await orgNrProof(c.env, user, company);
    if (!proof) throw new ApiError(403, `Vi må vite at du representerer ${company.name} før vi henter byggene. Be om tilgang, så går vi gjennom det.`);
    const existing = await first<{ id: string }>(
      c.env.DB,
      `SELECT o.id FROM orgs o JOIN memberships m ON m.org_id = o.id AND m.user_id = ? WHERE o.org_nr = ? LIMIT 1`,
      user.id,
      company.orgNr,
    );
    if (existing) {
      await rememberNotify(existing.id);
      return c.json({ id: existing.id, name: company.name, orgNr: company.orgNr, autoImport: true, existing: true });
    }
    const org = await createOrg(c.env, company.name.slice(0, 100), user.id);
    await c.env.DB.prepare(`UPDATE orgs SET org_nr = ?, brand = ?, public_sector = ? WHERE id = ?`)
      .bind(company.orgNr, brand.id, company.municipal ? 1 : null, org.id)
      .run();
    await rememberNotify(org.id);
    if (company.municipal) c.executionCtx.waitUntil(notifyNewMunicipality(c.env, brand, company, user, org.id));
    let autoImport = false;
    if (boligmappaConfigured(c.env)) {
      try {
        await connectBoligmappa(c.env, org.id, company.orgNr, { autoImport: true });
        await startBoligmappaTransfer(c.env, org.id, { type: "user", id: user.id, name: user.name ?? user.email }, c.executionCtx);
        autoImport = true;
      } catch (err) {
        console.error("Kunne ikke koble Boligmappa på ny organisasjon", err);
      }
    }
    return c.json({ ...org, name: company.name, orgNr: company.orgNr, autoImport }, 201);
  }

  const name = (input.name || "").trim();
  if (name.length < 2) throw badRequest("Skriv navn på organisasjonen");
  const org = await createOrg(c.env, name, user.id);
  return c.json(org, 201);
});

me.post("/org-lookup", async (c) => {
  const { orgNr } = await body(c, z.object({ orgNr: z.string().trim().min(9).max(20) }));
  await throttle(c.env, `org-lookup:${c.get("user").id}`, 30, 15 * 60 * 1000, "For mange oppslag. Vent litt og prøv igjen.");
  const company = await lookupBrreg(orgNr);
  if (!isPlatformAdmin(c.env, c.get("user").email) && (await isLaftCustomer(c.env, company.orgNr))) {
    const message = laftCustomerMessage(company.name, company.municipal);
    if (!laftHost(c)) throw new ApiError(409, message);
    return c.json({ ...company, access: "laft", reason: message });
  }
  if (!laftHost(c)) return c.json({ ...company, proven: Boolean(await orgNrProof(c.env, c.get("user"), company)) });
  const access = await orgAccess(c.env, c.get("user"), company);
  if (access.access === "kommune") {
    return c.json({ ...company, ...access, emailDomains: municipalEmailDomains(company), openMail: isOpenMail(c.get("user").email) });
  }
  if (access.access !== "domain") return c.json({ ...company, ...access });
  const { plan, ...rest } = access;
  return c.json({
    ...company,
    ...rest,
    join: plan.kind,
    ...(plan.kind === "request" || plan.kind === "join" ? { canEdit: plan.canEdit, limited: plan.limited } : {}),
    ...(plan.kind === "blocked" ? { reason: plan.reason } : {}),
  });
});

/** Det brukeren venter på: kommune i kø eller tilgang som skal godkjennes */
me.get("/signup", async (c) => {
  const user = c.get("user");
  const signup = await first<{ id: string; org_nr: string; org_name: string | null; status: string; created_at: number }>(
    c.env.DB,
    `SELECT id, org_nr, org_name, status, created_at FROM brand_signups WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
    user.id,
  );
  const request = await pendingRequestFor(c.env, user);
  if (request && (!signup || signup.status !== "queued" || request.created_at > signup.created_at)) {
    const kommune = request.kind === "kommune";
    const company = kommune && isOpenMail(request.email) ? await lookupBrreg(request.org_nr).catch(() => null) : null;
    return c.json({
      id: request.id,
      org_nr: request.org_nr,
      org_name: request.org_name,
      status: "queued",
      kind: kommune ? "kommune" : "access",
      created_at: request.created_at,
      ...(kommune ? { openMail: isOpenMail(request.email), emailDomains: company ? municipalEmailDomains(company) : [] } : {}),
    });
  }
  return c.json(signup ? { ...signup, kind: "kommune" } : null);
});
