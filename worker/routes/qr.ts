import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../env";
import { getSessionUser, SESSION_COOKIE } from "../lib/auth";
import { logActivity } from "../lib/activity";
import { publicOrigin } from "../lib/brand";
import { documentFileResponse } from "../lib/files";
import { badRequest, body } from "../lib/http";
import { sha256 } from "../lib/util";
import { QR_TARGET_LABEL, type QrTargetType } from "../../shared/types";
import { throttle } from "./auth";
import {
  bulkQrCodes,
  deleteQrCode,
  listQrCodes,
  qrFor,
  qrMemberView,
  QR_TARGETS,
  registerService,
  reportFault,
  scannedDocument,
  scanQr,
  updateQrCode,
  type FaultInput,
} from "../services/qr";

const targetType = z.enum(QR_TARGETS as [QrTargetType, ...QrTargetType[]]);
const shareMode = z.enum(["off", "login", "link"]);

async function sessionUser(c: Context<AppEnv>) {
  return getSessionUser(c.env, getCookie(c, SESSION_COOKIE));
}

async function faultForm(c: Context<AppEnv>): Promise<FaultInput> {
  const form = await c.req.formData().catch(() => null);
  if (!form) throw badRequest("Forventet multipart/form-data");
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  };
  return {
    text: str("text") ?? "",
    name: str("name"),
    contact: str("contact"),
    photos: form.getAll("photo").filter((f): f is File => typeof f !== "string"),
  };
}

// ─── Offentlig: /api/q ───────────────────────────────────────────────────────

export const qrPublic = new Hono<AppEnv>();

qrPublic.get("/:code", async (c) => {
  const user = await sessionUser(c);
  return c.json(await scanQr(c.env, c.executionCtx, c.req.param("code"), user?.id ?? null));
});

qrPublic.on(["GET", "HEAD"], "/:code/docs/:docId/file", async (c) => {
  const code = c.req.param("code");
  const user = await sessionUser(c);
  const doc = await scannedDocument(c.env, code, c.req.param("docId"), user?.id ?? null);
  const ip = c.req.header("cf-connecting-ip") ?? "lokal";
  await throttle(c.env, `qrf:${await sha256(`${code}:${ip}`)}`, 600, 5 * 60 * 1000, "For mange nedlastinger. Vent litt.");
  return documentFileResponse(c.env, c.req.raw, doc, { download: c.req.query("download") === "1", cache: "private, no-store" });
});

/** Alle som skanner kan melde fra når merket tillater det. Begrenset per nettleser og per merke. */
qrPublic.post("/:code/report", async (c) => {
  const code = c.req.param("code");
  const ip = c.req.header("cf-connecting-ip") ?? "lokal";
  await throttle(c.env, `qrr:${await sha256(`${code}:${ip}`)}`, 5, 15 * 60 * 1000, "Du har meldt fra flere ganger nå. Vent litt før du sender igjen.");
  await throttle(c.env, `qrr:${code}`, 40, 24 * 60 * 60 * 1000, "Det er meldt fra mange ganger via dette merket i dag. Prøv igjen i morgen.");
  const fault = await faultForm(c);
  const user = await sessionUser(c);
  const res = await reportFault(c.env, c.executionCtx, {
    code,
    fault,
    user: user ? { id: user.id, name: user.name ?? user.email } : null,
    member: false,
    origin: publicOrigin(c),
  });
  return c.json({ ok: true, title: res.title }, 201);
});

// ─── I organisasjonen: /api/orgs/:orgId/qr ───────────────────────────────────

export const qr = new Hono<AppEnv>();

const actor = (c: Context<AppEnv>) => {
  const u = c.get("user");
  return { type: "user" as const, id: u.id, name: u.name ?? u.email };
};

qr.get("/", async (c) => c.json(await listQrCodes(c.env, c.get("orgId"), { building_id: c.req.query("building_id") || undefined })));

/** Henter QR-koden for et sted eller en komponent, og lager den første gang */
qr.post("/", async (c) => {
  const input = await body(c, z.object({ target_type: targetType, target_id: z.string().min(1).max(64) }));
  return c.json(await qrFor(c.env, c.get("orgId"), input.target_type, input.target_id, c.get("user").id));
});

qr.post("/bulk", async (c) => {
  const input = await body(
    c,
    z.object({
      building_id: z.string().min(1).max(64),
      types: z.array(targetType).min(1, "Velg hva som skal ha merke"),
      share_mode: shareMode.optional(),
      allow_reports: z.boolean().optional(),
    }),
  );
  const codes = await bulkQrCodes(c.env, c.get("orgId"), input, c.get("user").id);
  await logActivity(c.env, {
    orgId: c.get("orgId"),
    actor: actor(c),
    action: "qr.bulk",
    entityType: "building",
    entityId: input.building_id,
    summary: `Hentet ${codes.length} QR-merker til utskrift`,
  });
  return c.json(codes);
});

qr.patch("/:id", async (c) => {
  const patch = await body(
    c,
    z.object({ share_mode: shareMode.optional(), allow_reports: z.boolean().optional(), artifact_id: z.string().max(64).nullable().optional(), rotate: z.boolean().optional() }),
  );
  const q = await updateQrCode(c.env, c.get("orgId"), c.req.param("id"), patch);
  const changes = [
    patch.share_mode && (patch.share_mode === "off" ? "deles ikke" : patch.share_mode === "login" ? "deles med innloggede" : "deles med alle som skanner"),
    patch.allow_reports !== undefined && (patch.allow_reports ? "alle kan melde fra" : "bare dere kan melde fra"),
    patch.artifact_id !== undefined && (patch.artifact_id ? `viser siden ${q.artifact_title ?? ""}`.trim() : "viser ingen side"),
    patch.rotate && "ny kode",
  ].filter(Boolean);
  if (changes.length) {
    await logActivity(c.env, {
      orgId: c.get("orgId"),
      actor: actor(c),
      action: "qr.updated",
      entityType: q.target_type,
      entityId: q.target_id,
      summary: `QR-merket på ${QR_TARGET_LABEL[q.target_type].toLowerCase()} ${q.name}: ${changes.join(", ")}`,
    });
  }
  return c.json(q);
});

qr.delete("/:id", async (c) => {
  const q = await deleteQrCode(c.env, c.get("orgId"), c.req.param("id"));
  await logActivity(c.env, {
    orgId: c.get("orgId"),
    actor: actor(c),
    action: "qr.deleted",
    entityType: q.target_type,
    entityId: q.target_id,
    summary: `Slettet QR-merket på ${q.name}`,
  });
  return c.json({ ok: true });
});

qr.get("/scan/:code", async (c) => c.json(await qrMemberView(c.env, c.get("orgId"), c.req.param("code"))));

qr.post("/scan/:code/report", async (c) => {
  const u = c.get("user");
  const res = await reportFault(c.env, c.executionCtx, {
    code: c.req.param("code"),
    orgId: c.get("orgId"),
    fault: await faultForm(c),
    user: { id: u.id, name: u.name ?? u.email },
    member: true,
    origin: publicOrigin(c),
  });
  return c.json({ ok: true, task_id: res.taskId, title: res.title }, 201);
});

qr.post("/scan/:code/service", async (c) => {
  const u = c.get("user");
  const input = await body(c, z.object({ note: z.string().max(500).optional() }));
  const comp = await registerService(c.env, c.get("orgId"), c.req.param("code"), { note: input.note, user: { id: u.id, name: u.name ?? u.email } });
  return c.json(comp);
});
