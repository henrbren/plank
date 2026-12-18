import { IFC_VIEW_PART_BYTES, type Federation } from "@shared/ifc";
import { decodeView, gunzip, VIEW_VERSION, type ViewModel } from "./format";
import type { ConvertMessage } from "./worker";

export type FederationModel = Federation["models"][number];
export type LoadProgress = (text: string, fraction?: number) => void;

const headers = () => {
  const h: Record<string, string> = { "x-plank": "1" };
  const brand = document.documentElement.dataset.brand;
  if (brand) h["x-plank-brand"] = brand;
  return h;
};

/** Henter delene etter hverandre og pakker dem ut som én strøm */
async function download(orgId: string, model: FederationModel, progress: LoadProgress, signal: AbortSignal): Promise<ViewModel> {
  const view = model.view!;
  let part = 0;
  let received = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          if (part >= view.parts) return controller.close();
          const res = await fetch(`/api/orgs/${orgId}/ifc/views/${model.id}/${part}?v=${view.created_at}`, { credentials: "same-origin", signal });
          if (!res.ok || !res.body) throw new Error(`Kunne ikke hente visningsfilen (${res.status}).`);
          reader = res.body.getReader();
          part++;
        }
        const { done, value } = await reader.read();
        if (done) {
          reader = null;
          continue;
        }
        received += value.length;
        progress("Henter modellen", Math.min(1, received / Math.max(1, view.bytes)) * 0.9);
        return controller.enqueue(value);
      }
    },
  });
  const data = await gunzip(stream);
  progress("Bygger modellen", 0.95);
  return decodeView(data);
}

function convert(orgId: string, model: FederationModel, progress: LoadProgress, signal: AbortSignal) {
  return new Promise<{ encoded: ArrayBuffer; packed: ArrayBuffer }>((resolve, reject) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const stop = () => {
      worker.terminate();
      reject(new DOMException("Avbrutt", "AbortError"));
    };
    signal.addEventListener("abort", stop, { once: true });
    worker.onmessage = (e: MessageEvent<ConvertMessage>) => {
      const m = e.data;
      if (m.type === "progress") return progress(m.text, m.fraction);
      signal.removeEventListener("abort", stop);
      worker.terminate();
      if (m.type === "done") resolve(m);
      else reject(new Error(m.message));
    };
    worker.onerror = (e) => {
      signal.removeEventListener("abort", stop);
      worker.terminate();
      reject(new Error(e.message || "Konverteringen stoppet."));
    };
    worker.postMessage({ url: `/api/orgs/${orgId}/documents/${model.id}/file`, size: model.size });
  });
}

/** Lagrer visningsfilen så neste åpning bare henter den kompakte utgaven */
async function upload(orgId: string, docId: string, packed: ArrayBuffer) {
  const upload = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 16);
  const parts = Math.max(1, Math.ceil(packed.byteLength / IFC_VIEW_PART_BYTES));
  for (let i = 0; i < parts; i++) {
    const res = await fetch(`/api/orgs/${orgId}/ifc/views/${docId}/${i}?upload=${upload}`, {
      method: "PUT",
      headers: { ...headers(), "content-type": "application/octet-stream" },
      body: packed.slice(i * IFC_VIEW_PART_BYTES, (i + 1) * IFC_VIEW_PART_BYTES),
      credentials: "same-origin",
    });
    if (!res.ok) throw new Error(`Opplasting feilet (${res.status})`);
  }
  const res = await fetch(`/api/orgs/${orgId}/ifc/views/${docId}`, {
    method: "POST",
    headers: { ...headers(), "content-type": "application/json" },
    body: JSON.stringify({ version: VIEW_VERSION, upload, parts }),
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`Lagring feilet (${res.status})`);
}

/**
 * Visningsfilen hvis den finnes, ellers konvertering i en Web Worker.
 * Redaktører lagrer resultatet; lesere konverterer bare for seg selv.
 */
export async function loadModelView(orgId: string, model: FederationModel, opts: { canEdit: boolean; progress: LoadProgress; signal: AbortSignal }): Promise<{ view: ViewModel; converted: boolean }> {
  if (model.view?.version === VIEW_VERSION) {
    try {
      return { view: await download(orgId, model, opts.progress, opts.signal), converted: false };
    } catch (err) {
      if (opts.signal.aborted) throw err;
      console.warn("Visningsfilen kunne ikke brukes, konverterer på nytt", err);
    }
  }
  const { encoded, packed } = await convert(orgId, model, opts.progress, opts.signal);
  if (opts.canEdit) void upload(orgId, model.id, packed).catch((err) => console.warn("Kunne ikke lagre visningsfilen", err));
  return { view: decodeView(encoded), converted: true };
}
