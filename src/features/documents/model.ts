import type { CSSProperties } from "react";
import { DOCUMENT_KINDS, TAG_COLORS, type DocumentAiState, type DocumentAiStatus, type DocumentKind, type DocumentPlace, type DocumentRow, type DocumentTag, type TagColor } from "@shared/types";
import { useOrgQuery } from "@/lib/app";

// ─── Utvalg (det som er valgt i sidepanelet) ────────────────────────────────

export type Section =
  | { type: "all" }
  | { type: "recent" }
  | { type: "ai" }
  | { type: "untagged" }
  | { type: "loose" }
  | { type: "tag"; id: string }
  | { type: "property"; id: string }
  | { type: "building"; id: string }
  | { type: "supplier"; id: string }
  | { type: "kind"; kind: DocumentKind };

/** Leser ?vis=. Tåler de gamle lenkene (building:ID, property:ID, loose:loose). */
export function parseSection(vis: string | null | undefined): Section {
  const v = (vis ?? "").trim();
  if (!v || v === "all") return { type: "all" };
  if (v === "recent") return { type: "recent" };
  if (v === "ai") return { type: "ai" };
  if (v === "untagged") return { type: "untagged" };
  if (v === "loose" || v === "loose:loose") return { type: "loose" };
  const i = v.indexOf(":");
  const kind = i === -1 ? v : v.slice(0, i);
  const id = i === -1 ? "" : v.slice(i + 1);
  if (!id) return { type: "all" };
  if (kind === "tag") return { type: "tag", id };
  if (kind === "property") return { type: "property", id };
  if (kind === "building") return { type: "building", id };
  if (kind === "leverandor") return { type: "supplier", id };
  if (kind === "kind" && id in DOCUMENT_KINDS) return { type: "kind", kind: id as DocumentKind };
  return { type: "all" };
}

export function sectionKey(s: Section): string {
  switch (s.type) {
    case "all":
      return "";
    case "tag":
    case "property":
    case "building":
      return `${s.type}:${s.id}`;
    case "supplier":
      return `leverandor:${s.id}`;
    case "kind":
      return `kind:${s.kind}`;
    default:
      return s.type;
  }
}

export function sameSection(a: Section, b: Section): boolean {
  return sectionKey(a) === sectionKey(b);
}

const RECENT_MS = 30 * 24 * 3600 * 1000;

export interface Places {
  /** Bygg → eiendom */
  propertyOf: Map<string, string>;
}

export function placesOf(catalog: DocumentPlace[] | undefined): Places {
  const propertyOf = new Map<string, string>();
  for (const p of catalog ?? []) if (p.kind === "building" && p.property_id) propertyOf.set(p.id, p.property_id);
  return { propertyOf };
}

/** Hører dokumentet til utvalget? Et bygg viser også dokumentene som ligger på eiendommen uten bygg. */
export function inSection(row: DocumentRow, s: Section, places: Places, now = Date.now()): boolean {
  switch (s.type) {
    case "all":
      return true;
    case "recent":
      return now - row.created_at < RECENT_MS;
    case "ai":
      return needsAi(row.ai) || row.ai === "queued" || row.ai === "processing";
    case "untagged":
      return row.tag_ids.length === 0;
    case "loose":
      return !row.property_id && !row.building_id;
    case "tag":
      return row.tag_ids.includes(s.id);
    case "property":
      return row.property_id === s.id;
    case "building": {
      if (row.building_id === s.id) return true;
      const prop = places.propertyOf.get(s.id);
      return !row.building_id && Boolean(prop) && row.property_id === prop;
    }
    case "kind":
      return row.kind === s.kind;
    case "supplier":
      return row.supplier_id === s.id;
  }
}

// ─── AI ──────────────────────────────────────────────────────────────────────

/** Dokumenter brukeren kan be AI lese */
export function needsAi(state: DocumentAiState): boolean {
  return state === "todo" || state === "error";
}

export function aiBusy(state: DocumentAiState): boolean {
  return state === "queued" || state === "processing";
}

export const AI_LABEL: Record<DocumentAiState, string> = {
  done: "Lest av AI",
  todo: "Ikke lest av AI",
  queued: "I kø hos AI",
  processing: "AI leser nå",
  error: "AI-lesing feilet",
  unreadable: "Kan ikke leses",
  model: "BIM-modell",
  held: "Venter på abonnement",
};

// ─── Sortering ───────────────────────────────────────────────────────────────

export type SortKey = "new" | "old" | "name" | "kind" | "updated";

export const SORTS: { value: SortKey; label: string }[] = [
  { value: "new", label: "Nyeste først" },
  { value: "old", label: "Eldste først" },
  { value: "name", label: "Navn A–Å" },
  { value: "kind", label: "Type" },
  { value: "updated", label: "Sist endret" },
];

const collator = new Intl.Collator("nb", { numeric: true, sensitivity: "base" });

export function sortRows(rows: DocumentRow[], key: SortKey): DocumentRow[] {
  const out = [...rows];
  switch (key) {
    case "new":
      return out.sort((a, b) => b.created_at - a.created_at);
    case "old":
      return out.sort((a, b) => a.created_at - b.created_at);
    case "name":
      return out.sort((a, b) => collator.compare(a.title, b.title));
    case "kind":
      return out.sort((a, b) => collator.compare(DOCUMENT_KINDS[a.kind] ?? a.kind, DOCUMENT_KINDS[b.kind] ?? b.kind) || collator.compare(a.title, b.title));
    case "updated":
      return out.sort((a, b) => b.updated_at - a.updated_at);
  }
}

/** Treff på navn og det AI har lest ut. Innholdssøket (FTS) kommer i tillegg. */
export function matchesText(row: DocumentRow, needle: string): boolean {
  const n = needle.trim().toLocaleLowerCase("nb");
  if (!n) return true;
  const hay = [row.title, row.filename, row.summary, row.supplier, row.component, row.manufacturer, row.building_name, row.property_name, row.ns3451, DOCUMENT_KINDS[row.kind]]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase("nb");
  return n.split(/\s+/).every((part) => hay.includes(part));
}

// ─── Filtyper ────────────────────────────────────────────────────────────────

export interface FileType {
  label: string;
  hex: string;
  family: "pdf" | "word" | "sheet" | "image" | "text" | "model" | "drawing" | "archive" | "other";
}

export function fileTypeOf(filename: string, mime = ""): FileType {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf" || mime === "application/pdf") return { label: "PDF", hex: "#d1493a", family: "pdf" };
  if (["doc", "docx", "odt", "rtf"].includes(ext)) return { label: ext.toUpperCase(), hex: "#3b7dd8", family: "word" };
  if (["xls", "xlsx", "xlsm", "xlsb", "ods", "csv", "tsv", "numbers"].includes(ext)) return { label: ext.toUpperCase(), hex: "#3f9a5c", family: "sheet" };
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "svg"].includes(ext) || mime.startsWith("image/")) return { label: (ext || "bilde").toUpperCase(), hex: "#7c5cd6", family: "image" };
  if (ext === "ifc") return { label: "IFC", hex: "#2b9a96", family: "model" };
  if (["dwg", "dxf"].includes(ext)) return { label: ext.toUpperCase(), hex: "#d4a017", family: "drawing" };
  if (["zip", "rar", "7z"].includes(ext)) return { label: ext.toUpperCase(), hex: "#8a8175", family: "archive" };
  if (["txt", "md", "markdown", "json", "log", "xml", "html", "htm"].includes(ext)) return { label: ext.toUpperCase(), hex: "#8a8175", family: "text" };
  return { label: (ext || "fil").toUpperCase().slice(0, 4), hex: "#8a8175", family: "other" };
}

/** Kan vises direkte i nettleseren */
/** Lenke til dokumentet i arkivet: åpnet i visningen, med bygget eller eiendommen valgt bak. */
export function documentHref(orgId: string, d: { id: string; kind?: string | null; building_id?: string | null; property_id?: string | null }): string {
  if (d.kind === "ifc") return `/o/${orgId}/models/${d.id}`;
  const vis = d.building_id ? `vis=building:${d.building_id}&` : d.property_id ? `vis=property:${d.property_id}&` : "";
  return `/o/${orgId}/documents?${vis}dok=${d.id}`;
}

export function previewOf(doc: { mime: string; filename: string }): "pdf" | "image" | "text" | null {
  const ext = doc.filename.split(".").pop()?.toLowerCase() ?? "";
  const generic = doc.mime === "application/octet-stream" || doc.mime === "binary/octet-stream" || doc.mime === "" || doc.mime === "text/plain";
  if (doc.mime === "application/pdf" || ext === "pdf") return "pdf";
  if ((doc.mime.startsWith("image/") && doc.mime !== "image/svg+xml") || ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) return "image";
  if (doc.mime === "text/plain" || (generic && ext === "txt")) return "text";
  return null;
}

// ─── Mapper ──────────────────────────────────────────────────────────────────

export function tagHex(color: TagColor | string | undefined): string {
  return TAG_COLORS[(color ?? "stone") as TagColor]?.hex ?? TAG_COLORS.stone.hex;
}

/** Myk bakgrunn i mappens farge som virker i både lyst og mørkt tema */
export function tagSoft(color: TagColor | string | undefined, strength = 14): CSSProperties {
  return { backgroundColor: `color-mix(in srgb, ${tagHex(color)} ${strength}%, transparent)` };
}

// ─── Fakta for en samling (oversikt) ─────────────────────────────────────────

export interface CollectionFacts {
  total: number;
  read: number;
  unread: number;
  byKind: { kind: DocumentKind; count: number }[];
  suppliers: { name: string; count: number }[];
  /** Anlegg med fakta fra dokumentene */
  equipment: DocumentRow[];
  warranties: { row: DocumentRow; days: number }[];
}

export function collectionFacts(rows: DocumentRow[], now = Date.now()): CollectionFacts {
  const kinds = new Map<DocumentKind, number>();
  const suppliers = new Map<string, number>();
  let read = 0;
  let unread = 0;
  for (const r of rows) {
    kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
    if (r.supplier) suppliers.set(r.supplier, (suppliers.get(r.supplier) ?? 0) + 1);
    if (r.ai === "done") read++;
    else if (needsAi(r.ai) || aiBusy(r.ai)) unread++;
  }
  const warranties = rows
    .filter((r) => r.warranty_until)
    .map((r) => ({ row: r, days: Math.round((Date.parse(r.warranty_until!) - now) / 86_400_000) }))
    .filter((w) => Number.isFinite(w.days))
    .sort((a, b) => a.days - b.days);
  return {
    total: rows.length,
    read,
    unread,
    byKind: [...kinds.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count),
    suppliers: [...suppliers.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || collator.compare(a.name, b.name)),
    equipment: rows.filter((r) => r.component || r.supplier || r.service_interval_months || r.last_service_at).sort((a, b) => collator.compare(a.component ?? a.title, b.component ?? b.title)),
    warranties,
  };
}

// ─── Data ────────────────────────────────────────────────────────────────────

export const ROWS_PATH = "/documents?view=rows&limit=10000";
export const TAGS_PATH = "/document-tags";
export const AI_STATUS_PATH = "/documents/ai";

/**
 * Alle dokumentene brukeren ser, som lette rader. Oppdateres mens AI leser, men sjelden: hos store kunder er lista
 * flere megabyte. AI-statusen (useAiStatus) er liten og spørres oftere, og utforskeren henter lista når AI er ferdig.
 */
export function useDocumentRows() {
  return useOrgQuery<DocumentRow[]>(ROWS_PATH, {
    staleTime: 15_000,
    refetchInterval: (q) => ((q.state.data as DocumentRow[] | undefined)?.some((r) => aiBusy(r.ai)) ? 15_000 : false),
  });
}

export function useDocumentTags() {
  return useOrgQuery<DocumentTag[]>(TAGS_PATH, { staleTime: 30_000 });
}

export function useAiStatus(active: boolean) {
  return useOrgQuery<DocumentAiStatus>(AI_STATUS_PATH, { staleTime: 10_000, refetchInterval: active ? 4000 : false });
}

export function countLabel(n: number, one = "dokument", many = "dokumenter"): string {
  return `${n.toLocaleString("nb-NO")} ${n === 1 ? one : many}`;
}
