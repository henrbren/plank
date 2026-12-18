import type { ElementInfo, RoomTone } from "./model";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import * as WebIFC from "web-ifc";

/**
 * IFC-viewer: web-ifc (WASM) parser modellen i nettleseren, three.js tegner den.
 * Én mesh per IFC-element (sammenslått geometri) – godt nok for modeller opp til noen titalls tusen elementer.
 */

export interface StoreyInfo {
  expressID: number;
  guid: string;
  name: string;
  elevation: number | null;
  elementCount: number;
  spaces: {
    expressID: number;
    guid: string;
    name: string;
    long_name: string | null;
    area: number | null;
    /** Større rom i samme etasje som dette rommet ligger inni (leilighet, P-rom …), minste først */
    within: string[];
  }[];
}

/** Gulvflaten til et rom: oppovervendte trekanter projisert på planet (x, z) */
interface Footprint {
  tris: number[];
  area: number;
  /** Et punkt som sikkert ligger inni rommet (midten av den største trekanten) */
  px: number;
  pz: number;
}

export interface SelectedElement {
  expressID: number;
  type: string;
  name: string | null;
  guid: string | null;
  storey: string | null;
  storeyGuid: string | null;
  attributes: [string, string][];
  psets: { name: string; values: [string, string][] }[];
}

const SKIP_GEOMETRY = new Set([WebIFC.IFCSPACE, WebIFC.IFCOPENINGELEMENT]);

function val(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "object" && v !== null && "value" in v) return val((v as { value: unknown }).value);
  if (typeof v === "string") {
    try {
      // IFC-strenger kan være kodet (\X2\…\X0\)
      return decodeIfcString(v);
    } catch {
      return v;
    }
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return null;
}

function decodeIfcString(s: string): string {
  return s
    .replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_m, hex: string) => {
      let out = "";
      for (let i = 0; i < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      return out;
    })
    .replace(/\\X\\([0-9A-F]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\S\\(.)/g, (_m, ch: string) => String.fromCharCode(ch.charCodeAt(0) + 128));
}

export class IfcViewer {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private aspect: number;
  private plan = false;
  private flight = 0;
  private fitted?: { id?: number };
  private separated = false;
  private spacing = 0;
  private lifts = new Map<THREE.Mesh, number>();
  private pickable: THREE.Mesh[] = [];
  private labels: { node: HTMLElement; pos: THREE.Vector3; mesh: THREE.Mesh; width: number }[] = [];
  private controls: OrbitControls;
  private ifc = new WebIFC.IfcAPI();
  private modelID = -1;
  meshes = new Map<number, THREE.Mesh>();
  private storeyOfElement = new Map<number, number>();
  private storeyNames = new Map<number, { name: string; guid: string }>();
  private footprints = new Map<number, Footprint>();
  private materials = new Map<string, THREE.MeshLambertMaterial>();
  private highlightMat = new THREE.MeshLambertMaterial({ color: 0xd08a4f, emissive: 0x6a3410, depthTest: true });
  private roomMaterials = {
    room: new THREE.MeshBasicMaterial({ color: 0xded9cd, side: THREE.DoubleSide }),
    linked: new THREE.MeshBasicMaterial({ color: 0xa1c7bf, side: THREE.DoubleSide }),
    attention: new THREE.MeshBasicMaterial({ color: 0xeec375, side: THREE.DoubleSide }),
    overdue: new THREE.MeshBasicMaterial({ color: 0xe89376, side: THREE.DoubleSide }),
  };
  private outline = new THREE.LineBasicMaterial({ color: 0x554638, transparent: true, opacity: 0.28 });
  private raycaster = new THREE.Raycaster();
  private resizeObserver: ResizeObserver;
  private disposed = false;
  schema = "IFC";

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(this.renderer.domElement);

    this.aspect = Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1);
    this.camera = new THREE.PerspectiveCamera(42, this.aspect, 0.01, 5000);
    this.camera.position.set(30, 25, 30);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener("start", () => {
      this.fitted = undefined;
      this.endFlight();
      this.lift(this.separated ? 1 : 0);
    });
    this.controls.addEventListener("change", () => this.render());

    this.scene.add(new THREE.HemisphereLight(0xfffcf5, 0xb4b7bd, 1.65));
    const sun = new THREE.DirectionalLight(0xfff8e9, 1.9);
    sun.position.set(-45, 80, 35);
    this.scene.add(sun);

    this.resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (!w || !h) return;
      const resized = Math.abs(this.aspect - w / h) > 0.001;
      this.aspect = w / h;
      if (this.camera instanceof THREE.OrthographicCamera) {
        this.camera.right = this.camera.top * this.aspect;
        this.camera.left = -this.camera.right;
      } else this.camera.aspect = this.aspect;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      if (resized && this.fitted) this.fit(this.fitted.id, false);
      else this.render();
    });
    this.resizeObserver.observe(container);
  }

  render() {
    if (this.disposed) return;
    this.renderer.render(this.scene, this.camera);
    this.projectLabels();
  }

  private material(c: { x: number; y: number; z: number; w: number }) {
    const key = `${c.x.toFixed(3)}-${c.y.toFixed(3)}-${c.z.toFixed(3)}-${c.w.toFixed(2)}`;
    let m = this.materials.get(key);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color: new THREE.Color(c.x, c.y, c.z), transparent: c.w < 1, opacity: c.w, side: THREE.DoubleSide, depthWrite: c.w >= 1 });
      this.materials.set(key, m);
    }
    return m;
  }

  async load(data: Uint8Array, onProgress: (msg: string) => void) {
    onProgress("Starter IFC-motoren …");
    this.ifc.SetWasmPath("/wasm/", true);
    await this.ifc.Init(undefined, true);
    if (this.disposed) {
      this.ifc.Dispose();
      return;
    }
    this.ifc.SetLogLevel(WebIFC.LogLevel.LOG_LEVEL_OFF);
    onProgress("Leser modellen …");
    this.modelID = this.ifc.OpenModel(data, { COORDINATE_TO_ORIGIN: true });
    if (this.modelID < 0) throw new Error("Kunne ikke lese IFC-filen. Sjekk at den er en gyldig IFC-modell.");
    this.schema = this.ifc.GetModelSchema(this.modelID);

    onProgress("Bygger geometri …");
    let count = 0;
    const tmp = new THREE.Matrix4();
    this.ifc.StreamAllMeshes(this.modelID, (flat) => {
      const type = this.ifc.GetLineType(this.modelID, flat.expressID);
      if (SKIP_GEOMETRY.has(type)) return;
      const parts: THREE.BufferGeometry[] = [];
      let color: { x: number; y: number; z: number; w: number } | null = null;
      const placed = flat.geometries as unknown as { size(): number; get(i: number): WebIFC.PlacedGeometry };
      for (let i = 0; i < placed.size(); i++) {
        const pg = placed.get(i);
        const geom = this.ifc.GetGeometry(this.modelID, pg.geometryExpressID) as unknown as {
          GetVertexData(): number;
          GetVertexDataSize(): number;
          GetIndexData(): number;
          GetIndexDataSize(): number;
          delete(): void;
        };
        const verts = this.ifc.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
        const index = this.ifc.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
        const n = verts.length / 6;
        const pos = new Float32Array(n * 3);
        const nor = new Float32Array(n * 3);
        for (let v = 0; v < n; v++) {
          pos[v * 3] = verts[v * 6]!;
          pos[v * 3 + 1] = verts[v * 6 + 1]!;
          pos[v * 3 + 2] = verts[v * 6 + 2]!;
          nor[v * 3] = verts[v * 6 + 3]!;
          nor[v * 3 + 1] = verts[v * 6 + 4]!;
          nor[v * 3 + 2] = verts[v * 6 + 5]!;
        }
        const bg = new THREE.BufferGeometry();
        bg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        bg.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
        bg.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
        bg.applyMatrix4(tmp.fromArray(pg.flatTransformation));
        parts.push(bg);
        color ??= pg.color;
        geom.delete();
      }
      if (parts.length === 0) return;
      const merged = parts.length === 1 ? parts[0]! : mergeGeometries(parts);
      const mesh = new THREE.Mesh(merged, this.material(color ?? { x: 0.8, y: 0.8, z: 0.8, w: 1 }));
      mesh.userData.expressID = flat.expressID;
      mesh.userData.originalMaterial = mesh.material;
      this.meshes.set(flat.expressID, mesh);
      this.scene.add(mesh);
      if (++count % 500 === 0) onProgress(`Bygger geometri … ${count} elementer`);
    });

    onProgress("Leser romstruktur …");
    // StreamAllMeshes hopper over IfcSpace. Hent dem eksplisitt i samme koordinatsystem.
    this.ifc.StreamAllMeshesWithTypes(this.modelID, [WebIFC.IFCSPACE], (flat) => {
      this.readFootprint(flat.expressID, flat.geometries);
    });
    await this.buildSpatialIndex();
    if (this.disposed) return;
    if (!this.meshes.size && !this.storeyOfElement.size) throw new Error("Fant ingen elementer i denne IFC-filen.");
    // Behold en lett kontur på små modeller uten å doble tegnearbeidet på store bygg.
    if (this.meshes.size < 1200) {
      for (const mesh of this.meshes.values()) {
        if (mesh.geometry.attributes.position!.count > 3000) continue;
        const lines = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 28), this.outline);
        mesh.add(lines);
      }
    }
    onProgress("");
  }

  private readFootprint(expressID: number, placed: { size(): number; get(i: number): WebIFC.PlacedGeometry }) {
    const tris: number[] = [];
    let floorY = Infinity;
    let area = 0;
    let best = 0;
    let px = 0;
    let pz = 0;
    const m = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let i = 0; i < placed.size(); i++) {
      const pg = placed.get(i);
      const geom = this.ifc.GetGeometry(this.modelID, pg.geometryExpressID) as unknown as {
        GetVertexData(): number;
        GetVertexDataSize(): number;
        GetIndexData(): number;
        GetIndexDataSize(): number;
        delete(): void;
      };
      const verts = this.ifc.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
      const index = this.ifc.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
      m.fromArray(pg.flatTransformation);
      const at = (v: THREE.Vector3, k: number) => v.set(verts[k * 6]!, verts[k * 6 + 1]!, verts[k * 6 + 2]!).applyMatrix4(m);
      for (let t = 0; t + 2 < index.length; t += 3) {
        at(a, index[t]!);
        at(b, index[t + 1]!);
        at(c, index[t + 2]!);
        floorY = Math.min(floorY, a.y, b.y, c.y);
        const nx = (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y);
        const ny = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
        const nz = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        const len = Math.hypot(nx, ny, nz);
        // Bare gulvet/taket teller, og bare én av dem (de som peker opp)
        if (len === 0 || ny / len < 0.7) continue;
        const triArea = len / 2;
        tris.push(a.x, a.z, b.x, b.z, c.x, c.z);
        area += triArea;
        if (triArea > best) {
          best = triArea;
          px = (a.x + b.x + c.x) / 3;
          pz = (a.z + b.z + c.z) / 3;
        }
      }
      geom.delete();
    }
    if (!tris.length) return;
    this.footprints.set(expressID, { tris, area, px, pz });
    // Tynn, klikkbar flate rett over gulvet. Hele romvolum ville skjult innredningen.
    // Små rom ligger litt over større arealsoner, så man kan treffe rommet i en leilighet.
    const height = floorY + 0.08 + 0.025 / (1 + area / 50);
    const points = new Float32Array((tris.length / 2) * 3);
    for (let i = 0, j = 0; i < tris.length; i += 2) {
      points[j++] = tris[i]!;
      points[j++] = height;
      points[j++] = tris[i + 1]!;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, this.roomMaterials.room);
    mesh.userData.expressID = expressID;
    this.meshes.set(expressID, mesh);
    this.scene.add(mesh);
  }

  private async buildSpatialIndex() {
    type Node = { expressID: number; type: string; children: Node[] };
    const root = (await this.ifc.properties.getSpatialStructure(this.modelID, false)) as Node;
    if (this.disposed) return;
    const walk = (node: Node, storey: number | null) => {
      let current = storey;
      // web-ifc returnerer typenavn med blandet store/små bokstaver (f.eks. «IfcBuildingStorey»)
      const isStorey = node.type.toUpperCase() === "IFCBUILDINGSTOREY";
      if (isStorey) {
        current = node.expressID;
        const line = this.ifc.GetLine(this.modelID, node.expressID);
        this.storeyNames.set(node.expressID, { name: val(line?.Name) ?? val(line?.LongName) ?? "Etasje", guid: val(line?.GlobalId) ?? "" });
      }
      if (current != null && !isStorey) this.storeyOfElement.set(node.expressID, current);
      for (const c of node.children ?? []) walk(c, current);
    };
    walk(root, null);
  }

  /** Etasjer med rom (for import til Plank) */
  async getStoreys(): Promise<StoreyInfo[]> {
    const out: StoreyInfo[] = [];
    for (const [id, info] of this.storeyNames) {
      const line = this.ifc.GetLine(this.modelID, id);
      const elevation = Number(val(line?.Elevation) ?? NaN);
      const elements = [...this.storeyOfElement.entries()].filter(([, s]) => s === id).map(([e]) => e);
      const spaces: StoreyInfo["spaces"] = [];
      for (const e of elements) {
        if (this.ifc.GetLineType(this.modelID, e) !== WebIFC.IFCSPACE) continue;
        const sp = this.ifc.GetLine(this.modelID, e);
        spaces.push({ expressID: e, guid: val(sp?.GlobalId) ?? String(e), name: val(sp?.Name) ?? "Rom", long_name: val(sp?.LongName), area: await this.spaceArea(e), within: [] });
      }
      this.nestSpaces(spaces);
      out.push({ expressID: id, guid: info.guid, name: info.name, elevation: Number.isFinite(elevation) ? elevation : null, elementCount: elements.length, spaces });
    }
    return out.sort((a, b) => (a.elevation ?? 0) - (b.elevation ?? 0));
  }

  /** Finner hvilke rom som ligger inni større rom i samme etasje, f.eks. bad og soverom inni en leilighet */
  private nestSpaces(spaces: StoreyInfo["spaces"]) {
    const shaped = spaces.flatMap((s) => {
      const f = this.footprints.get(s.expressID);
      return f ? [{ s, f }] : [];
    });
    for (const inner of shaped) {
      const outer = shaped.filter((o) => o !== inner && o.f.area > inner.f.area * 1.02 && containsPoint(o.f.tris, inner.f.px, inner.f.pz)).sort((x, y) => x.f.area - y.f.area);
      inner.s.within = outer.slice(0, 8).map((o) => o.s.guid);
    }
  }

  private async spaceArea(id: number): Promise<number | null> {
    try {
      const sets = (await this.ifc.properties.getPropertySets(this.modelID, id, true)) as any[];
      let gross: number | null = null;
      for (const s of sets) {
        for (const q of [...(s?.Quantities ?? []), ...(s?.HasProperties ?? [])]) {
          const name = val(q?.Name) ?? "";
          const v = Number(val(q?.AreaValue) ?? val(q?.NominalValue));
          if (!Number.isFinite(v) || v <= 0) continue;
          if (/^NetFloorArea$/i.test(name)) return Math.round(v * 10) / 10;
          if (/GrossFloorArea|^Area$|Areal/i.test(name)) gross ??= Math.round(v * 10) / 10;
        }
      }
      return gross;
    } catch {
      return null;
    }
  }

  /** Elementindeks (for agentenes spørringer) */
  getElements(): ElementInfo[] {
    const out: ElementInfo[] = [];
    for (const id of new Set([...this.storeyOfElement.keys(), ...this.meshes.keys()])) {
      const storeyId = this.storeyOfElement.get(id) ?? null;
      const type = this.ifc.GetNameFromTypeCode(this.ifc.GetLineType(this.modelID, id));
      if (!type || type.toUpperCase() === "IFCBUILDINGSTOREY") continue;
      const line = this.ifc.GetLine(this.modelID, id);
      const props: Record<string, unknown> = {};
      const objectType = val(line?.ObjectType);
      const tag = val(line?.Tag);
      const longName = val(line?.LongName);
      const predefined = val(line?.PredefinedType);
      if (objectType) props.ObjectType = objectType;
      if (tag) props.Tag = tag;
      if (longName) props.LongName = longName;
      if (predefined && predefined !== "NOTDEFINED") props.PredefinedType = predefined;
      out.push({
        express_id: id,
        storeyId,
        hasShape: this.meshes.has(id),
        guid: val(line?.GlobalId),
        ifc_type: type,
        name: val(line?.Name),
        storey: storeyId == null ? null : (this.storeyNames.get(storeyId)?.name ?? null),
        props: Object.keys(props).length ? props : undefined,
      });
    }
    return out;
  }

  /** Etasjer sortert ovenfra og ned */
  getStoreyList() {
    return [...this.storeyNames.entries()]
      .map(([id, s]) => ({ id, name: s.name, guid: s.guid, elevation: Number(val(this.ifc.GetLine(this.modelID, id)?.Elevation)) || 0 }))
      .sort((a, b) => b.elevation - a.elevation);
  }

  /** Spre etasjene rundt byggets midtpunkt. IFC-koordinater og eksport er uendret. */
  separate(on: boolean) {
    if (on && !this.lifts.size) {
      const storeys = this.getStoreyList();
      const bounds = new THREE.Box3();
      for (const mesh of this.meshes.values()) bounds.expandByObject(mesh);
      const size = bounds.getSize(new THREE.Vector3());
      const gap = Math.max(size.x, size.z) * 0.36;
      const offsets = new Map(storeys.map((s, i) => [s.id, gap * ((storeys.length - 1) / 2 - i)]));
      for (const [id, mesh] of this.meshes) this.lifts.set(mesh, offsets.get(this.storeyOfElement.get(id) ?? -1) ?? 0);
    }
    this.separated = on;
  }

  private lift(value: number) {
    if (value === this.spacing) return;
    this.spacing = value;
    for (const [mesh, amount] of this.lifts) mesh.position.y = value * amount;
  }

  /** Endre ett samlet utsnitt. Etasje, type og utvalg kan aldri overstyre hverandre. */
  show(visible: Set<number>, selected: number | null, tones: Map<number, RoomTone>, plan: boolean) {
    if (plan !== this.plan) {
      this.endFlight();
      this.plan = plan;
      this.camera = plan ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 5000) : new THREE.PerspectiveCamera(42, this.aspect, 0.01, 5000);
      this.controls.object = this.camera;
      this.controls.enableRotate = !plan;
      this.controls.mouseButtons.LEFT = plan ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      this.controls.touches.ONE = plan ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    }
    this.pickable = [];
    for (const [id, mesh] of this.meshes) {
      mesh.visible = visible.has(id);
      if (!mesh.visible) continue;
      this.pickable.push(mesh);
      const tone = this.footprints.has(id) ? (tones.get(id) ?? "room") : null;
      mesh.material = selected === id ? this.highlightMat : tone ? this.roomMaterials[tone] : mesh.userData.originalMaterial;
    }
    this.render();
  }

  private endFlight = () => {
    cancelAnimationFrame(this.flight);
    this.flight = 0;
  };

  fit(id?: number, animate = true) {
    this.endFlight();
    this.fitted = { id };
    const startSpacing = this.spacing;
    const spacing = this.separated ? 1 : 0;
    this.lift(spacing);
    const mesh = id == null ? undefined : this.meshes.get(id);
    const box = new THREE.Box3();
    if (mesh?.visible) box.expandByObject(mesh);
    else for (const m of this.pickable) box.expandByObject(m);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, mesh ? 2 : 0.1);
    const camera = this.camera;
    camera.near = Math.max(0.005, radius / 4000);
    camera.far = Math.max(1000, radius * 100);
    if (camera instanceof THREE.OrthographicCamera) {
      const half = Math.max(size.z / 2, size.x / 2 / this.aspect, mesh ? 2 : 0.1) * (mesh ? 1.65 : 1.18);
      camera.top = half;
      camera.bottom = -half;
      camera.left = -half * this.aspect;
      camera.right = half * this.aspect;
      camera.zoom = 1;
      camera.position.copy(center).add(new THREE.Vector3(0, radius * 3, 0.00001));
      this.controls.target.copy(center);
    } else {
      // Tilpass til både bredde og høyde i kameraretningen, også i smale paneler.
      const dir = new THREE.Vector3(0.62, mesh ? 1.55 : this.separated ? 0.61 : 0.92, 1.2).normalize();
      const right = new THREE.Vector3().crossVectors(camera.up, dir).normalize();
      const up = new THREE.Vector3().crossVectors(dir, right);
      const slope = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      let dist = 0;
      for (const x of [-0.5, 0.5])
        for (const y of [-0.5, 0.5])
          for (const z of [-0.5, 0.5]) {
            const corner = new THREE.Vector3(x, y, z).multiply(size);
            const outer = Math.max(Math.abs(corner.dot(right)) / this.aspect, Math.abs(corner.dot(up)));
            dist = Math.max(dist, corner.dot(dir) + outer / slope);
          }
      dist = Math.max(dist, mesh ? 4 : 0.1) * (mesh ? 1.55 : 1.14);
      camera.far = Math.max(camera.far, dist * 20);
      const end = center.clone().addScaledVector(dir, dist);
      const start = camera.position.clone();
      const from = this.controls.target.clone();
      const duration = animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 380 : 0;
      const time = performance.now();
      const step = () => {
        const t = duration ? Math.min(1, (performance.now() - time) / duration) : 1;
        const k = t * t * (3 - 2 * t);
        this.lift(THREE.MathUtils.lerp(startSpacing, spacing, k));
        camera.position.lerpVectors(start, end, k);
        this.controls.target.lerpVectors(from, center, k);
        this.controls.update();
        this.flight = t < 1 ? requestAnimationFrame(step) : 0;
      };
      step();
    }
    camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
  }

  zoom(factor: number) {
    this.endFlight();
    this.fitted = undefined;
    this.lift(this.separated ? 1 : 0);
    if (this.camera instanceof THREE.OrthographicCamera) {
      this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * factor, 0.05, 200);
      this.camera.updateProjectionMatrix();
    } else {
      const eye = this.camera.position.sub(this.controls.target);
      eye.setLength(THREE.MathUtils.clamp(eye.length() / factor, this.camera.near * 3, this.camera.far * 0.8)).add(this.controls.target);
    }
    this.controls.update();
    this.render();
  }

  /** Flytt etikettene med kameraet uten React-oppdateringer for hvert bilde. */
  setLabels(root: HTMLElement | null) {
    this.labels = [];
    for (const node of root?.querySelectorAll<HTMLElement>("[data-pin]") ?? []) {
      const id = Number(node.dataset.pin);
      const mesh = this.meshes.get(id);
      if (!mesh) continue;
      const pos = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).sub(mesh.position);
      const footprint = this.footprints.get(id);
      if (footprint && !containsPoint(footprint.tris, pos.x, pos.z)) {
        pos.x = footprint.px;
        pos.z = footprint.pz;
      }
      this.labels.push({ node, pos, mesh, width: node.offsetWidth });
    }
    this.projectLabels();
  }

  private projectLabels() {
    if (!this.labels.length) return;
    const { clientWidth: w, clientHeight: h } = this.renderer.domElement;
    const used: { x: number; y: number; width: number }[] = [];
    const point = new THREE.Vector3();
    for (const { node, pos, mesh, width } of this.labels) {
      point.copy(pos).add(mesh.position).project(this.camera);
      const x = ((point.x + 1) * w) / 2;
      const y = ((1 - point.y) * h) / 2;
      const hide =
        Math.abs(point.z) > 1 ||
        x < width / 2 ||
        x > w - width / 2 ||
        y < 20 ||
        y > h - 18 ||
        used.some((other) => Math.abs(other.x - x) < (width + other.width) / 2 + 5 && Math.abs(other.y - y) < 32);
      node.style.visibility = hide ? "hidden" : "visible";
      if (!hide) {
        node.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px) translate(-50%,-50%)`;
        used.push({ x, y, width });
      }
    }
  }

  pick(clientX: number, clientY: number): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(mouse, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickable, false);
    return hits.length ? (hits[0]!.object.userData.expressID as number) : null;
  }

  async describe(expressID: number): Promise<SelectedElement> {
    const line = this.ifc.GetLine(this.modelID, expressID, false);
    const type = this.ifc.GetNameFromTypeCode(this.ifc.GetLineType(this.modelID, expressID));
    const attributes: [string, string][] = [];
    for (const key of ["ObjectType", "Tag", "Description", "LongName", "PredefinedType"]) {
      const v = val(line?.[key]);
      if (v) attributes.push([key, v]);
    }
    const psets: SelectedElement["psets"] = [];
    try {
      const sets = (await this.ifc.properties.getPropertySets(this.modelID, expressID, true, true)) as any[];
      for (const s of sets) {
        const values: [string, string][] = [];
        for (const p of [...(s?.HasProperties ?? []), ...(s?.Quantities ?? [])]) {
          const name = val(p?.Name);
          const v = val(p?.NominalValue) ?? val(p?.AreaValue) ?? val(p?.LengthValue) ?? val(p?.VolumeValue) ?? val(p?.CountValue) ?? val(p?.WeightValue);
          if (name && v != null) values.push([name, v]);
        }
        if (values.length) psets.push({ name: val(s?.Name) ?? "Egenskaper", values });
      }
    } catch {
      /* ignorer */
    }
    const storeyId = this.storeyOfElement.get(expressID);
    const storey = storeyId != null ? this.storeyNames.get(storeyId) : undefined;
    return { expressID, type, name: val(line?.Name), guid: val(line?.GlobalId), storey: storey?.name ?? null, storeyGuid: storey?.guid ?? null, attributes, psets };
  }

  dispose() {
    this.disposed = true;
    this.endFlight();
    this.labels = [];
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.scene.traverse((m) => {
      if (m instanceof THREE.Mesh || m instanceof THREE.LineSegments) m.geometry.dispose();
    });
    this.outline.dispose();
    this.highlightMat.dispose();
    for (const m of Object.values(this.roomMaterials)) m.dispose();
    for (const m of this.materials.values()) m.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    try {
      if (this.modelID >= 0) this.ifc.CloseModel(this.modelID);
      this.ifc.Dispose();
    } catch {
      /* ignorer */
    }
  }
}

/** Ligger punktet (x, z) i en av trekantene? tris er flate trekanter [ax, az, bx, bz, cx, cz, …] */
function containsPoint(tris: number[], x: number, z: number): boolean {
  for (let i = 0; i + 5 < tris.length; i += 6) {
    const [ax, az, bx, bz, cx, cz] = [tris[i]!, tris[i + 1]!, tris[i + 2]!, tris[i + 3]!, tris[i + 4]!, tris[i + 5]!];
    const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz);
    const d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz);
    const d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    const neg = d1 < 0 || d2 < 0 || d3 < 0;
    const pos = d1 > 0 || d2 > 0 || d3 > 0;
    if (!(neg && pos)) return true;
  }
  return false;
}

/** Slår sammen geometrier med samme attributter (posisjon, normal, indeks) */
function mergeGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let vertexCount = 0;
  let indexCount = 0;
  for (const p of parts) {
    vertexCount += p.attributes.position!.count;
    indexCount += p.index!.count;
  }
  const pos = new Float32Array(vertexCount * 3);
  const nor = new Float32Array(vertexCount * 3);
  const idx = new Uint32Array(indexCount);
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    pos.set(p.attributes.position!.array as Float32Array, vo * 3);
    nor.set(p.attributes.normal!.array as Float32Array, vo * 3);
    const src = p.index!.array as Uint32Array;
    for (let i = 0; i < src.length; i++) idx[io + i] = src[i]! + vo;
    vo += p.attributes.position!.count;
    io += src.length;
    p.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}
