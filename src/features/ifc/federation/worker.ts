/// <reference lib="webworker" />
import * as WebIFC from "web-ifc";
import { convertIfc } from "./convert";
import { encodeView, gzip } from "./format";

/** Laster ned og konverterer én IFC-fil utenfor hovedtråden, så siden ikke fryser på store modeller. */
export type ConvertRequest = { url: string; size: number };
export type ConvertMessage =
  | { type: "progress"; text: string; fraction?: number }
  | { type: "done"; encoded: ArrayBuffer; packed: ArrayBuffer }
  | { type: "error"; message: string };

declare const self: DedicatedWorkerGlobalScope;
const post = (m: ConvertMessage, transfer: Transferable[] = []) => self.postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<ConvertRequest>) => {
  try {
    const { url, size } = e.data;
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok || !res.body) throw new Error(`Kunne ikke laste ned modellen (${res.status}).`);
    const total = Number(res.headers.get("content-length")) || size;
    const data = new Uint8Array(total);
    const reader = res.body.getReader();
    let received = 0;
    let chunks: Uint8Array[] | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!chunks && received + value.length <= data.length) data.set(value, received);
      else (chunks ??= [data.subarray(0, received)]).push(value);
      received += value.length;
      post({ type: "progress", text: "Laster ned IFC-filen", fraction: Math.min(1, received / Math.max(1, total)) * 0.6 });
    }
    let bytes = data.subarray(0, received);
    if (chunks) {
      bytes = new Uint8Array(received);
      let at = 0;
      for (const c of chunks) (bytes.set(c, at), (at += c.length));
    }

    const api = new WebIFC.IfcAPI();
    api.SetWasmPath("/wasm/", true);
    await api.Init(undefined, true);
    api.SetLogLevel(WebIFC.LogLevel.LOG_LEVEL_OFF);
    const view = await convertIfc(api, bytes, (stage, done, of) =>
      post({ type: "progress", text: stage, fraction: 0.6 + (stage === "Bygger geometri" && of ? (done! / of) * 0.3 : stage === "Leser egenskaper" ? 0.93 : 0.9) }),
    );
    api.Dispose();
    post({ type: "progress", text: "Pakker visningsfilen", fraction: 0.97 });
    const encoded = encodeView(view);
    const packed = await gzip(encoded);
    post({ type: "done", encoded: encoded.buffer as ArrayBuffer, packed: packed.buffer as ArrayBuffer }, [encoded.buffer as ArrayBuffer, packed.buffer as ArrayBuffer]);
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : "Kunne ikke konvertere modellen." });
  }
};
