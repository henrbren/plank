import * as WebIFC from "web-ifc";
import { VIEW_VERSION, type ViewMeta, type ViewModel } from "./format";

/** Voksende typet tabell uten å kopiere hele innholdet for hver ny bit */
class Grow<T extends Float32Array | Uint32Array> {
  private chunks: T[] = [];
  private current: T;
  private used = 0;
  length = 0;
  constructor(
    private Kind: { new (n: number): T },
    private size = 1 << 20,
  ) {
    this.current = new Kind(size);
  }
  push(...values: number[]) {
    for (const v of values) {
      if (this.used === this.current.length) this.flush();
      this.current[this.used++] = v;
    }
    this.length += values.length;
  }
  append(values: ArrayLike<number>, add = 0) {
    for (let i = 0; i < values.length; i++) {
      if (this.used === this.current.length) this.flush();
      this.current[this.used++] = values[i]! + add;
    }
    this.length += values.length;
  }
  private flush() {
    this.chunks.push(this.current);
    this.current = new this.Kind(this.size);
    this.used = 0;
  }
  done(): T {
    const out = new this.Kind(this.length);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    out.set(this.current.subarray(0, this.used) as T, at);
    return out;
  }
}

function text(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "object" && "value" in v) return text((v as { value: unknown }).value);
  if (typeof v === "string") {
    const s = v
      .replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_m, hex: string) => {
        let out = "";
        for (let i = 0; i < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
        return out;
      })
      .replace(/\\X\\([0-9A-F]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\S\\(.)/g, (_m, ch: string) => String.fromCharCode(ch.charCodeAt(0) + 128));
    return s.trim() || null;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return null;
}

const ref = (v: unknown): number | null => (v && typeof v === "object" && "value" in v && typeof (v as { value: unknown }).value === "number" ? (v as { value: number }).value : null);
const refs = (v: unknown): number[] => (Array.isArray(v) ? v.map(ref).filter((x): x is number => x != null) : []);

/**
 * Finner elementer og typer med IsExternal = true ved å lese STEP-teksten direkte.
 * Å slå opp hver egenskap via web-ifc tar for lang tid i store tekniske modeller.
 */
export function externalIds(data: Uint8Array): Set<number> {
  const src = new TextDecoder("latin1").decode(data);
  const props = new Set<number>();
  for (const m of src.matchAll(/#(\d+)\s*=\s*IFCPROPERTYSINGLEVALUE\s*\(\s*'IsExternal'\s*,[^;]*?IFCBOOLEAN\s*\(\s*\.T\.\s*\)/gi)) props.add(Number(m[1]));
  const out = new Set<number>();
  if (!props.size) return out;
  const psets = new Set<number>();
  const line = /#(\d+)\s*=\s*(IFC[A-Z0-9]+)\s*\(([^;]*)\)\s*;/g;
  const refsIn = (body: string) => [...body.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
  const candidates: [number, string, string][] = [];
  for (const m of src.matchAll(line)) {
    const name = m[2]!.toUpperCase();
    if (name === "IFCPROPERTYSET") {
      if (refsIn(m[3]!).some((r) => props.has(r))) psets.add(Number(m[1]));
    } else if (name === "IFCRELDEFINESBYPROPERTIES" || name.endsWith("TYPE") || name.endsWith("STYLE")) candidates.push([Number(m[1]), name, m[3]!]);
  }
  if (!psets.size) return out;
  for (const [id, name, body] of candidates) {
    const r = refsIn(body);
    if (!r.some((x) => psets.has(x))) continue;
    if (name === "IFCRELDEFINESBYPROPERTIES") for (const x of r) out.add(x);
    else out.add(id);
  }
  return out;
}

const SPATIAL = new Set([WebIFC.IFCPROJECT, WebIFC.IFCSITE, WebIFC.IFCBUILDING, WebIFC.IFCBUILDINGSTOREY, WebIFC.IFCSPACE]);

const PREFIX: Record<string, number> = { MILLI: 0.001, CENTI: 0.01, DECI: 0.1, KILO: 1000 };

/** Meter per lengdeenhet i modellen (mm-modeller gir 0.001) */
function lengthScale(api: WebIFC.IfcAPI, modelID: number): number {
  // Enheten prosjektet bruker. Filer kan ha flere lengdeenheter for andre formål.
  const projects = api.GetLineIDsWithType(modelID, WebIFC.IFCPROJECT);
  const project = projects.size() ? api.GetLine(modelID, projects.get(0)) : null;
  const assignment = ref(project?.UnitsInContext);
  let units = assignment != null ? refs(api.GetLine(modelID, assignment)?.Units) : [];
  if (!units.length) {
    const all = api.GetLineIDsWithType(modelID, WebIFC.IFCSIUNIT);
    units = Array.from({ length: all.size() }, (_, i) => all.get(i));
  }
  for (const id of units) {
    const u = api.GetLine(modelID, id);
    if (text(u?.UnitType) !== "LENGTHUNIT") continue;
    const type = api.GetLineType(modelID, id);
    if (type === WebIFC.IFCSIUNIT) return PREFIX[text(u?.Prefix) ?? ""] ?? 1;
    const name = text(u?.Name) ?? "";
    return /foot|feet/i.test(name) ? 0.3048 : /inch/i.test(name) ? 0.0254 : 1;
  }
  return 1;
}

export type Progress = (stage: string, done?: number, total?: number) => void;

/** Konverterer én IFC-fil til visningsformatet. Modellen lukkes igjen før retur. */
export async function convertIfc(api: WebIFC.IfcAPI, data: Uint8Array, progress: Progress = () => {}): Promise<ViewModel> {
  progress("Leser modellen");
  const modelID = api.OpenModel(data, { COORDINATE_TO_ORIGIN: true });
  if (modelID < 0) throw new Error("Kunne ikke lese IFC-filen.");
  try {
    const schema = api.GetModelSchema(modelID);
    const elementIndex = new Map<number, number>();
    const elementIds: number[] = [];
    const geomIndex = new Map<number, number>();
    const geomVertex = new Grow(Uint32Array, 1 << 16);
    const geomIdx = new Grow(Uint32Array, 1 << 16);
    const positions = new Grow(Float32Array, 1 << 22);
    const indices = new Grow(Uint32Array, 1 << 22);
    const instGeom = new Grow(Uint32Array, 1 << 16);
    const instElement = new Grow(Uint32Array, 1 << 16);
    const instColor = new Grow(Uint32Array, 1 << 16);
    const instMatrix = new Grow(Float32Array, 1 << 18);
    const colorIndex = new Map<string, number>();
    const colors: number[] = [];
    let vertexCount = 0;

    const color = (c: { x: number; y: number; z: number; w: number }, space: boolean) => {
      const rgba = space ? [0.62, 0.78, 0.74, 0.22] : [c.x, c.y, c.z, c.w];
      const key = rgba.map((v) => v.toFixed(3)).join(",");
      let i = colorIndex.get(key);
      if (i == null) {
        i = colors.length / 4;
        colors.push(...rgba.map((v) => Math.round(v * 1000) / 1000));
        colorIndex.set(key, i);
      }
      return i;
    };

    const onMesh = (flat: WebIFC.FlatMesh, space: boolean) => {
      const placed = flat.geometries as unknown as { size(): number; get(i: number): WebIFC.PlacedGeometry };
      if (!placed.size()) return;
      let el = elementIndex.get(flat.expressID);
      if (el == null) {
        el = elementIds.length;
        elementIds.push(flat.expressID);
        elementIndex.set(flat.expressID, el);
      }
      for (let i = 0; i < placed.size(); i++) {
        const pg = placed.get(i);
        let g = geomIndex.get(pg.geometryExpressID);
        if (g == null) {
          const geom = api.GetGeometry(modelID, pg.geometryExpressID) as unknown as {
            GetVertexData(): number;
            GetVertexDataSize(): number;
            GetIndexData(): number;
            GetIndexDataSize(): number;
            delete(): void;
          };
          const verts = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
          const index = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
          const n = verts.length / 6;
          if (!n || !index.length) {
            geom.delete();
            continue;
          }
          g = geomVertex.length;
          geomIndex.set(pg.geometryExpressID, g);
          geomVertex.push(vertexCount);
          geomIdx.push(indices.length);
          for (let v = 0; v < n; v++) positions.push(verts[v * 6]!, verts[v * 6 + 1]!, verts[v * 6 + 2]!);
          indices.append(index);
          vertexCount += n;
          geom.delete();
        }
        const m = pg.flatTransformation;
        instGeom.push(g);
        instElement.push(el);
        instColor.push(color(pg.color, space));
        instMatrix.push(m[0]!, m[4]!, m[8]!, m[12]!, m[1]!, m[5]!, m[9]!, m[13]!, m[2]!, m[6]!, m[10]!, m[14]!);
      }
    };

    progress("Bygger geometri");
    api.StreamAllMeshes(modelID, (flat, index, total) => {
      if (api.GetLineType(modelID, flat.expressID) === WebIFC.IFCOPENINGELEMENT) return;
      onMesh(flat, false);
      if (index % 500 === 0) progress("Bygger geometri", index, total);
    });
    api.StreamAllMeshesWithTypes(modelID, [WebIFC.IFCSPACE], (flat) => onMesh(flat, true));
    geomVertex.push(vertexCount);
    geomIdx.push(indices.length);
    const coordination = [...api.GetCoordinationMatrix(modelID)];

    progress("Leser etasjer og systemer");
    const types: string[] = [];
    const typeIndex = new Map<string, number>();
    const typeOf = (name: string) => {
      const key = name.toUpperCase();
      let i = typeIndex.get(key);
      if (i == null) {
        i = types.length;
        types.push(key);
        typeIndex.set(key, i);
      }
      return i;
    };
    const lineType = (id: number) => typeOf(api.GetNameFromTypeCode(api.GetLineType(modelID, id)) || "IFCPRODUCT");

    const scale = lengthScale(api, modelID);
    const storeys: ViewMeta["storeys"] = [];
    const storeyOf = new Map<number, number>();
    const addStorey = (id: number) => {
      const line = api.GetLine(modelID, id);
      const elevation = Number(text(line?.Elevation));
      storeys.push({
        id,
        name: text(line?.Name) ?? text(line?.LongName) ?? "Etasje",
        guid: text(line?.GlobalId) ?? "",
        elevation: Number.isFinite(elevation) ? Math.round(elevation * scale * 1000) / 1000 : null,
      });
      return storeys.length - 1;
    };
    type Node = { expressID: number; type: string; children: Node[] };
    const walk = (node: Node, storey: number) => {
      let current = storey;
      if (node.type.toUpperCase() === "IFCBUILDINGSTOREY") current = addStorey(node.expressID);
      else if (current >= 0) storeyOf.set(node.expressID, current);
      for (const c of node.children ?? []) walk(c, current);
    };
    try {
      walk((await api.properties.getSpatialStructure(modelID, false)) as unknown as Node, -1);
    } catch {
      /* faller tilbake på relasjonene under */
    }
    if (!storeys.length) {
      const ids = api.GetLineIDsWithType(modelID, WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE);
      for (let i = 0; i < ids.size(); i++) {
        const rel = api.GetLine(modelID, ids.get(i));
        const s = ref(rel?.RelatingStructure);
        if (s == null || api.GetLineType(modelID, s) !== WebIFC.IFCBUILDINGSTOREY) continue;
        let idx = storeys.findIndex((x) => x.id === s);
        if (idx < 0) idx = addStorey(s);
        for (const e of refs(rel?.RelatedElements)) storeyOf.set(e, idx);
      }
    }

    // Bygningsdeler (lag i vegger, glass i fasader …) får kategorien til elementet de er del av.
    const hostOf = new Map<number, number>();
    const aggregates = api.GetLineIDsWithType(modelID, WebIFC.IFCRELAGGREGATES);
    for (let i = 0; i < aggregates.size(); i++) {
      const rel = api.GetLine(modelID, aggregates.get(i));
      const whole = ref(rel?.RelatingObject);
      if (whole == null || SPATIAL.has(api.GetLineType(modelID, whole))) continue;
      for (const part of refs(rel?.RelatedObjects)) if (elementIndex.has(part)) hostOf.set(part, whole);
    }
    for (const [part, whole] of hostOf) if (!storeyOf.has(part) && storeyOf.has(whole)) storeyOf.set(part, storeyOf.get(whole)!);

    const kindOf = new Map<number, number>();
    const typeObjectOf = new Map<number, number>();
    const relTypes = api.GetLineIDsWithType(modelID, WebIFC.IFCRELDEFINESBYTYPE);
    for (let i = 0; i < relTypes.size(); i++) {
      const rel = api.GetLine(modelID, relTypes.get(i));
      const t = ref(rel?.RelatingType);
      if (t == null) continue;
      const kind = lineType(t);
      for (const o of refs(rel?.RelatedObjects)) {
        kindOf.set(o, kind);
        typeObjectOf.set(o, t);
      }
    }

    const systems: string[] = [];
    const systemIndex = new Map<string, number>();
    const systemOf = new Map<number, number>();
    const groups = api.GetLineIDsWithType(modelID, WebIFC.IFCRELASSIGNSTOGROUP);
    for (let i = 0; i < groups.size(); i++) {
      const rel = api.GetLine(modelID, groups.get(i));
      const g = ref(rel?.RelatingGroup);
      if (g == null || !/SYSTEM|CIRCUIT/i.test(api.GetNameFromTypeCode(api.GetLineType(modelID, g)) ?? "")) continue;
      const line = api.GetLine(modelID, g);
      const name = text(line?.Name) ?? text(line?.LongName) ?? text(line?.ObjectType);
      if (!name) continue;
      let s = systemIndex.get(name);
      if (s == null) {
        s = systems.length;
        systems.push(name);
        systemIndex.set(name, s);
      }
      for (const o of refs(rel?.RelatedObjects)) if (!systemOf.has(o)) systemOf.set(o, s);
    }

    progress("Leser egenskaper");
    const external = externalIds(data);
    const meta: ViewMeta = {
      version: VIEW_VERSION,
      schema,
      coordination,
      types,
      storeys,
      systems,
      elements: { id: [], type: [], kind: [], storey: [], system: [], external: [], predefined: [], object: [], host: [], name: [], guid: [], tag: [] },
      colors,
    };
    const e = meta.elements;
    const isExternal = (id: number) => {
      const typeObject = typeObjectOf.get(id);
      return external.has(id) || (typeObject != null && external.has(typeObject));
    };
    for (let i = 0; i < elementIds.length; i++) {
      const id = elementIds[i]!;
      const line = api.GetLine(modelID, id);
      const predefined = text(line?.PredefinedType);
      const host = hostOf.get(id);
      e.id.push(id);
      e.type.push(lineType(id));
      e.kind.push(kindOf.get(id) ?? (host != null ? (kindOf.get(host) ?? -1) : -1));
      e.storey.push(storeyOf.get(id) ?? -1);
      e.system.push(systemOf.get(id) ?? (host != null ? (systemOf.get(host) ?? -1) : -1));
      e.external.push(isExternal(id) || (host != null && isExternal(host)) ? 1 : 0);
      e.predefined.push(predefined && predefined !== "NOTDEFINED" && predefined !== "USERDEFINED" ? predefined : null);
      e.object.push(text(line?.ObjectType));
      e.host.push(host != null ? lineType(host) : -1);
      e.name.push(text(line?.Name));
      e.guid.push(text(line?.GlobalId));
      e.tag.push(text(line?.Tag));
      if (i % 2000 === 0) progress("Leser egenskaper", i, elementIds.length);
    }
    return {
      meta,
      buffers: {
        geomVertex: geomVertex.done(),
        geomIndex: geomIdx.done(),
        positions: positions.done(),
        indices: indices.done(),
        instGeom: instGeom.done(),
        instElement: instElement.done(),
        instColor: instColor.done(),
        instMatrix: instMatrix.done(),
      },
    };
  } finally {
    api.CloseModel(modelID);
  }
}
