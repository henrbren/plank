/** Hvordan elementene i samlet visning grupperes: kategorier, systemer og etasjer på tvers av fag. */

export type CategoryId =
  | "vegger"
  | "vinduer"
  | "dekker"
  | "kledning"
  | "baering"
  | "trapper"
  | "innredning"
  | "rom"
  | "ror"
  | "ventilasjon"
  | "vvs"
  | "isolasjon"
  | "elektro"
  | "utsparinger"
  | "annet";

export type CategoryGroup = "bygg" | "teknikk";

export const CATEGORIES: { id: CategoryId; label: string; group: CategoryGroup }[] = [
  { id: "vegger", label: "Vegger og fasader", group: "bygg" },
  { id: "vinduer", label: "Vinduer og dører", group: "bygg" },
  { id: "dekker", label: "Dekker og tak", group: "bygg" },
  { id: "kledning", label: "Kledning og himling", group: "bygg" },
  { id: "baering", label: "Bæresystem", group: "bygg" },
  { id: "trapper", label: "Trapper og rekkverk", group: "bygg" },
  { id: "innredning", label: "Innredning", group: "bygg" },
  { id: "rom", label: "Rom og soner", group: "bygg" },
  { id: "ror", label: "Rør", group: "teknikk" },
  { id: "ventilasjon", label: "Ventilasjon", group: "teknikk" },
  { id: "vvs", label: "VVS-utstyr", group: "teknikk" },
  { id: "isolasjon", label: "Isolasjon", group: "teknikk" },
  { id: "elektro", label: "Elektro", group: "teknikk" },
  { id: "utsparinger", label: "Utsparinger", group: "teknikk" },
  { id: "annet", label: "Annet", group: "bygg" },
];

export const CATEGORY_INDEX = new Map(CATEGORIES.map((c, i) => [c.id, i]));
export const categoryAt = (i: number) => CATEGORIES[i]!;

const byStem: Record<string, CategoryId> = {};
const add = (category: CategoryId, stems: string) => {
  for (const s of stems.split(/\s+/).filter(Boolean)) byStem[s] = category;
};
add("vegger", "WALL WALLSTANDARDCASE WALLELEMENTEDCASE CURTAINWALL");
add("vinduer", "WINDOW DOOR");
add("dekker", "SLAB ROOF");
add("kledning", "COVERING");
add("baering", "COLUMN BEAM FOOTING PILE MEMBER PLATE");
add("trapper", "STAIR STAIRFLIGHT RAMP RAMPFLIGHT RAILING");
add("innredning", "FURNISHINGELEMENT FURNITURE SYSTEMFURNITUREELEMENT");
add("rom", "SPACE");
add("ror", "PIPESEGMENT PIPEFITTING FLOWSEGMENT FLOWFITTING");
add("ventilasjon", "DUCTSEGMENT DUCTFITTING AIRTERMINAL AIRTERMINALBOX DUCTSILENCER DAMPER FAN AIRTOAIRHEATRECOVERY FILTER");
add(
  "vvs",
  "VALVE PUMP SANITARYTERMINAL WASTETERMINAL SPACEHEATER TANK BOILER HEATEXCHANGER FIRESUPPRESSIONTERMINAL FLOWMETER UNITARYEQUIPMENT CHILLER COIL HUMIDIFIER INTERCEPTOR STACKTERMINAL ENERGYCONVERSIONDEVICE FLOWTERMINAL FLOWCONTROLLER FLOWMOVINGDEVICE FLOWTREATMENTDEVICE FLOWSTORAGEDEVICE FLOWINSTRUMENT",
);
add(
  "elektro",
  "CABLESEGMENT CABLEFITTING CABLECARRIERSEGMENT CABLECARRIERFITTING LIGHTFIXTURE LAMP OUTLET SWITCHINGDEVICE ELECTRICAPPLIANCE ELECTRICDISTRIBUTIONBOARD ELECTRICDISTRIBUTIONPOINT PROTECTIVEDEVICE PROTECTIVEDEVICETRIPPINGUNIT JUNCTIONBOX SENSOR ALARM ACTUATOR CONTROLLER COMMUNICATIONSAPPLIANCE AUDIOVISUALAPPLIANCE ELECTRICFLOWSTORAGEDEVICE ELECTRICGENERATOR ELECTRICMOTOR TRANSFORMER MOTORCONNECTION ELECTRICTIMECONTROL SOLARDEVICE",
);

/** IFC2x3-klasser som bare sier «noe som fører strøm/væske» – typeobjektet forteller hva det er */
const GENERIC = new Set([
  "FLOWSEGMENT",
  "FLOWFITTING",
  "FLOWTERMINAL",
  "FLOWCONTROLLER",
  "FLOWMOVINGDEVICE",
  "FLOWTREATMENTDEVICE",
  "FLOWSTORAGEDEVICE",
  "ENERGYCONVERSIONDEVICE",
  "DISTRIBUTIONELEMENT",
  "DISTRIBUTIONFLOWELEMENT",
  "DISTRIBUTIONCONTROLELEMENT",
  "BUILDINGELEMENTPART",
  "BUILDINGELEMENTPROXY",
  "BUILDINGELEMENTCOMPONENT",
]);

const stem = (type: string | null | undefined) =>
  (type ?? "")
    .toUpperCase()
    .replace(/^IFC/, "")
    .replace(/(TYPE|STYLE)$/, "");

export interface ElementFacts {
  type: string;
  kind?: string | null;
  host?: string | null;
  predefined?: string | null;
  object?: string | null;
  name?: string | null;
}

export function categoryOf(e: ElementFacts): CategoryId {
  let s = stem(e.type);
  if (s === "BUILDINGELEMENTPROXY" && /provisionforvoid|utsparing|hulltaking/i.test(`${e.object ?? ""} ${e.name ?? ""}`)) return "utsparinger";
  if (GENERIC.has(s)) {
    const k = stem(e.kind);
    const h = stem(e.host);
    if (k && byStem[k]) s = k;
    else if (h && byStem[h]) s = h;
  }
  const category = byStem[s] ?? "annet";
  if (category === "kledning" && /INSULATION|WRAPPING/.test(e.predefined ?? "")) return "isolasjon";
  return category;
}

/** Tak er alltid en del av utsiden, selv om modellen ikke sier IsExternal */
export function isRoof(e: ElementFacts) {
  const s = stem(e.type);
  return s === "ROOF" || ((s === "SLAB" || s === "COVERING") && /ROOF/.test(e.predefined ?? "")) || s === "CURTAINWALL";
}

/** «320.001.01 Varme  Tur 60° 94 (2) (1)» og «… 28» er samme system i praksis */
export function systemGroup(name: string): string {
  return name
    .replace(/(\s*\(\d+\))+\s*$/, "")
    .replace(/[\s:#-]*\d+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface LevelInput {
  key: string;
  name: string;
  elevation: number | null;
}

export interface Level {
  id: number;
  label: string;
  elevation: number | null;
  keys: string[];
}

const cleanName = (n: string) =>
  n
    .replace(/[\s,–-]*\(?\bhus\s*\d+\w?\)?/gi, "")
    .replace(/\s+/g, " ")
    .trim() || n.trim();

/**
 * Slår sammen etasjer fra flere modeller etter kote. Arkitekt kaller etasjen «01», VVS «1. Etasje Hus 1»,
 * og hus i samme etasje kan ligge noen titalls centimeter forskjøvet. Sortert ovenfra og ned.
 */
export function mergeLevels(storeys: LevelInput[], tolerance = 0.6): Level[] {
  const withHeight = storeys.filter((s) => s.elevation != null).sort((a, b) => a.elevation! - b.elevation!);
  const groups: LevelInput[][] = [];
  for (const s of withHeight) {
    const last = groups.at(-1);
    if (last && s.elevation! - last[0]!.elevation! <= tolerance) last.push(s);
    else groups.push([s]);
  }
  const byName = new Map<string, LevelInput[]>();
  for (const s of storeys.filter((x) => x.elevation == null)) {
    const k = cleanName(s.name).toLocaleLowerCase("nb");
    byName.set(k, [...(byName.get(k) ?? []), s]);
  }
  const all = [...groups, ...byName.values()];
  const levels = all.map((g) => {
    const names: string[] = [];
    for (const s of g) {
      const n = cleanName(s.name);
      if (!names.some((x) => x.toLocaleLowerCase("nb") === n.toLocaleLowerCase("nb"))) names.push(n);
    }
    names.sort((a, b) => a.length - b.length);
    const label = names.length > 2 ? `${names.slice(0, 2).join(" / ")} …` : names.join(" / ");
    const elevation = g[0]!.elevation;
    return { label, elevation, keys: g.map((s) => s.key) };
  });
  levels.sort((a, b) => (b.elevation ?? -Infinity) - (a.elevation ?? -Infinity));
  return levels.map((l, id) => ({ id, ...l }));
}
