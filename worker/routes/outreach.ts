import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { body } from "../lib/http";
import { BRANDS, type BrandId } from "../../shared/brand";
import {
  addExcludedOrgs,
  addSuppression,
  campaignDetail,
  chooseWinner,
  copyCampaign,
  defaultCampaign,
  deleteCampaign,
  enrichFromBrreg,
  listExcludedOrgs,
  listLeads,
  listSuppressions,
  outreachOverview,
  previewAudience,
  removeExcludedOrg,
  removeSuppression,
  runOutreach,
  saveCampaign,
  sendTest,
  setCampaignStatus,
  setPace,
  startCampaign,
  syncHistory,
  syncLeads,
} from "../services/outreach";
import { throttle } from "./auth";

/** Salgsverktøyet i plattformadmin. Tilgangssjekken ligger på admin-ruten. */
export const outreach = new Hono<AppEnv>();

const SOURCES = z.enum(["CRM", "Commercial", "Brønnøysund"]);
const audienceSchema = z.object({
  segments: z.array(z.string().max(80)).max(50),
  minDocuments: z.number().int().min(0).max(1_000_000),
  sources: z.array(SOURCES).max(3),
  skipShared: z.boolean(),
  onlyWithSuppliers: z.boolean(),
});
const variantSchema = z.object({
  step: z.number().int().min(0).max(2),
  label: z.enum(["A", "B", "C"]),
  delay_days: z.number().int().min(0).max(60),
  subject: z.string().max(150),
  body: z.string().max(4000),
  cta: z.string().max(40),
});
const email = z.string().trim().toLowerCase().email().max(200);
const campaignSchema = z.object({
  name: z.string().trim().max(100),
  brand: z.enum(Object.keys(BRANDS) as [BrandId, ...BrandId[]]),
  from_name: z.string().trim().min(1).max(60),
  from_email: email,
  reply_to: email.nullable(),
  sender_info: z.string().trim().max(200),
  audience: audienceSchema,
  max_recipients: z.number().int().min(1).max(20_000).nullable(),
  test_share: z.number().int().min(5).max(100),
  decide_after_hours: z.number().int().min(2).max(24 * 14),
  metric: z.enum(["click", "open"]),
  daily_cap: z.number().int().min(1).max(1000),
  weekdays_only: z.boolean(),
  variants: z.array(variantSchema).min(1).max(5),
});

outreach.get("/", async (c) => c.json(await outreachOverview(c.env)));

outreach.get("/default", (c) => c.json(defaultCampaign(c.env, c.get("user"))));

outreach.get("/leads", async (c) => c.json(await listLeads(c.env, (c.req.query("q") ?? "").slice(0, 100), c.req.query("filter") ?? "all")));

/** Én runde: tre sider à 1000 leads. Siste runde tar også med e-posthistorikken. */
outreach.post("/sync", async (c) => {
  const input = await body(c, z.object({ after: z.string().max(20).nullable() }));
  const res = await syncLeads(c.env, input.after);
  const history = res.next ? null : await syncHistory(c.env);
  return c.json({ ...res, history });
});

outreach.post("/brreg", async (c) => c.json(await enrichFromBrreg(c.env)));

outreach.post("/audience", async (c) => {
  const input = await body(c, z.object({ audience: audienceSchema, max_recipients: z.number().int().min(1).nullable() }));
  return c.json(await previewAudience(c.env, input.audience, input.max_recipients));
});

outreach.post("/test", async (c) => {
  const input = await body(c, z.object({ campaign: campaignSchema, step: z.number().int().min(0).max(2), label: z.enum(["A", "B", "C"]) }));
  await throttle(c.env, `outreach-test:${c.get("user").id}`, 30, 60 * 60 * 1000, "For mange testutsendelser. Vent litt.");
  await sendTest(c.env, c.get("user"), input.campaign, input.step, input.label);
  return c.json({ ok: true, to: c.get("user").email });
});

outreach.post("/campaigns", async (c) => {
  const input = await body(c, campaignSchema);
  return c.json({ id: await saveCampaign(c.env, c.get("user"), input) }, 201);
});

outreach.get("/campaigns/:id", async (c) => c.json(await campaignDetail(c.env, c.req.param("id"))));

outreach.put("/campaigns/:id", async (c) => {
  const input = await body(c, campaignSchema);
  await saveCampaign(c.env, c.get("user"), input, c.req.param("id"));
  return c.json({ ok: true });
});

outreach.delete("/campaigns/:id", async (c) => {
  await deleteCampaign(c.env, c.get("user"), c.req.param("id"));
  return c.json({ ok: true });
});

outreach.post("/campaigns/:id/copy", async (c) => c.json({ id: await copyCampaign(c.env, c.get("user"), c.req.param("id")) }, 201));

outreach.post("/campaigns/:id/start", async (c) => {
  const res = await startCampaign(c.env, c.get("user"), c.req.param("id"));
  c.executionCtx.waitUntil(runOutreach(c.env).catch((err) => console.error("Første utsending feilet", err)));
  return c.json(res);
});

outreach.post("/campaigns/:id/status", async (c) => {
  const { action } = await body(c, z.object({ action: z.enum(["pause", "resume", "stop"]) }));
  await setCampaignStatus(c.env, c.get("user"), c.req.param("id"), action);
  if (action === "resume") c.executionCtx.waitUntil(runOutreach(c.env).catch((err) => console.error("Utsending feilet", err)));
  return c.json({ ok: true });
});

outreach.post("/campaigns/:id/pace", async (c) => {
  const input = await body(c, z.object({ daily_cap: z.number().int().min(1).max(1000), weekdays_only: z.boolean() }));
  await setPace(c.env, c.get("user"), c.req.param("id"), input);
  return c.json({ ok: true });
});

outreach.post("/campaigns/:id/winner", async (c) => {
  const { label } = await body(c, z.object({ label: z.enum(["A", "B", "C"]) }));
  await chooseWinner(c.env, c.get("user"), c.req.param("id"), label);
  c.executionCtx.waitUntil(runOutreach(c.env).catch((err) => console.error("Utsending feilet", err)));
  return c.json({ ok: true });
});

outreach.get("/suppressions", async (c) => c.json(await listSuppressions(c.env)));

outreach.post("/suppressions", async (c) => {
  const input = await body(c, z.object({ email: z.string().max(200), detail: z.string().trim().max(200).nullable() }));
  await addSuppression(c.env, c.get("user"), input.email, input.detail);
  return c.json({ ok: true });
});

outreach.delete("/suppressions/:email", async (c) => {
  await removeSuppression(c.env, c.get("user"), decodeURIComponent(c.req.param("email")));
  return c.json({ ok: true });
});

outreach.get("/excluded-orgs", async (c) => c.json(await listExcludedOrgs(c.env)));

outreach.post("/excluded-orgs", async (c) => {
  const input = await body(c, z.object({ orgNrs: z.string().max(40_000), reason: z.string().trim().min(1, "Skriv en årsak").max(100) }));
  return c.json(await addExcludedOrgs(c.env, c.get("user"), input.orgNrs, input.reason));
});

outreach.delete("/excluded-orgs/:orgNr", async (c) => {
  await removeExcludedOrg(c.env, c.get("user"), c.req.param("orgNr"));
  return c.json({ ok: true });
});
