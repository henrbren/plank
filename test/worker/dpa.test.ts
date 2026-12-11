/** Elektronisk godkjenning av databehandleravtalen */
import { beforeAll, describe, expect, it } from "vitest";
import { createImpersonationSession, SESSION_COOKIE } from "../../worker/lib/auth";
import { now } from "../../worker/lib/util";
import { DPA_VERSION } from "../../shared/legal";
import type { DpaStatus } from "../../shared/types";
import { call, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

let owner: TestUser;
let orgId: string;

const ACCEPT = { signer_name: "Kari Nordmann", signer_title: "Daglig leder", confirm: true };

async function addMember(role: "member" | "admin", canEdit = true): Promise<TestUser> {
  const user = await createUser();
  await testEnv.DB.prepare(`INSERT INTO memberships (org_id, user_id, role, can_edit, scope, created_at) VALUES (?, ?, ?, ?, 'all', ?)`).bind(orgId, user.id, role, canEdit ? 1 : 0, now()).run();
  return user;
}

async function status(user: TestUser): Promise<DpaStatus> {
  const res = await call(user, `/api/orgs/${orgId}/dpa`);
  expect(res.status).toBe(200);
  return (await res.json()) as DpaStatus;
}

beforeAll(async () => {
  owner = await createUser();
  orgId = await createOrgFor(owner, { name: "Gårdeier AS" });
  await testEnv.DB.prepare(`UPDATE orgs SET org_nr = '987654321' WHERE id = ?`).bind(orgId).run();
});

describe("databehandleravtale", () => {
  it("er ikke godtatt i en ny organisasjon", async () => {
    const s = await status(owner);
    expect(s).toMatchObject({ version: DPA_VERSION, current: null, previous: null, org: { name: "Gårdeier AS", org_nr: "987654321" } });
  });

  it("kan ikke godtas av vanlige medlemmer eller med lesetilgang", async () => {
    for (const user of [await addMember("member"), await addMember("member", false)]) {
      const res = await call(user, `/api/orgs/${orgId}/dpa`, { method: "POST", body: ACCEPT });
      expect(res.status).toBe(403);
    }
    expect((await status(owner)).current).toBeNull();
  });

  it("krever navn og bekreftelse", async () => {
    for (const body of [{ ...ACCEPT, confirm: false }, { ...ACCEPT, signer_name: "" }, { signer_name: "Kari" }]) {
      const res = await call(owner, `/api/orgs/${orgId}/dpa`, { method: "POST", body });
      expect(res.status).toBe(400);
    }
  });

  it("kan ikke godtas i en støtteøkt («logg inn som»)", async () => {
    const existing = await testEnv.DB.prepare(`SELECT id FROM users WHERE email = 'admin@plank.test'`).first<{ id: string }>();
    const adminId = existing?.id ?? (await createUser("admin@plank.test")).id;
    const token = await createImpersonationSession(testEnv, owner.id, adminId, null, null);
    const support: TestUser = { ...owner, cookie: `${SESSION_COOKIE}=${token}` };
    const res = await call(support, `/api/orgs/${orgId}/dpa`, { method: "POST", body: ACCEPT });
    expect(res.status).toBe(403);
    expect((await status(owner)).current).toBeNull();
  });

  it("lagrer hvem som godtok, for hvilken virksomhet og hvilken versjon, og logger det", async () => {
    const res = await call(owner, `/api/orgs/${orgId}/dpa`, { method: "POST", body: ACCEPT });
    expect(res.status).toBe(200);
    const s = (await res.json()) as DpaStatus;
    expect(s.current).toMatchObject({
      version: DPA_VERSION,
      provider: "Vixon Systems",
      signer_name: "Kari Nordmann",
      signer_title: "Daglig leder",
      signer_email: owner.email,
      org_name: "Gårdeier AS",
      org_nr: "987654321",
    });
    const log = await testEnv.DB.prepare(`SELECT summary FROM activity WHERE org_id = ? AND action = 'dpa.accepted'`).bind(orgId).first<{ summary: string }>();
    expect(log?.summary).toContain(DPA_VERSION);
  });

  it("ber om ny godkjenning når avtalen får ny versjon", async () => {
    await testEnv.DB.prepare(`UPDATE dpa_acceptances SET version = '2020-01-01' WHERE org_id = ?`).bind(orgId).run();
    const s = await status(owner);
    expect(s.current).toBeNull();
    expect(s.previous?.version).toBe("2020-01-01");
  });

  it("vises ikke for andre organisasjoner", async () => {
    const outsider = await createUser();
    await createOrgFor(outsider);
    const res = await call(outsider, `/api/orgs/${orgId}/dpa`);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("Kari");
    const other = await call(outsider, `/api/orgs/${orgId}/dpa`, { method: "POST", body: ACCEPT });
    expect(other.status).toBe(403);
  });
});
