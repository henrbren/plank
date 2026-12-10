import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { isPlatformAdmin } from "../lib/billing";
import { body, forbidden } from "../lib/http";
import { clickMap, recordClicks, recordViews } from "../services/clicks";

export const clicks = new Hono<AppEnv>();

const unit = z.number().min(0).max(1);
const clickSchema = z.object({
  path: z.string().min(1).max(200),
  selector: z.string().max(400).nullable(),
  label: z.string().max(60).nullable(),
  rx: unit.nullable(),
  ry: unit.nullable(),
  vx: unit,
  vy: unit,
});

const viewSchema = z.object({
  path: z.string().min(1).max(200),
  session: z.string().min(8).max(40),
  at: z.number().int(),
});

/** Klikk og sidevisninger fra kunden. Plattformadmin (også under «logg inn som») registreres ikke. */
clicks.post("/", async (c) => {
  const input = await body(
    c,
    z.object({ events: z.array(clickSchema).max(50).optional(), views: z.array(viewSchema).max(50).optional(), sent: z.number().int().optional() }),
  );
  const user = c.get("user");
  if (user.impersonator || isPlatformAdmin(c.env, user.email)) return c.body(null, 204);
  const offset = input.sent ? Date.now() - input.sent : 0;
  await Promise.all([
    recordClicks(c.env, c.get("orgId"), user.id, input.events ?? []),
    recordViews(c.env, c.get("orgId"), user.id, input.views ?? [], offset),
  ]);
  return c.body(null, 204);
});

/** Klikkartet. Bare plattformadmin, direkte eller under «logg inn som». */
clicks.get("/", async (c) => {
  const user = c.get("user");
  if (!user.impersonator && !isPlatformAdmin(c.env, user.email)) throw forbidden();
  const path = (c.req.query("path") ?? "").slice(0, 200);
  return c.json(await clickMap(c.env, c.get("orgId"), path, c.req.query("user") || null));
});
