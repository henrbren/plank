import type { Env } from "../env";
import { ApiError } from "./http";
import { inlineMime } from "./documents";

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** R2 kan ha både offset og suffix på samme objekt. Bruk feltet som faktisk er et tall. */
function byteSpan(size: number, range: R2Object["range"]): { status: 200 | 206; length: number; contentRange: string | null } {
  if (!range) return { status: 200, length: size, contentRange: null };
  if ("suffix" in range && finite(range.suffix) && !("offset" in range && finite(range.offset))) {
    const length = Math.min(Math.max(range.suffix, 0), size);
    const start = size - length;
    const end = Math.max(size - 1, 0);
    return { status: 206, length, contentRange: length === 0 ? `bytes */${size}` : `bytes ${start}-${end}/${size}` };
  }
  const start = "offset" in range && finite(range.offset) ? range.offset : 0;
  const length = "length" in range && finite(range.length) ? range.length : Math.max(size - start, 0);
  const end = length === 0 ? start : start + length - 1;
  return { status: 206, length, contentRange: `bytes ${start}-${end}/${size}` };
}

/**
 * Strømmer et dokument fra R2 med byte-intervall, slik PDF-viseren kan tegne første side uten å vente på hele filen.
 * Filer som ikke trygt kan vises i nettleseren lastes ned.
 */
export async function documentFileResponse(
  env: Env,
  request: Request,
  doc: { r2_key: string; filename: string; mime: string },
  opts: { download: boolean; cache: string },
): Promise<Response> {
  const incoming = request.headers;
  let obj: R2Object | R2ObjectBody | null;
  try {
    obj = await env.FILES.get(doc.r2_key, {
      onlyIf: incoming,
      ...(incoming.has("range") ? { range: incoming } : {}),
    });
  } catch (err) {
    if (incoming.has("range")) return new Response("Ugyldig del av filen", { status: 416, headers: { "Content-Range": "bytes */*" } });
    throw err;
  }
  if (!obj) throw new ApiError(404, "Filen finnes ikke i lagringen");

  const shown = opts.download ? null : inlineMime(doc.filename, doc.mime);
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    ETag: obj.httpEtag,
    "Cache-Control": opts.cache,
    "X-Content-Type-Options": "nosniff",
  });
  const body = "body" in obj ? obj.body : null;
  if (!body) return new Response(null, { status: 304, headers });

  const span = byteSpan(obj.size, incoming.has("range") ? obj.range : undefined);
  // Tekstfiler lagres og leses som UTF-8; uten tegnsett gjetter nettleseren Latin-1 og æøå blir feil
  headers.set("Content-Type", shown === "text/plain" ? "text/plain; charset=utf-8" : (shown ?? "application/octet-stream"));
  headers.set("Content-Length", String(span.length));
  headers.set("Content-Disposition", `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`);
  if (span.contentRange) headers.set("Content-Range", span.contentRange);
  // Chrome sin PDF-visning fungerer ikke i sandkasse; PDF kan uansett ikke kjøre skript på vårt domene
  if (shown !== "application/pdf") headers.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
  if (request.method === "HEAD") return new Response(null, { status: span.status, headers });
  return new Response(body, { status: span.status, headers });
}
