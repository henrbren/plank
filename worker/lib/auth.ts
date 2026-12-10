import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv, Env, SessionUser } from "../env";
import type { SessionMethod } from "../../shared/types";
import { FULL_ACCESS, loadAccess, runWithAccess, type MembershipAccessRow } from "./access";
import { first } from "./db";
import { isPlatformAdmin } from "./billing";
import { ApiError, forbidden } from "./http";
import { now, osloDateLong, randomToken, sha256 } from "./util";

export const SESSION_COOKIE = "plank_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function emailAllowed(env: Env, email: string): boolean {
  const list = (env.ALLOWED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) return true;
  const domain = email.split("@")[1] ?? "";
  return list.includes(domain);
}

export const BLOCKED_MESSAGE = "Kontoen din er sperret. Ta kontakt med Plank hvis du mener dette er feil.";

/** Hvor og hvordan økten ble startet. Vises for plattformadmin under Sikkerhet. */
export interface SessionOrigin {
  method: SessionMethod;
  ip?: string | null;
}

export function sessionOrigin(c: Context, method: SessionMethod): SessionOrigin {
  return { method, ip: c.req.header("cf-connecting-ip") ?? null };
}

export async function createSession(env: Env, userId: string, userAgent: string | null, origin?: SessionOrigin): Promise<string> {
  const blocked = await first<{ blocked_at: number | null }>(env.DB, `SELECT blocked_at FROM users WHERE id = ?`, userId);
  if (blocked?.blocked_at) throw new ApiError(403, BLOCKED_MESSAGE);
  const token = randomToken(32);
  const idHash = await sha256(token);
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sessions (id_hash, user_id, expires_at, user_agent, created_at, ip, method, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      idHash,
      userId,
      t + SESSION_TTL_MS,
      userAgent?.slice(0, 200) ?? null,
      t,
      origin?.ip ?? null,
      origin?.method ?? null,
      t,
    ),
    env.DB.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`).bind(t, userId),
  ]);
  return token;
}

/** «Logg inn som» varer kort. Plattformadmins egen økt ligger i en egen cookie så lenge. */
export const IMPERSONATION_TTL_MS = 2 * 60 * 60 * 1000;
export const ADMIN_SESSION_COOKIE = "plank_admin_session";

/** Økt som brukeren, startet av plattformadmin. Teller ikke som innlogging for brukeren. */
export async function createImpersonationSession(env: Env, userId: string, adminId: string, userAgent: string | null, ip: string | null): Promise<string> {
  const blocked = await first<{ blocked_at: number | null }>(env.DB, `SELECT blocked_at FROM users WHERE id = ?`, userId);
  if (blocked?.blocked_at) throw new ApiError(403, "Kontoen er sperret. Opphev sperren først.");
  const token = randomToken(32);
  const t = now();
  await env.DB.prepare(
    `INSERT INTO sessions (id_hash, user_id, expires_at, user_agent, created_at, impersonator_id, ip, method, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'admin', ?)`,
  )
    .bind(await sha256(token), userId, t + IMPERSONATION_TTL_MS, userAgent?.slice(0, 200) ?? null, t, adminId, ip, t)
    .run();
  return token;
}

export function setSessionCookie(c: Context, token: string, name = SESSION_COOKIE, ttlMs = SESSION_TTL_MS) {
  const secure = new URL(c.req.url).protocol === "https:";
  setCookie(c, name, token, {
    httpOnly: true,
    secure,
    sameSite: "Lax",
    path: "/",
    maxAge: ttlMs / 1000,
  });
}

export function clearSessionCookie(c: Context) {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

interface SessionRow extends SessionUser {
  expires_at: number;
  blocked_at: number | null;
  impersonator_id: string | null;
  admin_email: string | null;
  admin_name: string | null;
}

/**
 * Brukeren bak økten. Under «logg inn som» får navnet et tillegg, så aktivitetsloggen viser hvem som egentlig gjorde endringen.
 * Økten slutter å gjelde hvis den som startet den, ikke lenger er plattformadmin.
 */
export async function getSessionUser(env: Env, token: string | undefined): Promise<SessionUser | null> {
  return (await readSession(env, token))?.user ?? null;
}

const SEEN_EVERY_MS = 5 * 60 * 1000;

async function readSession(env: Env, token: string | undefined): Promise<{ user: SessionUser; idHash: string; lastSeen: number | null } | null> {
  if (!token) return null;
  const idHash = await sha256(token);
  const row = await first<SessionRow & { last_seen_at: number | null }>(
    env.DB,
    `SELECT u.id, u.email, u.name, u.blocked_at, s.expires_at, s.last_seen_at, s.impersonator_id, a.email AS admin_email, a.name AS admin_name
     FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN users a ON a.id = s.impersonator_id
     WHERE s.id_hash = ?`,
    idHash,
  );
  if (!row || row.expires_at < now() || row.blocked_at) return null;
  const lastSeen = row.last_seen_at;
  if (!row.impersonator_id) return { user: { id: row.id, email: row.email, name: row.name }, idHash, lastSeen };
  if (!row.admin_email || !isPlatformAdmin(env, row.admin_email)) return null;
  return {
    user: {
      id: row.id,
      email: row.email,
      name: `${row.name ?? row.email} (via ${row.admin_name ?? row.admin_email})`,
      impersonator: { id: row.impersonator_id, email: row.admin_email, name: row.admin_name },
    },
    idHash,
    lastSeen,
  };
}

export async function destroySession(env: Env, token: string | undefined) {
  if (!token) return;
  await env.DB.prepare(`DELETE FROM sessions WHERE id_hash = ?`).bind(await sha256(token)).run();
}

/** Krever innlogget bruker */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await readSession(c.env, getCookie(c, SESSION_COOKIE));
  if (!session) throw new ApiError(401, "Du må logge inn");
  const t = now();
  if (!session.lastSeen || session.lastSeen < t - SEEN_EVERY_MS) {
    const ip = c.req.header("cf-connecting-ip") ?? null;
    c.executionCtx.waitUntil(
      c.env.DB.prepare(`UPDATE sessions SET last_seen_at = ?, ip = COALESCE(?, ip) WHERE id_hash = ?`)
        .bind(t, ip, session.idHash)
        .run()
        .catch((err) => console.error("Kunne ikke oppdatere økten", err)),
    );
  }
  c.set("user", session.user);
  await next();
};

export const SUSPENDED_MESSAGE = "Kontoen er stengt. Ta kontakt med Plank for å åpne den igjen.";

/** Krever medlemskap i organisasjonen i :orgId, og setter tilgangen for resten av forespørselen */
export const requireOrg: MiddlewareHandler<AppEnv> = async (c, next) => {
  const orgId = c.req.param("orgId");
  if (!orgId) throw forbidden();
  const user = c.get("user");
  const m = await first<MembershipAccessRow & { suspended_at: number | null }>(
    c.env.DB,
    `SELECT m.role, m.can_edit, m.scope, m.expires_at, o.suspended_at FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.org_id = ? AND m.user_id = ?`,
    orgId,
    user.id,
  );
  const platformAdmin = isPlatformAdmin(c.env, user.email);
  if (!m) {
    if (platformAdmin) {
      const method = c.req.method;
      if (method !== "GET" && method !== "HEAD") {
        throw forbidden("Du ser kunden med lesetilgang. Legg deg til som medlem under Plattformadmin for å gjøre endringer.");
      }
      c.set("orgId", orgId);
      c.set("role", "member");
      const access = { ...FULL_ACCESS, userId: user.id, admin: false, canEdit: false, seesPro: true };
      c.set("access", access);
      await runWithAccess(access, () => next());
      return;
    }
    throw forbidden("Du er ikke medlem av denne organisasjonen");
  }
  if (m.suspended_at && !platformAdmin) throw forbidden(SUSPENDED_MESSAGE);
  if (m.role === "member" && m.expires_at && m.expires_at <= now()) {
    throw forbidden(`Tilgangen din utløp ${osloDateLong(m.expires_at - 1)}. Be en administrator om å forlenge den.`);
  }
  const access = { ...(await loadAccess(c.env, orgId, user.id, m)), seesPro: isPlatformAdmin(c.env, user.email) };
  c.set("orgId", orgId);
  c.set("role", m.role);
  c.set("access", access);
  await runWithAccess(access, () => next());
};

export function requireAdmin(c: Context<AppEnv>) {
  const role = c.get("role");
  if (role !== "owner" && role !== "admin") throw forbidden("Krever administrator-tilgang");
}

/**
 * Enkel CSRF-beskyttelse: alle muterende kall må ha headeren X-Plank.
 * Egendefinerte headere tvinger fram CORS-preflight, og vi tillater ikke CORS.
 */
export const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method;
  if (m !== "GET" && m !== "HEAD" && m !== "OPTIONS" && c.req.header("x-plank") !== "1") {
    throw forbidden("Mangler X-Plank-header");
  }
  await next();
};
