import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import worker from "../../worker/index";
import type { Env } from "../../worker/env";
import { createSession } from "../../worker/lib/auth";
import { createOrg } from "../../worker/routes/orgs";
import { seedDemo } from "../../worker/lib/demo";
import { newId, now } from "../../worker/lib/util";

// AI og Vectorize finnes bare i Cloudflare. Testene som trenger dem, setter inn egne (se search.test.ts).
export const testEnv = { ...(env as unknown as Env), AI: undefined, VECTORIZE: undefined, BROWSER: undefined } as Env;

export interface TestUser {
  id: string;
  email: string;
  cookie: string;
}

export async function createUser(email = `${newId("u")}@kunde.test`): Promise<TestUser> {
  const id = newId("usr");
  const t = now();
  await testEnv.DB.prepare(`INSERT INTO users (id, email, name, created_at, email_verified_at) VALUES (?, ?, ?, ?, ?)`).bind(id, email, email.split("@")[0], t, t).run();
  const token = await createSession(testEnv, id, "vitest", { method: "lenke" });
  return { id, email, cookie: `plank_session=${token}` };
}

/** Organisasjon med eieren som medlem, og demodata hvis demo er satt */
export async function createOrgFor(owner: TestUser, opts: { demo?: boolean; name?: string } = {}): Promise<string> {
  const org = await createOrg(testEnv, opts.name ?? "Testorg", owner.id);
  if (opts.demo) await seedDemo(testEnv, org.id, owner.id);
  return org.id;
}

/** Teller spørringer mot D1, så vi merker det når en side begynner å gjøre én spørring per rad */
export function countingEnv(): { env: Env; count: () => number; reset: () => void } {
  let n = 0;
  const RAW = Symbol("raw");
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
    ({
      [RAW]: stmt,
      bind: (...a: unknown[]) => wrap(stmt.bind(...a)),
      first: (col?: string) => (n++, col === undefined ? stmt.first() : stmt.first(col)),
      all: () => (n++, stmt.all()),
      run: () => (n++, stmt.run()),
      raw: (o?: { columnNames?: boolean }) => (n++, stmt.raw(o as { columnNames: true })),
    }) as unknown as D1PreparedStatement;
  const real = testEnv.DB;
  const db = {
    prepare: (sql: string) => wrap(real.prepare(sql)),
    batch: (stmts: D1PreparedStatement[]) => {
      n += stmts.length;
      return real.batch(stmts.map((s) => (s as unknown as Record<symbol, D1PreparedStatement>)[RAW] ?? s));
    },
    exec: (sql: string) => (n++, real.exec(sql)),
    dump: () => real.dump(),
    withSession: () => db,
  } as unknown as D1Database;
  return {
    env: { ...testEnv, DB: db },
    count: () => n,
    reset: () => {
      n = 0;
    },
  };
}

export interface CallOptions {
  method?: string;
  body?: unknown;
  /** Rått innhold (binærfiler) i stedet for JSON */
  raw?: Uint8Array;
  /** Uten X-Plank-header (CSRF-sjekken) */
  noCsrf?: boolean;
  env?: Env;
  headers?: Record<string, string>;
}

export async function call(user: TestUser | null, path: string, opts: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (user) headers.cookie = user.cookie;
  if (!opts.noCsrf) headers["x-plank"] = "1";
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.raw) headers["content-length"] = String(opts.raw.byteLength);
  const req = new Request(`http://localhost${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.raw ? (opts.raw as BodyInit) : opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, opts.env ?? testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
