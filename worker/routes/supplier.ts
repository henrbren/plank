import { Hono, type Context, type MiddlewareHandler } from "hono";
import { SUPPLIER_PORTAL } from "../../shared/features";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireAdmin, requireUser } from "../lib/auth";
import { brandOf, publicOrigin } from "../lib/brand";
import { documentFileResponse } from "../lib/files";
import { ApiError, badRequest, body } from "../lib/http";
import { throttle } from "./auth";
import { now } from "../lib/util";
import { DOCUMENT_KINDS } from "../../shared/types";
import { deleteDocument } from "../services/documents";
import { resolveLocation } from "../services/portfolio";
import {
  acceptInvite,
  activeArea,
  addSupplierMember,
  areaPlaces,
  areaSuppliers,
  cancelSupplierInvite,
  createSupplier,
  decideSupplier,
  inviteSupplier,
  removeSupplierMember,
  requestArea,
  setSupplierMemberRole,
  supplierDetail,
  supplierDocument,
  supplierDocuments,
  supplierHome,
  supplierRole,
  type MailContext,
} from "../services/supplierPortal";
import { MAX_UPLOAD, storeUpload } from "../services/uploads";

const mailCtx = (c: Context<AppEnv>): MailContext => ({ brand: brandOf(c), origin: publicOrigin(c) });
const role = z.enum(["admin", "member"]);

// ─── Leverandørsiden: /api/supplier ──────────────────────────────────────────

const portalOpen: MiddlewareHandler<AppEnv> = async (_c, next) => {
  if (!SUPPLIER_PORTAL) throw new ApiError(404, "Leverandørportalen er ikke åpen ennå");
  await next();
};

export const supplier = new Hono<AppEnv>();
supplier.use("*", portalOpen);
supplier.use("*", requireUser);

supplier.get("/", async (c) => c.json(await supplierHome(c.env, c.get("user"))));

supplier.post("/", async (c) => {
  const { orgNr } = await body(c, z.object({ orgNr: z.string().trim().min(9).max(20) }));
  await throttle(c.env, `supplier-create:${c.get("user").id}`, 10, 24 * 60 * 60 * 1000, "For mange forsøk i dag. Prøv igjen i morgen.");
  return c.json(await createSupplier(c.env, c.get("user"), orgNr), 201);
});

supplier.post("/invites/:id/accept", async (c) => {
  const { supplierId } = await body(c, z.object({ supplierId: z.string().min(1).max(64) }));
  return c.json(await acceptInvite(c.env, c.get("user"), c.req.param("id"), supplierId));
});

supplier.get("/:sid", async (c) => c.json(await supplierDetail(c.env, c.req.param("sid"), c.get("user").id)));

supplier.post("/:sid/members", async (c) => {
  const input = await body(c, z.object({ email: z.string().trim().email("Ugyldig e-postadresse"), role: role.default("member") }));
  await throttle(c.env, `supplier-member:${c.req.param("sid")}`, 30, 24 * 60 * 60 * 1000, "For mange nye kolleger i dag. Prøv igjen i morgen.");
  await addSupplierMember(c.env, mailCtx(c), c.get("user"), c.req.param("sid"), input.email, input.role);
  return c.json(await supplierDetail(c.env, c.req.param("sid"), c.get("user").id), 201);
});

supplier.patch("/:sid/members/:uid", async (c) => {
  const input = await body(c, z.object({ role }));
  await setSupplierMemberRole(c.env, c.get("user"), c.req.param("sid"), c.req.param("uid"), input.role);
  return c.json({ ok: true });
});

supplier.delete("/:sid/members/:uid", async (c) => {
  await removeSupplierMember(c.env, c.get("user"), c.req.param("sid"), c.req.param("uid"));
  return c.json({ ok: true });
});

supplier.post("/:sid/requests", async (c) => {
  const input = await body(c, z.object({ orgNr: z.string().trim().min(9).max(20), message: z.string().trim().max(500).optional() }));
  await throttle(c.env, `supplier-request:${c.req.param("sid")}`, 20, 24 * 60 * 60 * 1000, "For mange forespørsler i dag. Prøv igjen i morgen.");
  return c.json(await requestArea(c.env, mailCtx(c), c.get("user"), c.req.param("sid"), input.orgNr, input.message || null));
});

/** Firmaet og området, for alle kall under et område */
async function areaOf(c: Context<AppEnv>) {
  const { supplier: s } = await supplierRole(c.env, c.req.param("sid")!, c.get("user").id);
  const area = await activeArea(c.env, s.id, c.req.param("orgId")!);
  return { s, area };
}

supplier.get("/:sid/areas/:orgId", async (c) => {
  const { s, area } = await areaOf(c);
  return c.json({ area, documents: await supplierDocuments(c.env, s.id, area.id) });
});

supplier.get("/:sid/areas/:orgId/places", async (c) => {
  const { area } = await areaOf(c);
  return c.json(await areaPlaces(c.env, area.id, c.req.query("q") ?? null));
});

/** Eiendom eller bygg i området. Leverandøren legger ikke dokumenter dypere enn bygget. */
async function placeIn(c: Context<AppEnv>, orgId: string, propertyId: string | null, buildingId: string | null) {
  if (!propertyId && !buildingId) throw badRequest("Velg eiendom eller bygg");
  const loc = await resolveLocation(c.env, orgId, { property_id: buildingId ? null : propertyId, building_id: buildingId });
  return { property_id: loc.property_id, building_id: loc.building_id, part_id: null, floor_id: null, room_id: null };
}

supplier.post("/:sid/areas/:orgId/documents", async (c) => {
  const { s, area } = await areaOf(c);
  const user = c.get("user");
  const form = await c.req.formData().catch(() => null);
  if (!form) throw badRequest("Forventet multipart/form-data");
  const file = form.get("file");
  if (!file || typeof file === "string") throw badRequest("Mangler fil");
  if (file.size > MAX_UPLOAD) throw new ApiError(413, "Filen er for stor (maks 95 MB)");
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const loc = await placeIn(c, area.id, str("property_id"), str("building_id"));
  const id = await storeUpload(c.env, c.executionCtx, {
    orgId: area.id,
    file,
    loc,
    title: str("title"),
    kind: str("kind"),
    user: { id: user.id, name: user.name ?? user.email },
    supplier: { id: s.id, name: s.name },
  });
  const docs = await supplierDocuments(c.env, s.id, area.id);
  return c.json(docs.find((d) => d.id === id), 201);
});

supplier.patch("/:sid/areas/:orgId/documents/:id", async (c) => {
  const { s, area } = await areaOf(c);
  const input = await body(
    c,
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      kind: z.enum(Object.keys(DOCUMENT_KINDS) as [string, ...string[]]).optional(),
      property_id: z.string().max(64).nullable().optional(),
      building_id: z.string().max(64).nullable().optional(),
    }),
  );
  const d = await supplierDocument(c.env, s.id, area.id, c.req.param("id"));
  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.title !== undefined) sets.push("title = ?") && params.push(input.title);
  if (input.kind !== undefined) sets.push("kind = ?") && params.push(input.kind);
  if (input.property_id !== undefined || input.building_id !== undefined) {
    const loc = await placeIn(c, area.id, input.property_id ?? d.property_id, input.building_id !== undefined ? input.building_id : d.building_id);
    sets.push("property_id = ?", "building_id = ?", "part_id = NULL", "floor_id = NULL", "room_id = NULL");
    params.push(loc.property_id, loc.building_id);
  }
  if (sets.length) {
    await c.env.DB.prepare(`UPDATE documents SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND org_id = ? AND supplier_id = ?`)
      .bind(...params, now(), d.id, area.id, s.id)
      .run();
  }
  const { r2_key: _k, mime: _m, ...rest } = await supplierDocument(c.env, s.id, area.id, d.id);
  return c.json(rest);
});

supplier.delete("/:sid/areas/:orgId/documents/:id", async (c) => {
  const { s, area } = await areaOf(c);
  const d = await supplierDocument(c.env, s.id, area.id, c.req.param("id"));
  await deleteDocument(c.env, area.id, d.id);
  return c.json({ ok: true });
});

supplier.on(["GET", "HEAD"], "/:sid/areas/:orgId/documents/:id/file", async (c) => {
  const { s, area } = await areaOf(c);
  const d = await supplierDocument(c.env, s.id, area.id, c.req.param("id"));
  return documentFileResponse(c.env, c.req.raw, d, { download: c.req.query("download") === "1", cache: "private, max-age=3600" });
});

// ─── Området: /api/orgs/:orgId/supplier-access ───────────────────────────────

export const supplierAccess = new Hono<AppEnv>();
supplierAccess.use("*", portalOpen);

supplierAccess.get("/", async (c) => {
  requireAdmin(c);
  return c.json(await areaSuppliers(c.env, c.get("orgId")));
});

supplierAccess.post("/invites", async (c) => {
  requireAdmin(c);
  const input = await body(c, z.object({ email: z.string().trim().email("Ugyldig e-postadresse"), company: z.string().trim().max(200).optional() }));
  await throttle(c.env, `supplier-invite:${c.get("orgId")}`, 50, 24 * 60 * 60 * 1000, "For mange invitasjoner i dag. Prøv igjen i morgen.");
  await inviteSupplier(c.env, mailCtx(c), c.get("user"), c.get("orgId"), input.email, input.company || null);
  return c.json(await areaSuppliers(c.env, c.get("orgId")), 201);
});

supplierAccess.delete("/invites/:id", async (c) => {
  requireAdmin(c);
  await cancelSupplierInvite(c.env, c.get("orgId"), c.req.param("id"));
  return c.json({ ok: true });
});

supplierAccess.post("/:sid/:decision", async (c) => {
  requireAdmin(c);
  const decision = z.enum(["approve", "reject", "revoke"]).safeParse(c.req.param("decision"));
  if (!decision.success) throw badRequest("Ukjent handling");
  const status = ({ approve: "active", reject: "rejected", revoke: "revoked" } as const)[decision.data];
  await decideSupplier(c.env, mailCtx(c), c.get("user"), c.get("orgId"), c.req.param("sid"), status);
  return c.json(await areaSuppliers(c.env, c.get("orgId")));
});
