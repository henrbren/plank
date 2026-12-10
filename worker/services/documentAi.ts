import { z } from "zod";
import type { Env } from "../env";
import { logActivity, type ActivityInput } from "../lib/activity";
import { claudeConfigured } from "../lib/anthropic";
import { all, first } from "../lib/db";
import { aiReadable, drainDocumentQueue, orgsWithQueuedDocuments } from "../lib/documents";
import { ApiError, badRequest } from "../lib/http";
import { aiPause, aiPauseMessage, assertAiAvailable } from "../lib/usage";
import { freeDocumentsLeft } from "../lib/billing";
import { now } from "../lib/util";
import { assertCanEdit, scopeSql, sees } from "../lib/access";
import type { DocumentAiStatus } from "../../shared/types";

/** Melding i køen (deler kø med Boligmappa). Hver melding leser en stund og legger seg tilbake hvis det er mer igjen. */
export interface DocumentAiJob {
  kind: "documents_ai";
  orgId: string;
  steps: number;
}

const MAX_CHAIN = 300;
/** Tid per kjøring i køen. Venting på Claude teller ikke som CPU. */
const QUEUE_BUDGET_MS = 90_000;
/** Tid i forespørselen (waitUntil) når køen ikke finnes */
const REQUEST_BUDGET_MS = 25_000;
const MAX_IDS = 2000;

export const aiQueueSchema = z.object({
  /** Dokumentene som skal leses (også på nytt). Uten liste: alle som ikke er lest. */
  document_ids: z.array(z.string().max(64)).max(MAX_IDS).optional(),
});

export function isDocumentAiJob(body: unknown): body is DocumentAiJob {
  return Boolean(body && typeof body === "object" && (body as { kind?: unknown }).kind === "documents_ai" && typeof (body as { orgId?: unknown }).orgId === "string");
}

async function enqueue(env: Env, job: DocumentAiJob): Promise<boolean> {
  if (!env.BOLIGMAPPA_QUEUE) return false;
  try {
    await env.BOLIGMAPPA_QUEUE.send(job);
    return true;
  } catch (err) {
    console.error("Klarte ikke å legge AI-lesing i kø", err);
    return false;
  }
}

/** Starter lesingen: i køen hvis den finnes, ellers i forespørselen. Cron tar resten. */
/** Det vi trenger fra forespørselen: å la arbeid fortsette etter svaret */
export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

export async function kickDocumentQueue(env: Env, ctx: WaitUntil, orgId: string): Promise<void> {
  if (await enqueue(env, { kind: "documents_ai", orgId, steps: 0 })) return;
  ctx.waitUntil(drainDocumentQueue(env, orgId, REQUEST_BUDGET_MS).catch((err) => console.error("AI-lesing feilet", orgId, err)));
}

export async function runDocumentAiJob(env: Env, job: DocumentAiJob): Promise<void> {
  if (job.steps >= MAX_CHAIN) return;
  const more = await drainDocumentQueue(env, job.orgId, QUEUE_BUDGET_MS);
  if (more) await enqueue(env, { ...job, steps: job.steps + 1 });
}

/** Cron: fortsetter køer som har stoppet (uten kø-binding, eller etter en feil). */
export async function drainQueuedDocuments(env: Env): Promise<void> {
  const orgs = await orgsWithQueuedDocuments(env);
  const deadline = Date.now() + 120_000;
  for (const orgId of orgs) {
    const left = deadline - Date.now();
    if (left < 10_000) break;
    await drainDocumentQueue(env, orgId, Math.min(left, 45_000)).catch((err) => console.error("AI-lesing i cron feilet", orgId, err));
  }
}

/**
 * Legger dokumenter i AI-køen. Uten liste: alle brukeren ser som AI ikke har lest.
 * Dokumenter AI ikke kan lese (DWG, ZIP, IFC) hoppes over.
 */
export async function queueDocumentsForAi(
  env: Env,
  ctx: WaitUntil,
  orgId: string,
  input: z.infer<typeof aiQueueSchema>,
  actor: ActivityInput["actor"],
): Promise<{ queued: number; skipped: number }> {
  assertCanEdit();
  if (!claudeConfigured(env)) throw new ApiError(503, "AI er ikke satt opp på serveren");
  await assertAiAvailable(env, orgId);
  if ((await freeDocumentsLeft(env, orgId)) <= 0) throw new ApiError(402, "Dokumentene venter på abonnement. AI leser dem når abonnementet er startet.");
  const scope = scopeSql({ building: "d.building_id", property: "d.property_id" });
  const where = ["d.org_id = ?", "d.kind != 'ifc'", "d.ai_queued_at IS NULL", "d.status != 'processing'", scope.sql];
  const params: unknown[] = [orgId, ...scope.params];
  if (input.document_ids?.length) {
    where.push("d.id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify([...new Set(input.document_ids)]));
  } else {
    where.push("d.analyzed_at IS NULL", "d.extracted IS NULL", "d.summary IS NULL");
  }
  const rows = await all<{ id: string; filename: string; mime: string; property_id: string | null; building_id: string | null }>(
    env.DB,
    `SELECT d.id, d.filename, d.mime, d.property_id, d.building_id FROM documents d WHERE ${where.join(" AND ")} LIMIT ${MAX_IDS}`,
    ...params,
  );
  const ids = rows.filter((r) => sees(r) && aiReadable(r.filename, r.mime)).map((r) => r.id);
  for (const r of rows) assertCanEdit(r);
  const skipped = (input.document_ids?.length ?? rows.length) - ids.length;
  if (ids.length === 0) {
    if (input.document_ids?.length) throw badRequest("AI kan ikke lese disse filene, eller de leses allerede");
    return { queued: 0, skipped };
  }
  const t = now();
  // Litt ulik tid gir stabil rekkefølge i køen: nyeste først er ikke viktig, men samme rekkefølge som utvalget er.
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    await env.DB.prepare(`UPDATE documents SET ai_queued_at = ? WHERE org_id = ? AND id IN (SELECT value FROM json_each(?))`).bind(t + i, orgId, JSON.stringify(part)).run();
  }
  await logActivity(env, {
    orgId,
    actor,
    action: "document.ai_queued",
    entityType: ids.length === 1 ? "document" : undefined,
    entityId: ids.length === 1 ? ids[0] : undefined,
    summary: ids.length === 1 ? "Ba AI lese et dokument" : `Ba AI lese ${ids.length} dokumenter`,
  });
  await kickDocumentQueue(env, ctx, orgId);
  return { queued: ids.length, skipped };
}

/** Avbryter det som står i kø (ikke det som leses akkurat nå) */
export async function cancelDocumentQueue(env: Env, orgId: string): Promise<number> {
  assertCanEdit();
  const res = await env.DB.prepare(`UPDATE documents SET ai_queued_at = NULL WHERE org_id = ? AND ai_queued_at IS NOT NULL AND status != 'processing'`).bind(orgId).run();
  return res.meta?.changes ?? 0;
}

export async function documentAiStatus(env: Env, orgId: string): Promise<DocumentAiStatus> {
  const [counts, pause] = await Promise.all([
    first<{ queued: number; processing: number }>(
      env.DB,
      `SELECT SUM(CASE WHEN ai_queued_at IS NOT NULL AND status != 'processing' THEN 1 ELSE 0 END) AS queued,
              SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing
       FROM documents WHERE org_id = ? AND (ai_queued_at IS NOT NULL OR status = 'processing')`,
      orgId,
    ),
    aiPause(env, orgId),
  ]);
  return {
    configured: claudeConfigured(env),
    queued: Number(counts?.queued ?? 0),
    processing: Number(counts?.processing ?? 0),
    paused: pause ? aiPauseMessage(pause) : null,
  };
}

/**
 * Nettleseren spør om å fortsette når køen står stille (ingen kø-binding og forespørselen er ferdig).
 * Starter en ny runde bare hvis ingenting har skjedd det siste halve minuttet.
 */
export async function continueDocumentQueue(env: Env, ctx: WaitUntil, orgId: string): Promise<boolean> {
  const row = await first<{ queued: number; last: number | null }>(
    env.DB,
    `SELECT COUNT(*) AS queued, (SELECT MAX(updated_at) FROM documents WHERE org_id = ? AND status = 'processing') AS last
     FROM documents WHERE org_id = ? AND ai_queued_at IS NOT NULL`,
    orgId,
    orgId,
  );
  if (!row || row.queued === 0) return false;
  if (row.last && now() - row.last < 30_000) return false;
  await kickDocumentQueue(env, ctx, orgId);
  return true;
}
