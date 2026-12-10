import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireAdmin } from "../lib/auth";
import { body } from "../lib/http";
import { addDomain, decideJoinRequest, deleteDomain, listDomains, listJoinRequests, updateDomain, verifyDomain } from "../services/domains";
import { throttle } from "./auth";

/** Tilgang via e-postdomene. Bare administratorer. */
export const domains = new Hono<AppEnv>();

domains.use("*", async (c, next) => {
  requireAdmin(c);
  await next();
});

domains.get("/", async (c) => c.json(await listDomains(c.env, c.get("orgId"))));

domains.post("/", async (c) => {
  const { domain } = await body(c, z.object({ domain: z.string().trim().min(3).max(260) }));
  return c.json(await addDomain(c.env, c.get("orgId"), domain, c.get("user")), 201);
});

domains.post("/:id/verify", async (c) => {
  await throttle(c.env, `domain-verify:${c.get("orgId")}`, 30, 10 * 60 * 1000, "For mange sjekker. Vent noen minutter – DNS bruker ofte litt tid.");
  return c.json(await verifyDomain(c.env, c.get("orgId"), c.req.param("id"), c.get("user")));
});

const ids = z.array(z.string().min(1).max(64)).max(1000);
/** NB: uten standardverdier – zod 4 bruker ellers default også i .partial() */
const settingsSchema = z
  .object({
    join_mode: z.enum(["off", "request", "auto"]),
    can_edit: z.boolean(),
    scope: z.enum(["all", "limited"]),
    property_ids: ids,
    building_ids: ids,
  })
  .partial();

domains.patch("/:id", async (c) => {
  const input = await body(c, settingsSchema);
  await updateDomain(c.env, c.get("orgId"), c.req.param("id"), input, c.get("user"));
  return c.json({ ok: true });
});

domains.delete("/:id", async (c) => {
  await deleteDomain(c.env, c.get("orgId"), c.req.param("id"), c.get("user"));
  return c.json({ ok: true });
});

domains.get("/requests", async (c) => c.json(await listJoinRequests(c.env, c.get("orgId"))));

domains.post("/requests/:userId", async (c) => {
  const { approve } = await body(c, z.object({ approve: z.boolean() }));
  await decideJoinRequest(c.env, c.get("orgId"), c.req.param("userId"), approve, c.get("user"));
  return c.json({ ok: true });
});
