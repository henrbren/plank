import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CATEGORIES, CATEGORY_INDEX, categoryAt, categoryOf, isRoof, mergeLevels, systemGroup, type CategoryId, type Level } from "./categories";
import type { ViewMeta, ViewModel } from "./format";

/**
 * Samlet visning av flere IFC-modeller (arkitekt, VVS, elektro …) i ett koordinatsystem.
 * Hver modell tegnes med BatchedMesh: lik geometri lastes én gang, og elementer skjules og vises
 * uten å bygge noe på nytt. Det holder for flere hundre MB IFC med millioner av trekanter.
 */

export interface ElementRef {
  slot: number;
  element: number;
}

export interface Filter {
  hiddenModels: Set<string>;
  categories: Set<CategoryId>;
  /** null = alle systemer */
  systems: Set<number> | null;
  level: number | null;
  exterior: boolean;
  ghost: boolean;
}

export interface ElementDetails {
  modelId: string;
  modelTitle: string;
  expressID: number;
  type: string;
  kind: string | null;
  category: string;
  name: string | null;
  guid: string | null;
  tag: string | null;
  predefined: string | null;
  objectType: string | null;
  storey: string | null;
  system: string | null;
  external: boolean;
}

interface Slot {
  id: string;
  title: string;
  index: number;
  meta: ViewMeta;
  group: THREE.Group;
  /** 0 = ugjennomsiktig, 1 = gjennomsiktig */
  batches: (THREE.BatchedMesh | null)[];
  instBatch: Uint8Array;
  instId: Uint32Array;
  instColor: Uint32Array;
  instElement: Uint32Array;
  instVisible: Uint8Array;
  /** Forekomstene til hvert element (CSR) */
  elStart: Uint32Array;
  elInst: Uint32Array;
  category: Uint8Array;
  system: Int32Array;
  exterior: Uint8Array;
  level: Int32Array;
  /** Element per forekomst-id i hver batch */
  batchElement: Uint32Array[];
  ghost?: { mesh: THREE.BatchedMesh; inst: Int32Array; visible: Uint8Array };
  /** Avstand fra første modells nullpunkt i meter – store avstand betyr feil georeferanse */
  offset: number;
}

const HIGHLIGHT = new THREE.Color(0xd0682a);
const SPACE_CATEGORY = CATEGORY_INDEX.get("rom")!;

export class FederatedViewer {
  renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private aspect: number;
  private frame = 0;
  private resizeObserver: ResizeObserver;
  private raycaster = new THREE.Raycaster();
  private clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);
  private materials: THREE.Material[];
  private ghostMaterial: THREE.MeshLambertMaterial;
  private origin: THREE.Matrix4 | null = null;
  private selected: ElementRef | null = null;
  private filter: Filter | null = null;
  private disposed = false;
  slots: Slot[] = [];
  levels: Level[] = [];
  systems: string[] = [];
  private systemIndex = new Map<string, number>();
  /** Y i scenen = kote + elevationShift */
  elevationShift = 0;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.localClippingEnabled = true;
    container.appendChild(this.renderer.domElement);
    this.aspect = Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1);
    this.camera = new THREE.PerspectiveCamera(42, this.aspect, 0.05, 5000);
    this.camera.position.set(60, 45, 60);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener("change", () => this.render());

    this.scene.add(new THREE.HemisphereLight(0xfffcf5, 0xb4b7bd, 1.75));
    const sun = new THREE.DirectionalLight(0xfff8e9, 1.7);
    sun.position.set(-45, 80, 35);
    this.scene.add(sun);

    const planes = [this.clip];
    // Uten normaler i geometrien: flat skyggelegging regner dem ut i shaderen og halverer minnebruken.
    this.materials = [
      new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, side: THREE.DoubleSide, clippingPlanes: planes }),
      new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, side: THREE.DoubleSide, transparent: true, depthWrite: false, clippingPlanes: planes }),
    ];
    this.ghostMaterial = new THREE.MeshLambertMaterial({ color: 0x9aa0a8, flatShading: true, side: THREE.DoubleSide, transparent: true, opacity: 0.09, depthWrite: false, clippingPlanes: planes });

    this.resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (!w || !h) return;
      this.aspect = w / h;
      this.camera.aspect = this.aspect;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.render();
    });
    this.resizeObserver.observe(container);
  }

  render() {
    if (this.disposed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.disposed) this.renderer.render(this.scene, this.camera);
    });
  }

  /** Legger til én modell. Første modell bestemmer nullpunktet; de andre flyttes inn i det. */
  add(id: string, title: string, view: ViewModel): Slot {
    const { meta, buffers: b } = view;
    const coordination = new THREE.Matrix4().fromArray(meta.coordination);
    if (!this.origin) {
      this.origin = coordination.clone();
      this.elevationShift = coordination.elements[13]!;
    }
    const rel = this.origin.clone().multiply(coordination.clone().invert());
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    group.matrix.copy(rel);
    group.matrixWorldNeedsUpdate = true;
    const offset = new THREE.Vector3().setFromMatrixPosition(rel).length();

    const n = b.instGeom.length;
    const colors = meta.colors;
    const instBatch = new Uint8Array(n);
    const used = [new Map<number, number>(), new Map<number, number>()];
    const vertexCount = [0, 0];
    const indexCount = [0, 0];
    const instanceCount = [0, 0];
    for (let i = 0; i < n; i++) {
      const t = colors[b.instColor[i]! * 4 + 3]! < 0.99 ? 1 : 0;
      instBatch[i] = t;
      instanceCount[t]!++;
      const g = b.instGeom[i]!;
      if (used[t]!.has(g)) continue;
      used[t]!.set(g, -1);
      vertexCount[t]! += b.geomVertex[g + 1]! - b.geomVertex[g]!;
      indexCount[t]! += b.geomIndex[g + 1]! - b.geomIndex[g]!;
    }
    const geometryOf = (g: number) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(b.positions.subarray(b.geomVertex[g]! * 3, b.geomVertex[g + 1]! * 3), 3));
      geometry.setIndex(new THREE.BufferAttribute(b.indices.subarray(b.geomIndex[g]!, b.geomIndex[g + 1]!), 1));
      return geometry;
    };
    const batches = [0, 1].map((t) => {
      if (!instanceCount[t]) return null;
      const mesh = new THREE.BatchedMesh(instanceCount[t]!, vertexCount[t]!, indexCount[t]!, this.materials[t]);
      mesh.sortObjects = t === 1;
      for (const g of used[t]!.keys()) used[t]!.set(g, mesh.addGeometry(geometryOf(g)));
      group.add(mesh);
      return mesh;
    });
    const instId = new Uint32Array(n);
    const batchElement = [new Uint32Array(instanceCount[0]!), new Uint32Array(instanceCount[1]!)];
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    const rgba = new THREE.Vector4();
    for (let i = 0; i < n; i++) {
      const t = instBatch[i]!;
      const mesh = batches[t]!;
      const id = mesh.addInstance(used[t]!.get(b.instGeom[i]!)!);
      instId[i] = id;
      batchElement[t]![id] = b.instElement[i]!;
      const r = b.instMatrix.subarray(i * 12, i * 12 + 12);
      m.set(r[0]!, r[1]!, r[2]!, r[3]!, r[4]!, r[5]!, r[6]!, r[7]!, r[8]!, r[9]!, r[10]!, r[11]!, 0, 0, 0, 1);
      mesh.setMatrixAt(id, m);
      const c = b.instColor[i]! * 4;
      if (t === 1) mesh.setColorAt(id, rgba.set(colors[c]!, colors[c + 1]!, colors[c + 2]!, colors[c + 3]!));
      else mesh.setColorAt(id, color.setRGB(colors[c]!, colors[c + 1]!, colors[c + 2]!));
    }
    for (const mesh of batches) {
      mesh?.computeBoundingBox();
      mesh?.computeBoundingSphere();
    }

    const e = meta.elements;
    const count = e.id.length;
    const elStart = new Uint32Array(count + 1);
    for (let i = 0; i < n; i++) elStart[b.instElement[i]! + 1]!++;
    for (let i = 0; i < count; i++) elStart[i + 1]! += elStart[i]!;
    const fill = elStart.slice(0, count);
    const elInst = new Uint32Array(n);
    for (let i = 0; i < n; i++) elInst[fill[b.instElement[i]!]!++] = i;

    const category = new Uint8Array(count);
    const system = new Int32Array(count).fill(-1);
    const exterior = new Uint8Array(count);
    const systemOf = meta.systems.map((name) => {
      const key = systemGroup(name);
      if (!/[\p{L}\p{N}]/u.test(key)) return -1;
      let s = this.systemIndex.get(key);
      if (s == null) {
        s = this.systems.length;
        this.systems.push(key);
        this.systemIndex.set(key, s);
      }
      return s;
    });
    for (let i = 0; i < count; i++) {
      const facts = {
        type: meta.types[e.type[i]!]!,
        kind: e.kind[i]! >= 0 ? meta.types[e.kind[i]!] : null,
        host: e.host[i]! >= 0 ? meta.types[e.host[i]!] : null,
        predefined: e.predefined[i],
        object: e.object[i],
        name: e.name[i],
      };
      category[i] = CATEGORY_INDEX.get(categoryOf(facts))!;
      if (e.system[i]! >= 0) system[i] = systemOf[e.system[i]!] ?? -1;
      exterior[i] = e.external[i] ? 1 : isRoof(facts) ? 2 : 0;
    }

    this.scene.add(group);
    const slot: Slot = {
      id,
      title,
      index: this.slots.length,
      meta,
      group,
      batches,
      instBatch,
      instId,
      instColor: b.instColor.slice(),
      instElement: b.instElement.slice(),
      instVisible: new Uint8Array(n).fill(1),
      elStart,
      elInst,
      category,
      system,
      exterior,
      level: new Int32Array(count).fill(-1),
      batchElement,
      offset,
    };
    this.slots.push(slot);
    this.relevel();
    if (this.filter) this.apply(this.filter);
    else this.render();
    return slot;
  }

  /** Etasjene på tvers av alle lastede modeller */
  private relevel() {
    const used = this.slots.map((s) => {
      const seen = new Uint8Array(s.meta.storeys.length);
      for (const st of s.meta.elements.storey) if (st >= 0) seen[st] = 1;
      return seen;
    });
    this.levels = mergeLevels(
      this.slots.flatMap((s, si) => s.meta.storeys.flatMap((st, i) => (used[si]![i] ? [{ key: `${si}:${i}`, name: st.name, elevation: st.elevation }] : []))),
    );
    const byKey = new Map(this.levels.flatMap((l) => l.keys.map((k) => [k, l.id] as const)));
    for (const s of this.slots) {
      const storeyLevel = s.meta.storeys.map((_, i) => byKey.get(`${s.index}:${i}`) ?? -1);
      const storeys = s.meta.elements.storey;
      for (let i = 0; i < storeys.length; i++) s.level[i] = storeys[i]! >= 0 ? storeyLevel[storeys[i]!]! : -1;
    }
  }

  get hasExternal() {
    return this.slots.some((s) => s.meta.elements.external.some((x) => x === 1));
  }

  private shows(s: Slot, i: number, f: Filter, exteriorFlags: boolean) {
    const c = s.category[i]!;
    if (!f.categories.has(categoryAt(c).id)) return false;
    if (f.level != null && s.level[i] !== f.level) return false;
    if (f.systems && categoryAt(c).group === "teknikk" && !f.systems.has(s.system[i]!)) return false;
    if (f.exterior) {
      if (exteriorFlags) return s.exterior[i]! > 0;
      const id = categoryAt(c).id;
      return s.exterior[i]! > 0 || id === "vegger" || id === "vinduer" || id === "kledning";
    }
    return true;
  }

  /** Viser og skjuler elementer etter filteret. Bygger ingenting på nytt. */
  apply(f: Filter) {
    this.filter = f;
    const exteriorFlags = this.hasExternal;
    for (const s of this.slots) {
      const modelOn = !f.hiddenModels.has(s.id);
      const count = s.category.length;
      if (f.ghost && modelOn && !s.ghost) this.buildGhost(s);
      for (let el = 0; el < count; el++) {
        const on = modelOn && this.shows(s, el, f, exteriorFlags);
        const ghost = !on && f.ghost && modelOn && categoryAt(s.category[el]!).group === "bygg" && s.category[el] !== SPACE_CATEGORY && (f.level == null || s.level[el] === f.level);
        for (let k = s.elStart[el]!; k < s.elStart[el + 1]!; k++) {
          const i = s.elInst[k]!;
          const v = on ? 1 : 0;
          if (s.instVisible[i] !== v) {
            s.instVisible[i] = v;
            s.batches[s.instBatch[i]!]!.setVisibleAt(s.instId[i]!, on);
          }
          if (s.ghost) {
            const g = s.ghost.inst[i]!;
            const gv = ghost ? 1 : 0;
            if (g >= 0 && s.ghost.visible[i] !== gv) {
              s.ghost.visible[i] = gv;
              s.ghost.mesh.setVisibleAt(g, ghost);
            }
          }
        }
      }
    }
    this.render();
  }

  /** Svak utgave av bygningsdelene, så tekniske anlegg kan vises i sammenheng. Lages første gang den trengs. */
  private buildGhost(s: Slot) {
    const sources = s.batches;
    const pick: number[] = [];
    for (let i = 0; i < s.instBatch.length; i++) {
      const c = s.category[s.instElement[i]!]!;
      if (categoryAt(c).group === "bygg" && c !== SPACE_CATEGORY) pick.push(i);
    }
    const inst = new Int32Array(s.instBatch.length).fill(-1);
    const visible = new Uint8Array(s.instBatch.length);
    if (!pick.length) {
      s.ghost = { mesh: new THREE.BatchedMesh(1, 1, 1, this.ghostMaterial), inst, visible };
      return;
    }
    const geoms = new Map<string, number>();
    let vertices = 0;
    let indices = 0;
    for (const i of pick) {
      const src = sources[s.instBatch[i]!]!;
      const g = src.getGeometryIdAt(s.instId[i]!);
      const key = `${s.instBatch[i]}:${g}`;
      if (geoms.has(key)) continue;
      const range = src.getGeometryRangeAt(g)!;
      vertices += range.vertexCount;
      indices += range.indexCount;
      geoms.set(key, -1);
    }
    const mesh = new THREE.BatchedMesh(pick.length, vertices, indices, this.ghostMaterial);
    mesh.sortObjects = false;
    for (const key of geoms.keys()) {
      const [t, g] = key.split(":").map(Number) as [number, number];
      geoms.set(key, mesh.addGeometry(extract(sources[t]!, g)));
    }
    const m = new THREE.Matrix4();
    for (const i of pick) {
      const src = sources[s.instBatch[i]!]!;
      const id = mesh.addInstance(geoms.get(`${s.instBatch[i]}:${src.getGeometryIdAt(s.instId[i]!)}`)!);
      mesh.setMatrixAt(id, src.getMatrixAt(s.instId[i]!, m));
      mesh.setVisibleAt(id, false);
      inst[i] = id;
    }
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    s.group.add(mesh);
    s.ghost = { mesh, inst, visible };
  }

  /** Antall elementer per kategori og system i modellene og etasjen som vises */
  counts(f: Pick<Filter, "hiddenModels" | "level">) {
    const categories = new Map<CategoryId, number>();
    const systems = new Map<number, number>();
    for (const s of this.slots) {
      if (f.hiddenModels.has(s.id)) continue;
      for (let i = 0; i < s.category.length; i++) {
        if (f.level != null && s.level[i] !== f.level) continue;
        const id = categoryAt(s.category[i]!).id;
        categories.set(id, (categories.get(id) ?? 0) + 1);
        const sys = s.system[i]!;
        if (sys >= 0) systems.set(sys, (systems.get(sys) ?? 0) + 1);
      }
    }
    return { categories, systems };
  }

  select(ref: ElementRef | null) {
    if (this.selected) this.paint(this.selected, false);
    this.selected = ref;
    if (ref) this.paint(ref, true);
    this.render();
  }

  private paint(ref: ElementRef, on: boolean) {
    const s = this.slots[ref.slot];
    if (!s) return;
    const colors = s.meta.colors;
    const color = new THREE.Color();
    const rgba = new THREE.Vector4();
    for (let k = s.elStart[ref.element]!; k < s.elStart[ref.element + 1]!; k++) {
      const i = s.elInst[k]!;
      const mesh = s.batches[s.instBatch[i]!]!;
      const c = s.instColor[i]! * 4;
      if (s.instBatch[i] === 1) mesh.setColorAt(s.instId[i]!, on ? rgba.set(HIGHLIGHT.r, HIGHLIGHT.g, HIGHLIGHT.b, 0.85) : rgba.set(colors[c]!, colors[c + 1]!, colors[c + 2]!, colors[c + 3]!));
      else mesh.setColorAt(s.instId[i]!, on ? HIGHLIGHT : color.setRGB(colors[c]!, colors[c + 1]!, colors[c + 2]!));
    }
  }

  pick(clientX: number, clientY: number): ElementRef | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(mouse, this.camera);
    const targets = this.slots.flatMap((s) => s.batches.filter((b): b is THREE.BatchedMesh => !!b && s.group.visible));
    const hits = this.raycaster.intersectObjects(targets, false).filter((h) => this.clip.distanceToPoint(h.point) >= 0);
    // Rom er gjennomsiktige volumer – bare velg dem hvis ingenting annet er truffet
    const solid = hits.find((h) => (h.object as THREE.BatchedMesh).material === this.materials[0]) ?? hits[0];
    if (!solid || solid.batchId == null) return null;
    for (const s of this.slots) {
      const t = s.batches.indexOf(solid.object as THREE.BatchedMesh);
      if (t >= 0) return { slot: s.index, element: s.batchElement[t]![solid.batchId]! };
    }
    return null;
  }

  describe(ref: ElementRef): ElementDetails | null {
    const s = this.slots[ref.slot];
    if (!s) return null;
    const e = s.meta.elements;
    const i = ref.element;
    const storey = e.storey[i]! >= 0 ? s.meta.storeys[e.storey[i]!] : undefined;
    return {
      modelId: s.id,
      modelTitle: s.title,
      expressID: e.id[i]!,
      type: s.meta.types[e.type[i]!]!,
      kind: e.kind[i]! >= 0 ? s.meta.types[e.kind[i]!]! : null,
      category: categoryAt(s.category[i]!).label,
      name: e.name[i] ?? null,
      guid: e.guid[i] ?? null,
      tag: e.tag[i] ?? null,
      predefined: e.predefined[i] ?? null,
      objectType: e.object[i] ?? null,
      storey: storey?.name ?? null,
      system: e.system[i]! >= 0 ? s.meta.systems[e.system[i]!]! : null,
      external: e.external[i] === 1,
    };
  }

  /** Systemgruppen til elementet (indeks i systems), eller -1 */
  systemOf(ref: ElementRef) {
    return this.slots[ref.slot]?.system[ref.element] ?? -1;
  }

  /** Søk på navn, merke (TFM), type og GUID i alle lastede modeller */
  search(query: string, limit = 60): { ref: ElementRef; label: string; detail: string }[] {
    const words = query.toLocaleLowerCase("nb").split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const out: { ref: ElementRef; label: string; detail: string }[] = [];
    for (const s of this.slots) {
      const e = s.meta.elements;
      for (let i = 0; i < e.id.length && out.length < limit; i++) {
        const category = categoryAt(s.category[i]!).label;
        const hay = `${e.name[i] ?? ""} ${e.tag[i] ?? ""} ${e.object[i] ?? ""} ${e.guid[i] ?? ""} ${category} ${s.meta.types[e.type[i]!]} #${e.id[i]}`.toLocaleLowerCase("nb");
        if (!words.every((w) => hay.includes(w))) continue;
        const storey = e.storey[i]! >= 0 ? s.meta.storeys[e.storey[i]!]!.name : null;
        out.push({ ref: { slot: s.index, element: i }, label: e.name[i] || `${category} #${e.id[i]}`, detail: [category, storey, s.title].filter(Boolean).join(" · ") });
      }
    }
    return out;
  }

  /** Synlige forekomster, eller bare ett element */
  private box(ref?: ElementRef): THREE.Box3 {
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    const m = new THREE.Matrix4();
    if (ref) {
      const s = this.slots[ref.slot];
      if (!s) return box;
      for (let k = s.elStart[ref.element]!; k < s.elStart[ref.element + 1]!; k++) {
        const i = s.elInst[k]!;
        const mesh = s.batches[s.instBatch[i]!]!;
        mesh.getBoundingBoxAt(mesh.getGeometryIdAt(s.instId[i]!), tmp);
        box.union(tmp.applyMatrix4(mesh.getMatrixAt(s.instId[i]!, m).premultiply(s.group.matrix)));
      }
      return box;
    }
    // Robust mot enkeltobjekter langt unna (nullpunktsmarkører, tomtegrenser …): 2.–98. persentil av sentrene
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    const sphere = new THREE.Sphere();
    for (const s of this.slots) {
      if (!s.group.visible) continue;
      const step = Math.max(1, Math.floor(s.instVisible.length / 15000));
      for (let i = 0; i < s.instVisible.length; i += step) {
        if (!s.instVisible[i]) continue;
        const mesh = s.batches[s.instBatch[i]!]!;
        mesh.getBoundingSphereAt(mesh.getGeometryIdAt(s.instId[i]!), sphere);
        sphere.applyMatrix4(mesh.getMatrixAt(s.instId[i]!, m).premultiply(s.group.matrix));
        xs.push(sphere.center.x);
        ys.push(sphere.center.y);
        zs.push(sphere.center.z);
      }
    }
    if (!xs.length) return box;
    const q = (a: number[], p: number) => a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * p)))]!;
    for (const a of [xs, ys, zs]) a.sort((x, y) => x - y);
    box.set(new THREE.Vector3(q(xs, 0.02), q(ys, 0.02), q(zs, 0.02)), new THREE.Vector3(q(xs, 0.98), q(ys, 0.98), q(zs, 0.98)));
    return box.expandByScalar(1.5);
  }

  /** Høydeområdet (scene-Y) til det som vises, for snittet */
  heightRange(): { min: number; max: number } | null {
    const b = this.box();
    return b.isEmpty() ? null : { min: b.min.y, max: b.max.y };
  }

  setClip(y: number | null) {
    this.clip.constant = y ?? 1e6;
    this.render();
  }

  fit(ref?: ElementRef, from: "side" | "top" = "side") {
    const box = this.box(ref);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, ref ? 2 : 1);
    const dir = from === "top" ? new THREE.Vector3(0, 1, 0.0001) : new THREE.Vector3(0.62, ref ? 1.2 : 0.8, 1.2).normalize();
    const dist = (radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * (ref ? 1.3 : 1.05) / Math.min(1, this.aspect * 1.1);
    this.camera.near = Math.max(0.02, radius / 2000);
    this.camera.far = Math.max(2000, dist * 20);
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.controls.target.copy(center);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
  }

  zoom(factor: number) {
    const eye = this.camera.position.sub(this.controls.target);
    eye.setLength(THREE.MathUtils.clamp(eye.length() / factor, this.camera.near * 3, this.camera.far * 0.8)).add(this.controls.target);
    this.controls.update();
    this.render();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    for (const s of this.slots) {
      for (const b of s.batches) b?.dispose();
      s.ghost?.mesh.dispose();
    }
    for (const m of this.materials) m.dispose();
    this.ghostMaterial.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/** Kopierer én geometri ut av en BatchedMesh (til spøkelsesvisningen) */
function extract(mesh: THREE.BatchedMesh, geometryId: number): THREE.BufferGeometry {
  const range = mesh.getGeometryRangeAt(geometryId)!;
  const pos = mesh.geometry.attributes.position!.array as Float32Array;
  const idx = mesh.geometry.index!.array as Uint32Array | Uint16Array;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(pos.slice(range.vertexStart * 3, (range.vertexStart + range.vertexCount) * 3), 3));
  const local = new Uint32Array(range.indexCount);
  for (let i = 0; i < range.indexCount; i++) local[i] = idx[range.indexStart + i]! - range.vertexStart;
  geometry.setIndex(new THREE.BufferAttribute(local, 1));
  return geometry;
}

export { CATEGORIES };
