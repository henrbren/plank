import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { assertCanEdit, assertFullScope } from "../lib/access";
import { requireAdmin } from "../lib/auth";
import { body } from "../lib/http";
import { FOCUSES, type Focus } from "../../shared/focus";
import { logFunnel } from "../services/funnel";
import { enableFocusAgent, enableUtleie, setFocus, showcase, startBuild } from "../services/showcase";

/** Avsløringen, studioet og bruksområdet. Bare for dem som ser hele porteføljen. */
export const showcaseRoutes = new Hono<AppEnv>();

showcaseRoutes.get("/", async (c) => {
  assertFullScope("Studioet");
  return c.json(await showcase(c.env, c.get("orgId")));
});

showcaseRoutes.patch("/focus", async (c) => {
  requireAdmin(c);
  const input = await body(c, z.object({ focus: z.enum(FOCUSES as unknown as [Focus, ...Focus[]]) }));
  await setFocus(c.env, c.get("orgId"), c.get("user"), input.focus);
  return c.json(await showcase(c.env, c.get("orgId")));
});

showcaseRoutes.post("/build", async (c) => {
  assertCanEdit();
  assertFullScope("Studioet");
  const input = await body(c, z.object({ key: z.string().max(40).nullable(), text: z.string().trim().min(3, "Beskriv hva du vil ha").max(4000) }));
  return c.json(await startBuild(c.env, c.get("orgId"), c.get("user"), { key: input.key, detail: input.text.slice(0, 120) }));
});

showcaseRoutes.post("/agent", async (c) => {
  requireAdmin(c);
  return c.json(await enableFocusAgent(c.env, c.get("orgId"), c.get("user")));
});

showcaseRoutes.post("/utleie", async (c) => {
  requireAdmin(c);
  await enableUtleie(c.env, c.get("orgId"));
  return c.json({ ok: true });
});

showcaseRoutes.post("/events", async (c) => {
  const input = await body(c, z.object({ step: z.enum(["reveal_seen", "digest_opened"]), detail: z.string().max(120).optional() }));
  await logFunnel(c.env, c.get("orgId"), input.step, { userId: c.get("user").id, detail: input.detail ?? null, once: "day" });
  return c.json({ ok: true });
});
