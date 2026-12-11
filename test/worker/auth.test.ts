/** Innlogging, økter, CSRF og tilgangsnivåer i en organisasjon */
import { beforeAll, describe, expect, it } from "vitest";
import { newId, now } from "../../worker/lib/util";
import { call, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

let owner: TestUser;
let orgId: string;
let buildingIn: string;
let buildingOut: string;
let propertyIn: string;

async function addMember(opts: { canEdit?: boolean; scope?: "all" | "limited"; expiresAt?: number | null; role?: "member" | "admin" } = {}) {
  const user = await createUser();
  await testEnv.DB.prepare(`INSERT INTO memberships (org_id, user_id, role, can_edit, scope, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(orgId, user.id, opts.role ?? "member", opts.canEdit === false ? 0 : 1, opts.scope ?? "all", opts.expiresAt ?? null, now())
    .run();
  return user;
}

beforeAll(async () => {
  owner = await createUser();
  orgId = await createOrgFor(owner, { demo: true });
  const { results } = await testEnv.DB.prepare(`SELECT id, property_id FROM buildings WHERE org_id = ? ORDER BY property_id, id`).bind(orgId).all<{ id: string; property_id: string }>();
  const first = results[0]!;
  buildingIn = first.id;
  propertyIn = first.property_id;
  buildingOut = results.find((b) => b.property_id !== propertyIn)!.id;
});

describe("økter", () => {
  it("krever innlogging", async () => {
    expect((await call(null, "/api/me")).status).toBe(401);
    expect((await call(null, `/api/orgs/${orgId}/tasks`)).status).toBe(401);
  });

  it("avviser ukjent økt", async () => {
    const fake = { id: "x", email: "x@x.test", cookie: `plank_session=${"a".repeat(43)}` };
    expect((await call(fake, `/api/orgs/${orgId}/tasks`)).status).toBe(401);
  });

  it("avviser utløpt økt", async () => {
    const user = await createUser();
    await testEnv.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE user_id = ?`).bind(now() - 1000, user.id).run();
    expect((await call(user, "/api/me")).status).toBe(401);
  });

  it("avviser sperret bruker selv med gyldig økt", async () => {
    const user = await createUser();
    await testEnv.DB.prepare(`UPDATE users SET blocked_at = ? WHERE id = ?`).bind(now(), user.id).run();
    expect((await call(user, "/api/me")).status).toBe(401);
  });

  it("logger ut og sletter økten", async () => {
    const user = await createUser();
    expect((await call(user, "/api/auth/logout", { method: "POST", body: {} })).status).toBe(200);
    expect((await call(user, "/api/me")).status).toBe(401);
  });
});

describe("CSRF", () => {
  it("avviser endringer uten X-Plank-header, og ingenting endres", async () => {
    const before = await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE org_id = ?`).bind(orgId).first<{ n: number }>();
    const res = await call(owner, `/api/orgs/${orgId}/tasks`, { method: "POST", body: { title: "CSRF" }, noCsrf: true });
    expect(res.status).toBe(403);
    const after = await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE org_id = ?`).bind(orgId).first<{ n: number }>();
    expect(after?.n).toBe(before?.n);
  });

  it("slipper gjennom lesing uten headeren", async () => {
    expect((await call(owner, `/api/orgs/${orgId}/tasks`, { noCsrf: true })).status).toBe(200);
  });
});

describe("innloggingslenker", () => {
  async function requestLink(email: string): Promise<string> {
    const res = await call(null, "/api/auth/request", { method: "POST", body: { email } });
    expect(res.status).toBe(200);
    const { devLink } = (await res.json()) as { devLink: string };
    return new URL(devLink).searchParams.get("token")!;
  }

  it("lagrer bare hash av lenken", async () => {
    const email = `${newId("u")}@kunde.test`;
    const token = await requestLink(email);
    const row = await testEnv.DB.prepare(`SELECT token_hash FROM login_tokens WHERE email = ?`).bind(email).first<{ token_hash: string }>();
    expect(row?.token_hash).toBeTruthy();
    expect(row?.token_hash).not.toBe(token);
  });

  it("virker én gang og setter en sikker cookie", async () => {
    const token = await requestLink(`${newId("u")}@kunde.test`);
    const first = await call(null, "/api/auth/verify", { method: "POST", body: { token } });
    expect(first.status).toBe(200);
    const cookie = first.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/plank_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const again = (await (await call(null, "/api/auth/verify", { method: "POST", body: { token } })).json()) as { ok: boolean; reason?: string };
    expect(again.ok).toBe(false);
    expect(again.reason).toBe("used");
  });

  it("avviser utløpt lenke", async () => {
    const email = `${newId("u")}@kunde.test`;
    const token = await requestLink(email);
    await testEnv.DB.prepare(`UPDATE login_tokens SET expires_at = ? WHERE email = ?`).bind(now() - 1000, email).run();
    const res = (await (await call(null, "/api/auth/verify", { method: "POST", body: { token } })).json()) as { ok: boolean; reason?: string };
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("expired");
  });

  it("begrenser antall lenker per e-post", async () => {
    const email = `${newId("u")}@kunde.test`;
    for (let i = 0; i < 5; i++) await requestLink(email);
    const res = await call(null, "/api/auth/request", { method: "POST", body: { email } });
    expect(res.status).toBe(429);
  });
});

describe("tilgangsnivåer", () => {
  it("medlem med lesetilgang kan lese, men ikke endre", async () => {
    const reader = await addMember({ canEdit: false });
    expect((await call(reader, `/api/orgs/${orgId}/tasks`)).status).toBe(200);
    const res = await call(reader, `/api/orgs/${orgId}/tasks`, { method: "POST", body: { title: "Ikke lov" } });
    expect(res.status).toBe(403);
  });

  it("medlem med utløpt tilgang slipper ikke inn", async () => {
    const expired = await addMember({ expiresAt: now() - 1000 });
    expect((await call(expired, `/api/orgs/${orgId}/tasks`)).status).toBe(403);
  });

  it("medlem uten administratorrolle kan ikke endre medlemmer", async () => {
    const member = await addMember();
    const res = await call(member, `/api/orgs/${orgId}/members/${owner.id}`, { method: "PATCH", body: { role: "member" } });
    expect(res.status).toBe(403);
  });

  it("begrenset medlem ser bare byggene det har fått", async () => {
    const limited = await addMember({ scope: "limited" });
    await testEnv.DB.prepare(`INSERT INTO membership_scope (org_id, user_id, entity_type, entity_id) VALUES (?, ?, 'property', ?)`).bind(orgId, limited.id, propertyIn).run();
    expect((await call(limited, `/api/orgs/${orgId}/portfolio/buildings/${buildingIn}`)).status).toBe(200);
    const out = await call(limited, `/api/orgs/${orgId}/portfolio/buildings/${buildingOut}`);
    expect([403, 404]).toContain(out.status);
    const tree = await (await call(limited, `/api/orgs/${orgId}/portfolio/tree`)).text();
    expect(tree).toContain(buildingIn);
    expect(tree).not.toContain(buildingOut);
  });

  it("plattformadmin ser kunder uten medlemskap, men kan ikke endre", async () => {
    const admin = await createUser("admin@plank.test");
    expect((await call(admin, `/api/orgs/${orgId}/tasks`)).status).toBe(200);
    expect((await call(admin, `/api/orgs/${orgId}/tasks`, { method: "POST", body: { title: "Nei" } })).status).toBe(403);
  });

  it("vanlig bruker når ikke plattformadmin", async () => {
    expect((await call(owner, "/api/admin/ops")).status).toBe(403);
  });
});

describe("sikkerhetsoverskrifter", () => {
  it("settes på API-svar", async () => {
    const res = await call(owner, "/api/me");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("referrer-policy")).toBeTruthy();
  });
});
