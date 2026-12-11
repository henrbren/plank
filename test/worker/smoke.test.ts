import { describe, expect, it } from "vitest";
import { call, createOrgFor, createUser } from "./helpers";

describe("oppsett", () => {
  it("svarer på helsesjekk", async () => {
    const res = await call(null, "/api/health");
    expect(res.status).toBe(200);
  });

  it("lar eieren se egen organisasjon med demodata", async () => {
    const owner = await createUser();
    const orgId = await createOrgFor(owner, { demo: true });
    const res = await call(owner, `/api/orgs/${orgId}/portfolio/tree`);
    expect(res.status).toBe(200);
  });
});
