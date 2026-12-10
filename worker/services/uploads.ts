import type { Env } from "../env";
import { logActivity } from "../lib/activity";
import { all, insert } from "../lib/db";
import { guessMime, isIfc, processDocument } from "../lib/documents";
import { ApiError, badRequest } from "../lib/http";
import { newId, now } from "../lib/util";
import { DOCUMENT_KINDS } from "../../shared/types";
import type { Location } from "./portfolio";

export const MAX_UPLOAD = 95 * 1024 * 1024;

export interface UploadInput {
  orgId: string;
  file: File;
  /** Ferdig sjekket plassering i organisasjonen */
  loc: Location;
  componentId?: string | null;
  title?: string | null;
  kind?: string | null;
  ns3451?: string | null;
  tagIds?: string[];
  user: { id: string; name: string } | null;
  /** Satt når en leverandør legger inn dokumentet */
  supplier?: { id: string; name: string } | null;
  /** Vedlegg til en oppgave, f.eks. bilde fra en avviksmelding */
  taskId?: string | null;
  /** Lagres uten AI-lesing (bilder fra mobilen) */
  skipAi?: boolean;
  /** Står i aktivitetsloggen når brukeren ikke er innlogget */
  actorName?: string;
}

/** Legger filen i R2, lager dokumentet og starter lesingen. Returnerer id-en. */
export async function storeUpload(env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }, input: UploadInput): Promise<string> {
  const { file, orgId } = input;
  if (file.size === 0) throw badRequest("Filen er tom");
  if (file.size > MAX_UPLOAD) throw new ApiError(413, "Filen er for stor (maks 95 MB)");
  const filename = file.name.replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 180) || "fil";
  const kind = isIfc(filename) ? "ifc" : input.kind && input.kind in DOCUMENT_KINDS ? input.kind : "annet";
  const mime = guessMime(filename);
  const id = newId("doc");
  const key = `orgs/${orgId}/documents/${id}/${filename}`;

  // R2 krever kjent lengde på strømmer
  const { readable, writable } = new FixedLengthStream(file.size);
  const pipe = file.stream().pipeTo(writable);
  await env.FILES.put(key, readable, { httpMetadata: { contentType: mime } });
  await pipe;
  const t = now();
  await insert(env.DB, "documents", {
    id,
    org_id: orgId,
    ...input.loc,
    component_id: input.componentId ?? null,
    title: (input.title ?? filename.replace(/\.[^.]+$/, "")).slice(0, 200),
    filename,
    mime,
    size: file.size,
    r2_key: key,
    kind,
    ns3451: input.ns3451 ?? null,
    status: input.skipAi ? "stored" : "processing",
    uploaded_by: input.user?.id ?? null,
    supplier_id: input.supplier?.id ?? null,
    task_id: input.taskId ?? null,
    created_at: t,
    updated_at: t,
  }).run();

  const tagIds = (input.tagIds ?? []).slice(0, 20);
  if (tagIds.length) {
    const known = await all<{ id: string }>(env.DB, `SELECT id FROM document_tags WHERE org_id = ? AND id IN (SELECT value FROM json_each(?))`, orgId, JSON.stringify(tagIds));
    if (known.length) {
      await env.DB.batch(
        known.map((tag) => env.DB.prepare(`INSERT OR IGNORE INTO document_tag_links (document_id, tag_id, org_id, source, created_at) VALUES (?, ?, ?, 'user', ?)`).bind(id, tag.id, orgId, t)),
      );
    }
  }

  if (!input.skipAi) ctx.waitUntil(processDocument(env, id));
  // Vedlegg til en oppgave logges sammen med oppgaven
  if (input.taskId) return id;
  const user = input.user;
  await logActivity(env, {
    orgId,
    actor: user
      ? { type: "user", id: user.id, name: input.supplier ? `${user.name} (${input.supplier.name})` : user.name }
      : { type: "system", name: input.actorName ?? "Ukjent" },
    action: input.supplier ? "document.supplier_uploaded" : "document.uploaded",
    entityType: "document",
    entityId: id,
    summary: input.supplier ? `${input.supplier.name} la inn ${filename}` : `Lastet opp ${filename}`,
  });
  return id;
}
