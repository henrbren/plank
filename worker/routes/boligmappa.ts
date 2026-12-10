import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireAdmin } from "../lib/auth";
import {
  autoImportStep,
  boligmappaTree,
  buildingBoligmappaStatus,
  checkBuildingNow,
  connectBoligmappa,
  disconnectBoligmappa,
  importSelection,
  listBmDocuments,
  normalizeOrgNr,
  retryBoligmappaTransfer,
  reviveFailedDownloads,
  syncChunk,
  transferStatus,
} from "../lib/boligmappa";
import { currentAccess, sees } from "../lib/access";
import { grantAgents } from "../services/laft";
import { ApiError, body, forbidden, notFound } from "../lib/http";
import { first } from "../lib/db";
import { lookupBrreg } from "../lib/brreg";
import { orgNrProof } from "../services/accessRequests";

export const boligmappa = new Hono<AppEnv>();

boligmappa.get("/", async (c) => c.json(await boligmappaTree(c.env, c.get("orgId"))));

boligmappa.get("/documents", async (c) => {
  const owner = c.req.query("building")?.trim() || undefined;
  return c.json(await listBmDocuments(c.env, c.get("orgId"), owner));
});

boligmappa.put("/", async (c) => {
  requireAdmin(c);
  const input = await body(c, z.object({ orgNr: z.string().trim().min(9).max(20) }));
  const orgNr = normalizeOrgNr(input.orgNr);
  const known = await first<{ n: number }>(
    c.env.DB,
    `SELECT (SELECT COUNT(*) FROM orgs WHERE id = ?1 AND org_nr = ?2) + (SELECT COUNT(*) FROM bm_sources WHERE org_id = ?1 AND org_nr = ?2) AS n`,
    c.get("orgId"),
    orgNr,
  );
  // Et nytt org.nr gir tilgang til en annen virksomhets bygg og dokumenter
  if (!known?.n && !(await orgNrProof(c.env, c.get("user"), await lookupBrreg(orgNr)))) {
    throw new ApiError(403, "Vi må vite at du representerer virksomheten før vi henter byggene. Logg inn med Vipps, eller ta kontakt med oss.");
  }
  await connectBoligmappa(c.env, c.get("orgId"), orgNr);
  const agentsGranted = await grantAgents(c.env, c.get("orgId"), ["boligmappa"]);
  return c.json({ ok: true, agentsGranted });
});

boligmappa.post("/grant", async (c) => {
  requireAdmin(c);
  const changed = await grantAgents(c.env, c.get("orgId"), ["boligmappa"]);
  return c.json({ changed });
});

boligmappa.delete("/", async (c) => {
  requireAdmin(c);
  const u = c.get("user");
  await disconnectBoligmappa(c.env, c.get("orgId"), { type: "user", id: u.id, name: u.name ?? u.email });
  return c.json({ ok: true });
});

boligmappa.post("/sync", async (c) => {
  requireAdmin(c);
  const input = await body(c, z.object({ restart: z.boolean().optional() }));
  const source = await syncChunk(c.env, c.get("orgId"), Boolean(input.restart), { force: true });
  return c.json({
    status: source.status,
    phase: source.phase,
    page: source.page,
    buildingCount: source.building_count,
    unitCount: source.unit_count,
    documentCount: source.document_count,
    error: source.error,
    waited: source.waited,
    retryInMs: source.retryInMs,
  });
});

boligmappa.get("/transfer", async (c) => c.json(await transferStatus(c.env, c.get("orgId"))));

boligmappa.get("/buildings/:id", async (c) => {
  if (!sees({ building_id: c.req.param("id") })) throw notFound("Bygget");
  return c.json(await buildingBoligmappaStatus(c.env, c.get("orgId"), c.req.param("id")));
});

boligmappa.post("/buildings/:id/check", async (c) => {
  if (!currentAccess().canEdit) throw forbidden("Du kan ikke endre dette bygget");
  if (!sees({ building_id: c.req.param("id") })) throw notFound("Bygget");
  const u = c.get("user");
  return c.json(await checkBuildingNow(c.env, c.get("orgId"), c.req.param("id"), { type: "user", id: u.id, name: u.name ?? u.email }, c.executionCtx));
});

boligmappa.post("/transfer", async (c) => {
  requireAdmin(c);
  const u = c.get("user");
  await retryBoligmappaTransfer(c.env, c.get("orgId"), { type: "user", id: u.id, name: u.name ?? u.email }, c.executionCtx);
  return c.json(await transferStatus(c.env, c.get("orgId")));
});

boligmappa.post("/auto", async (c) => {
  requireAdmin(c);
  const u = c.get("user");
  const force = c.req.query("force") === "1";
  return c.json(await autoImportStep(c.env, c.get("orgId"), { type: "user", id: u.id, name: u.name ?? u.email }, c.executionCtx, { force }));
});

boligmappa.post("/import", async (c) => {
  requireAdmin(c);
  const input = await body(c, z.object({ bmns: z.array(z.string().min(1).max(80)).min(1).max(200) }));
  const u = c.get("user");
  await reviveFailedDownloads(c.env, c.get("orgId"), input.bmns);
  return c.json(await importSelection(c.env, c.get("orgId"), { type: "user", id: u.id, name: u.name ?? u.email }, input.bmns, c.executionCtx));
});
