import type { ModelContext } from "@shared/ifc";
import type { FocusView } from "@shared/types";

/** Ta med det valgte stedet mellom byggfanen og full visning. */
export function viewParams(elementId?: number, storey?: string) {
  if (elementId) return `element=${elementId}`;
  return storey ? `etasje=${encodeURIComponent(storey)}` : "";
}

export type RoomTone = "room" | "linked" | "attention" | "overdue";
export interface ElementInfo {
  storeyId: number | null;
  hasShape: boolean;
  express_id: number;
  guid: string | null;
  ifc_type: string;
  name: string | null;
  storey: string | null;
  props?: Record<string, unknown>;
}

export type Storey = { id: number; name: string; guid: string; elevation: number };
type Room = ModelContext["rooms"][number];
type Part = ModelContext["parts"][number];
type Equipment = ModelContext["components"][number];
export type Work = Pick<ModelContext, "components" | "tasks" | "documents" | "pages">;
export type Site = { floor?: ModelContext["floors"][number]; room?: Room; part?: Part; component?: Equipment };
export type Item = ElementInfo & Site & { label: string; search: string; space: boolean };
export type Layer = "all" | "tasks" | "service" | "pages" | "documents" | "components";

const kinds: Record<string, string> = {
  IFCSPACE: "Rom",
  IFCSLAB: "Dekke",
  IFCWALL: "Vegg",
  IFCWALLSTANDARDCASE: "Vegg",
  IFCWINDOW: "Vindu",
  IFCDOOR: "Dør",
  IFCCOLUMN: "Søyle",
  IFCBEAM: "Bjelke",
  IFCROOF: "Tak",
  IFCSTAIR: "Trapp",
  IFCSTAIRFLIGHT: "Trappeløp",
  IFCRAILING: "Rekkverk",
  IFCFOOTING: "Fundament",
  IFCFURNISHINGELEMENT: "Innredning",
  IFCFURNITURE: "Møbel",
  IFCCOVERING: "Kledning",
  IFCAIRTERMINAL: "Luftventil",
  IFCUNITARYEQUIPMENT: "Teknisk utstyr",
  IFCTRANSPORTELEMENT: "Heis og transport",
  IFCDUCTSEGMENT: "Kanal",
  IFCDUCTFITTING: "Kanaldel",
  IFCPIPESEGMENT: "Rør",
  IFCPIPEFITTING: "Rørdel",
  IFCFLOWTERMINAL: "Uttak",
  IFCVALVE: "Ventil",
  IFCPUMP: "Pumpe",
  IFCLIGHTFIXTURE: "Belysning",
  IFCBUILDINGELEMENTPROXY: "Bygningsdel",
  IFCCURTAINWALL: "Fasade",
  IFCOPENINGELEMENT: "Åpning",
};
export const typeLabel = (type: string) => kinds[type.toUpperCase()] ?? type.replace(/^ifc/i, "");
export const normalize = (value: unknown) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("nb");

function unique<T>(rows: T[], key: (row: T) => string | null | undefined) {
  const index = new Map<string, T | undefined>();
  for (const row of rows) {
    const k = key(row);
    if (k) index.set(k, index.has(k) ? undefined : row);
  }
  return index;
}

export function connectModel(elements: ElementInfo[], storeys: Storey[], data?: ModelContext) {
  const floors = data?.floors ?? [];
  const floorGuid = unique(floors, (f) => f.ifc_guid);
  const floorName = unique(floors, (f) => normalize(f.name));
  const storeyName = unique(storeys, (s) => normalize(s.name));
  const byStorey = new Map(
    storeys.map((s) => {
      const named = storeyName.get(normalize(s.name)) && floorName.get(normalize(s.name));
      return [s.id, floorGuid.get(s.guid) ?? (named?.ifc_guid ? undefined : named)];
    }),
  );
  const rooms = data?.rooms ?? [];
  const roomGuid = unique(rooms, (r) => r.ifc_guid);
  const numbered = (floor: string | number, value: unknown) => (normalize(value) ? `${floor}:${normalize(value)}` : null);
  const roomNumber = unique(rooms, (r) => numbered(r.floor_id, r.number));
  const spaces = elements.filter((e) => e.ifc_type.toUpperCase() === "IFCSPACE");
  const spaceNumber = unique(spaces, (e) => numbered(e.storeyId ?? "", e.name));
  const parts = data?.parts ?? [];
  const partGuid = unique(parts, (p) => p.ifc_guid);
  const partId = unique(parts, (p) => p.id);
  const equipment = data?.components ?? [];
  const byGuid = unique(equipment, (c) => c.ifc_guid);
  const byTfm = unique(equipment, (c) => normalize(c.tfm));
  const byTag = unique(elements, (e) => normalize(e.props?.Tag));
  const items: Item[] = elements.map((e) => {
    const guid = e.guid ?? "";
    const space = e.ifc_type.toUpperCase() === "IFCSPACE";
    const floor = byStorey.get(e.storeyId ?? -1);
    const section = space ? partGuid.get(guid) : undefined;
    // Forhåndsvis kun entydige treff i registeret. Ingen koblinger skrives ved åpning.
    const candidate = space && floor && !section && spaceNumber.get(numbered(e.storeyId!, e.name) ?? "") ? roomNumber.get(numbered(floor.id, e.name) ?? "") : undefined;
    const room = space ? (roomGuid.get(guid) ?? (candidate?.ifc_guid ? undefined : candidate)) : undefined;
    const tag = normalize(e.props?.Tag);
    const tagged = byTag.get(tag) && byTfm.get(tag);
    const component = !space ? (byGuid.get(guid) ?? (tagged?.ifc_guid || (tagged?.floor_id && tagged.floor_id !== floor?.id) ? undefined : tagged)) : undefined;
    const part = section ?? partId.get(room?.part_id ?? component?.part_id ?? "");
    const name = space ? [e.name, e.props?.LongName].filter(Boolean).join(" ") : e.name;
    const label = name || component?.name || `${typeLabel(e.ifc_type)} #${e.express_id}`;
    const search = normalize(
      [label, e.storey, typeLabel(e.ifc_type), e.ifc_type, guid, `#${e.express_id}`, room?.name, part?.name, component?.name, component?.tfm, ...Object.values(e.props ?? {})].join(
        " ",
      ),
    );
    return { ...e, label, search, space, floor, room, component, part };
  });
  const roomShape = unique(items, (i) => i.room?.id);
  const partShape = unique(
    items.filter((i) => i.space && !i.room),
    (i) => i.part?.id,
  );
  const componentShape = unique(items, (i) => i.component?.id);
  const componentById = unique(equipment, (c) => c.id);
  const floorShape = unique(storeys, (s) => byStorey.get(s.id)?.id);
  // En oppgave eller et dokument kan være plassert bare på komponenten.
  type Location = { room_id: string | null; part_id: string | null; floor_id: string | null; component_id?: string | null };
  const target = (row: Location, component?: Equipment) => {
    const c = component ?? componentById.get(row.component_id ?? "");
    const exact = componentShape.get(c?.id ?? "");
    const room = roomShape.get(row.room_id ?? c?.room_id ?? "");
    const section = partShape.get(row.part_id ?? c?.part_id ?? "");
    const item = [exact, room, section].find((el) => el?.hasShape) ?? exact ?? room ?? section;
    const floor = floorShape.get(row.floor_id ?? c?.floor_id ?? "");
    return { item, floor };
  };
  const empty = (): Work => ({ components: [], tasks: [], documents: [], pages: [] });
  const groups = new Map<string, Work>();
  const group = (id: string) => {
    if (!groups.has(id)) groups.set(id, empty());
    return groups.get(id)!;
  };
  const add = (row: Location, push: (w: Work) => void, component?: Equipment) => {
    const c = component ?? componentById.get(row.component_id ?? "");
    const r = row.room_id ?? c?.room_id;
    const f = row.floor_id ?? c?.floor_id ?? (r ? roomShape.get(r)?.floor?.id : null);
    const p = row.part_id ?? c?.part_id ?? (r ? roomShape.get(r)?.room?.part_id : null);
    for (const key of [f, r, p, c?.id]) if (key) push(group(key));
  };
  for (const c of equipment) add(c, (w) => w.components.push(c), c);
  for (const t of data?.tasks ?? []) add(t, (w) => w.tasks.push(t));
  for (const d of data?.documents ?? []) add(d, (w) => w.documents.push(d));
  for (const a of data?.pages ?? []) add(a, (w) => w.pages.push(a));
  const work = (site: Site) => {
    const id = site.component?.id ?? site.room?.id ?? site.part?.id ?? site.floor?.id;
    return id ? (groups.get(id) ?? empty()) : (data ?? empty());
  };
  return { items, byStorey, work, target, byId: new Map(items.map((item) => [item.express_id, item])) };
}

export type Model = ReturnType<typeof connectModel>;

export function serviceDue(c: Equipment, today: string) {
  return Boolean(c.next_service_at && c.next_service_at <= today);
}

/** Bare det aktive arbeidslaget har én type FDV-rad. Modellens express-ID-er hører til i BIM-fokuset. */
export function workView(work: Work, layer: Layer, today: string): FocusView | undefined {
  if (layer === "all") return undefined;
  const rows = layer === "service" ? work.components.filter((c) => serviceDue(c, today)) : work[layer];
  return {
    kind: layer === "pages" ? "artifacts" : layer === "service" ? "components" : layer,
    filters: {
      layer,
      ...(layer === "tasks" && { status: "open" }),
      ...(layer === "service" && { service_due_before: today }),
    },
    summary: layer === "service" ? ["Service i dag og på overtid"] : layer === "tasks" ? ["Åpne"] : [],
    count: rows.length,
    rowIds: rows.map((row) => row.id),
  };
}

export function roomTone(item: Item, work: Work, today: string): RoomTone {
  if (!item.room && !item.part && !item.component) return "room";
  if (work.tasks.some((t) => t.priority === "critical" || (t.due_date && t.due_date < today)) || work.components.some((c) => c.next_service_at && c.next_service_at < today))
    return "overdue";
  if (work.tasks.length || work.components.some((c) => serviceDue(c, today))) return "attention";
  return "linked";
}
