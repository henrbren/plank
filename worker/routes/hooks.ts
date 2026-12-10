import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError, body, notFound } from "../lib/http";
import { msKeyMatches } from "../lib/boligmappaMs";
import { receiveHookDocument } from "../lib/boligmappa";
import { decideAccessRequest } from "../services/accessRequests";
import { unsubscribeDigest } from "../services/digest";
import { handleResendEvent, trackClick, trackLanding, trackOpen, unsubscribe, verifyResendSignature } from "../services/outreach";
import { throttle } from "./auth";
import { sha256 } from "../lib/util";

/** Kall fra andre tjenester. Autentiseres med delt nøkkel, ikke sesjon. */
export const hooks = new Hono<AppEnv>();

/** boligmappa-ms: LAFT har godkjent eller avslått en tilgangsforespørsel */
hooks.post("/access-requests", async (c) => {
  if (!(await msKeyMatches(c.env, c.req.header("authorization")))) throw new ApiError(401, "Ugyldig nøkkel");
  const input = await body(
    c,
    z.object({
      plankId: z.string().min(4).max(80),
      status: z.enum(["approved", "rejected"]),
      note: z.string().trim().max(2000).nullable().optional(),
      decidedBy: z.string().trim().max(200).nullable().optional(),
    }),
  );
  const result = await decideAccessRequest(c.env, input.plankId, { status: input.status, note: input.note || null, decidedBy: input.decidedBy || null });
  if (!result) throw notFound("Forespørselen");
  return c.json({ ok: true, ...result });
});

/** boligmappa-ms: Boligmappa har sendt et nytt dokument via webhook */
hooks.post("/boligmappa-document", async (c) => {
  if (!(await msKeyMatches(c.env, c.req.header("authorization")))) throw new ApiError(401, "Ugyldig nøkkel");
  const input = await body(
    c,
    z.object({
      orgNr: z.string().trim().min(1).max(20),
      boligmappaNumber: z.string().trim().min(1).max(40),
      documentUrl: z.string().trim().url().max(4000),
      fileName: z.string().trim().max(500).nullable().optional(),
      pendingDocumentId: z.number().int().nullable().optional(),
    }),
  );
  const deliveries = await receiveHookDocument(c.env, {
    orgNr: input.orgNr,
    boligmappaNumber: input.boligmappaNumber,
    documentUrl: input.documentUrl,
    fileName: input.fileName || null,
    pendingId: input.pendingDocumentId ?? null,
  });
  return c.json({ ok: true, accepted: deliveries.some((d) => d.status === "new" || d.status === "held"), deliveries });
});

const unsubscribePage = (title: string, text: string, form = "") =>
  `<!doctype html><html lang="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>` +
  `<body style="margin:0;background:#f4f1ec;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,sans-serif;color:#1f1d1a">` +
  `<div style="max-width:440px;margin:15vh auto;background:#fbfaf7;border:1px solid #e4ded4;border-radius:12px;padding:32px">` +
  `<h1 style="font-size:20px;margin:0 0 12px">${title}</h1><p style="font-size:15px;line-height:1.6;margin:0">${text}</p>${form}</div></body></html>`;

/** Lenken i ukesbrevet. GET spør først, så lenkesjekkere i e-postprogrammer ikke melder av. */
hooks.get("/digest/:token", (c) =>
  c.html(
    unsubscribePage(
      "Meld av ukesbrevet",
      "Du får ikke flere ukesbrev for denne organisasjonen. Varsler du har bedt agentene om, kommer fortsatt.",
      `<form method="post" style="margin-top:24px"><button style="background:#1f1d1a;color:#fbfaf7;border:0;padding:12px 20px;border-radius:8px;font-weight:600;font-size:15px;cursor:pointer">Meld meg av</button></form>`,
    ),
  ),
);

/** Ett klikk fra e-postprogrammet (List-Unsubscribe-Post) eller skjemaet over */
hooks.post("/digest/:token", async (c) => {
  const ok = await unsubscribeDigest(c.env, c.req.param("token"));
  return c.html(ok ? unsubscribePage("Du er meldt av", "Du får ikke flere ukesbrev.") : unsubscribePage("Fant ikke lenken", "Lenken er ugyldig eller for gammel."), ok ? 200 : 404);
});

// ─── Salgs-e-post: sporing, avmelding og Resend ──────────────────────────────

const PIXEL = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (ch) => ch.charCodeAt(0));

hooks.get("/ut/o/:token", async (c) => {
  c.executionCtx.waitUntil(
    trackOpen(c.env, c.req.param("token"), { method: c.req.method, ua: c.req.header("user-agent") ?? "" }).catch((err) => console.error("Åpning ble ikke lagret", err)),
  );
  return c.body(PIXEL, 200, { "content-type": "image/gif", "cache-control": "no-store, max-age=0" });
});

hooks.get("/ut/c/:token", async (c) => {
  const to = await trackClick(c.env, c.req.param("token"), { method: c.req.method, ua: c.req.header("user-agent") ?? "" });
  return c.redirect(to ?? "/", 302);
});

/** Landingssiden kaller denne når den åpnes fra e-posten. Svarer med org.nr, så det kan fylles inn. */
hooks.post("/ut/l/:token", async (c) => {
  await throttle(c.env, `ut-land:${await sha256(c.req.header("cf-connecting-ip") ?? "lokal")}`, 60, 10 * 60 * 1000, "For mange forsøk");
  const lead = await trackLanding(c.env, c.req.param("token"), c.req.header("user-agent") ?? "");
  if (!lead) throw notFound("Lenken");
  return c.json(lead);
});

hooks.get("/ut/a/:token", (c) =>
  c.html(
    unsubscribePage(
      "Meld deg av",
      "Du får ikke flere e-poster om dokumentene som venter. Har dere en konto, kommer varsler dere har bedt om fortsatt.",
      `<form method="post" style="margin-top:24px"><button style="background:#1f1d1a;color:#fbfaf7;border:0;padding:12px 20px;border-radius:8px;font-weight:600;font-size:15px;cursor:pointer">Meld meg av</button></form>`,
    ),
  ),
);

/** Ett klikk fra e-postprogrammet (List-Unsubscribe-Post) eller skjemaet over */
hooks.post("/ut/a/:token", async (c) => {
  const ok = await unsubscribe(c.env, c.req.param("token"));
  return c.html(
    ok ? unsubscribePage("Du er meldt av", "Du får ikke flere slike e-poster fra oss.") : unsubscribePage("Fant ikke lenken", "Lenken er ugyldig eller for gammel."),
    ok ? 200 : 404,
  );
});

/** Resend: levert, bounce og klage. Signert med RESEND_WEBHOOK_SECRET. */
hooks.post("/resend", async (c) => {
  const secret = c.env.RESEND_WEBHOOK_SECRET;
  if (!secret) throw new ApiError(503, "Webhooken er ikke satt opp");
  const raw = await c.req.text();
  const ok = await verifyResendSignature(
    secret,
    { id: c.req.header("svix-id"), timestamp: c.req.header("svix-timestamp"), signature: c.req.header("svix-signature") },
    raw,
  );
  if (!ok) throw new ApiError(401, "Ugyldig signatur");
  let event: Parameters<typeof handleResendEvent>[1];
  try {
    event = JSON.parse(raw);
  } catch {
    throw new ApiError(400, "Ugyldig JSON");
  }
  await handleResendEvent(c.env, event);
  return c.json({ ok: true });
});
