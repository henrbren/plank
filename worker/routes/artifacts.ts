import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { assertCanEdit, assertCanEditEntity } from "../lib/access";
import { logActivity } from "../lib/activity";
import { body, notFound } from "../lib/http";
import { optId, optStr } from "../lib/schemas";
import { now } from "../lib/util";
import {
  createArtifact,
  getArtifact,
  getArtifactHtml,
  listArtifacts,
  listVersions,
  moveSidebar,
  saveArtifactVersion,
  setArtifactPlace,
  setArtifactShare,
  setSidebar,
  shareModeOf,
  sidebarPages,
} from "../services/artifacts";
import { ensureSupplierPage } from "../services/suppliers";
import { SIDEBAR_ICONS } from "../../shared/types";

export const artifacts = new Hono<AppEnv>();

const STARTER = `<!doctype html>
<html lang="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  main { max-width: 720px; margin: 0 auto; padding: 40px 24px; }
  h1 { margin: 0 0 8px; font-size: 22px; font-weight: 600; letter-spacing: -0.015em; }
  .hint { margin: 0; color: var(--muted); font-size: 13.5px; }
</style></head>
<body><main>
  <h1>Ny side</h1>
  <p class="hint">Beskriv i chatten hva siden skal vise, så bygger agenten den for deg – med levende data fra Plank.</p>
</main></body></html>`;

artifacts.get("/", async (c) => {
  const q = c.req.query();
  return c.json(await listArtifacts(c.env, c.get("orgId"), { building_id: q.building_id, property_id: q.property_id, part_id: q.part_id, floor_id: q.floor_id, room_id: q.room_id }));
});

const placeSchema = z.object({ type: z.enum(["property", "building", "part", "floor", "room"]), id: z.string().min(1).max(64) });

artifacts.post("/", async (c) => {
  const input = await body(
    c,
    z.object({
      title: z.string().trim().min(1).max(200),
      description: optStr(1000),
      html: z.string().max(600_000).optional(),
      building_id: optId(),
      property_id: optId(),
      part_id: optId(),
      floor_id: optId(),
      room_id: optId(),
      place_tab: z.boolean().optional(),
    }),
  );
  const u = c.get("user");
  const a = await createArtifact(c.env, c.get("orgId"), { ...input, html: input.html || STARTER }, { userId: u.id });
  await logActivity(c.env, { orgId: c.get("orgId"), actor: { type: "user", id: u.id, name: u.name ?? u.email }, action: "artifact.created", entityType: "artifact", entityId: a.id, summary: a.title });
  return c.json(a, 201);
});

artifacts.post("/suppliers", async (c) => {
  assertCanEdit();
  const page = await ensureSupplierPage(c.env, c.get("orgId"));
  const full = await getArtifact(c.env, c.get("orgId"), page.id);
  return c.json(full);
});

artifacts.get("/sidebar", async (c) => c.json(await sidebarPages(c.env, c.get("orgId"))));

artifacts.post("/:id/sidebar", async (c) => {
  const input = await body(c, z.object({ show: z.boolean().optional(), icon: z.enum(SIDEBAR_ICONS).optional(), move: z.union([z.literal(-1), z.literal(1)]).optional() }));
  const orgId = c.get("orgId");
  const id = c.req.param("id");
  if (input.move) await moveSidebar(c.env, orgId, id, input.move);
  else {
    const a = await setSidebar(c.env, orgId, id, { show: input.show ?? true, icon: input.icon });
    const u = c.get("user");
    await logActivity(c.env, {
      orgId,
      actor: { type: "user", id: u.id, name: u.name ?? u.email },
      action: a.sidebar_order == null ? "artifact.sidebar_removed" : "artifact.sidebar_added",
      entityType: "artifact",
      entityId: a.id,
      summary: a.title,
    });
  }
  return c.json(await sidebarPages(c.env, orgId));
});

artifacts.get("/:id", async (c) => {
  const a = await getArtifact(c.env, c.get("orgId"), c.req.param("id"));
  const versions = await listVersions(c.env, c.get("orgId"), a.id);
  return c.json({ ...a, versions });
});

artifacts.get("/:id/html", async (c) => {
  const v = c.req.query("version");
  return c.json(await getArtifactHtml(c.env, c.get("orgId"), c.req.param("id"), v ? Number(v) : undefined));
});

artifacts.post("/:id/versions", async (c) => {
  const input = await body(c, z.object({ html: z.string().min(1).max(600_000), note: optStr(500) }));
  return c.json(await saveArtifactVersion(c.env, c.get("orgId"), c.req.param("id"), input, { userId: c.get("user").id }));
});

artifacts.post("/:id/restore", async (c) => {
  const { version } = await body(c, z.object({ version: z.number().int().min(1) }));
  const { html } = await getArtifactHtml(c.env, c.get("orgId"), c.req.param("id"), version);
  return c.json(await saveArtifactVersion(c.env, c.get("orgId"), c.req.param("id"), { html, note: `Gjenopprettet versjon ${version}` }, { userId: c.get("user").id }));
});

artifacts.patch("/:id", async (c) => {
  const input = await body(
    c,
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      description: optStr(1000).optional(),
      pinned: z.boolean().optional(),
      building_id: optId().optional(),
      place: placeSchema.nullable().optional(),
      place_tab: z.boolean().optional(),
      share_mode: z.enum(["off", "login", "link"]).optional(),
      share_rotate: z.boolean().optional(),
    }),
  );
  const orgId = c.get("orgId");
  const a = await getArtifact(c.env, orgId, c.req.param("id"));
  assertCanEdit(a);
  const beforeMode = shareModeOf(a.share_mode);
  const beforeToken = a.share_token;
  const beforePlace = a.place_label ?? null;
  const place = input.place !== undefined ? input.place : input.building_id !== undefined ? (input.building_id ? { type: "building" as const, id: input.building_id } : null) : undefined;
  if (place !== undefined || input.place_tab !== undefined) {
    await setArtifactPlace(c.env, orgId, a.id, { place, tab: input.place_tab });
  }
  if (input.share_mode !== undefined || input.share_rotate) {
    await setArtifactShare(c.env, orgId, a.id, { mode: input.share_mode, rotate: input.share_rotate });
  }
  await c.env.DB.prepare(`UPDATE artifacts SET title = ?, description = ?, pinned = ?, updated_at = ? WHERE id = ?`)
    .bind(
      input.title ?? a.title,
      input.description !== undefined ? input.description : a.description,
      input.pinned !== undefined ? (input.pinned ? 1 : 0) : a.pinned,
      now(),
      a.id,
    )
    .run();
  const updated = await getArtifact(c.env, orgId, a.id);
  const u = c.get("user");
  const actor = { type: "user" as const, id: u.id, name: u.name ?? u.email };
  if (place !== undefined && (updated.place_label ?? null) !== beforePlace) {
    const summary = updated.place_label ? `Knyttet siden «${updated.title}» til ${updated.place_label}` : `Løsnet siden «${updated.title}» fra ${beforePlace}`;
    await logActivity(c.env, { orgId, actor, action: "artifact.placed", entityType: "artifact", entityId: a.id, summary });
  }
  if (updated.share_mode !== beforeMode) {
    const summary =
      updated.share_mode === "off"
        ? `Sluttet å dele siden «${updated.title}»`
        : updated.share_mode === "login"
          ? `Delte siden «${updated.title}» med innloggede`
          : `Delte siden «${updated.title}» med alle som har lenken`;
    await logActivity(c.env, { orgId, actor, action: "artifact.shared", entityType: "artifact", entityId: a.id, summary });
  } else if (input.share_rotate && updated.share_token && updated.share_token !== beforeToken) {
    await logActivity(c.env, { orgId, actor, action: "artifact.shared", entityType: "artifact", entityId: a.id, summary: `Byttet delingslenke for «${updated.title}»` });
  }
  return c.json(updated);
});

artifacts.delete("/:id", async (c) => {
  await assertCanEditEntity(c.env, c.get("orgId"), "artifact", c.req.param("id"), "Siden");
  const res = await c.env.DB.prepare(`DELETE FROM artifacts WHERE id = ? AND org_id = ?`).bind(c.req.param("id"), c.get("orgId")).run();
  if (!res.meta.changes) throw notFound("Siden");
  return c.json({ ok: true });
});
