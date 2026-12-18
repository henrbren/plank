/**
 * Kompakt visningsformat for én IFC-modell i samlet visning.
 *
 * IFC-filen konverteres én gang (i nettleseren) til geometri + en lett elementliste,
 * og lagres ved siden av dokumentet. Lik geometri (rørdeler, ventiler, armaturer …)
 * lagres bare én gang og plasseres med en matrise per forekomst.
 *
 * Binært oppsett: [u32 lengde][meta-JSON][utfylling til 4 byte] og deretter bufferne i
 * rekkefølgen i BUFFERS, hver med [u32 bytelengde][data][utfylling].
 */
export const VIEW_VERSION = 1;

export interface ViewStorey {
  id: number;
  name: string;
  guid: string;
  /** Kote i meter (IfcBuildingStorey.Elevation omregnet fra modellens lengdeenhet) */
  elevation: number | null;
}

export interface ViewMeta {
  version: number;
  schema: string;
  /** web-ifc sin koordineringsmatrise (kolonnevis 4×4) – flyttet modellen nær origo */
  coordination: number[];
  types: string[];
  storeys: ViewStorey[];
  systems: string[];
  elements: {
    id: number[];
    /** Indeks i types */
    type: number[];
    /** Klassen til typeobjektet (IfcPipeSegmentType …) som indeks i types, eller -1 */
    kind: number[];
    /** Indeks i storeys, eller -1 */
    storey: number[];
    /** Indeks i systems, eller -1 */
    system: number[];
    /** 1 når modellen sier IsExternal = true på elementet eller typen */
    external: number[];
    predefined: (string | null)[];
    /** ObjectType, f.eks. «ProvisionForVoid» */
    object: (string | null)[];
    /** Klassen til elementet en bygningsdel (IfcBuildingElementPart …) hører til, som indeks i types, eller -1 */
    host: number[];
    name: (string | null)[];
    guid: (string | null)[];
    tag: (string | null)[];
  };
  /** RGBA per farge */
  colors: number[];
}

export interface ViewBuffers {
  /** Startvertex per geometri (+1 på slutten) */
  geomVertex: Uint32Array;
  /** Startindeks per geometri (+1 på slutten) */
  geomIndex: Uint32Array;
  positions: Float32Array;
  /** Lokale indekser innen hver geometri */
  indices: Uint32Array;
  instGeom: Uint32Array;
  instElement: Uint32Array;
  instColor: Uint32Array;
  /** 12 tall per forekomst: de tre første radene i en affin matrise, radvis */
  instMatrix: Float32Array;
}

export interface ViewModel {
  meta: ViewMeta;
  buffers: ViewBuffers;
}

const BUFFERS = [
  ["geomVertex", Uint32Array],
  ["geomIndex", Uint32Array],
  ["positions", Float32Array],
  ["indices", Uint32Array],
  ["instGeom", Uint32Array],
  ["instElement", Uint32Array],
  ["instColor", Uint32Array],
  ["instMatrix", Float32Array],
] as const;

const pad4 = (n: number) => (n + 3) & ~3;

export function encodeView(view: ViewModel): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(view.meta));
  let size = 4 + pad4(json.byteLength);
  for (const [key] of BUFFERS) size += 4 + pad4(view.buffers[key].byteLength);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  let at = 0;
  dv.setUint32(at, json.byteLength, true);
  out.set(json, 4);
  at = 4 + pad4(json.byteLength);
  for (const [key] of BUFFERS) {
    const b = view.buffers[key];
    dv.setUint32(at, b.byteLength, true);
    out.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), at + 4);
    at += 4 + pad4(b.byteLength);
  }
  return out;
}

export function decodeView(data: ArrayBuffer): ViewModel {
  const dv = new DataView(data);
  const len = dv.getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, len))) as ViewMeta;
  if (meta.version !== VIEW_VERSION) throw new Error("Visningsfilen har et eldre format.");
  let at = 4 + pad4(len);
  const buffers = {} as Record<string, unknown>;
  for (const [key, Kind] of BUFFERS) {
    const bytes = dv.getUint32(at, true);
    buffers[key] = new Kind(data, at + 4, bytes / Kind.BYTES_PER_ELEMENT);
    at += 4 + pad4(bytes);
  }
  return { meta, buffers: buffers as unknown as ViewBuffers };
}

/** gzip via strømmer, så både nettleser og Worker kan bruke det */
export async function gzip(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(stream: ReadableStream<Uint8Array>): Promise<ArrayBuffer> {
  return new Response(stream.pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).arrayBuffer();
}
