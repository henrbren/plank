import { DOCUMENT_KINDS, type DocumentKind, type DocumentRow, type FocusContext } from "../../../shared/types";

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

interface DocumentSelection {
  section: Section;
  title: string;
  tab: "files" | "overview";
  /** Oversikt bruker hele seksjonen. Filer bruker treffene i visningsrekkefølge, også før alle er tegnet. */
  rows: readonly Pick<DocumentRow, "id" | "title">[];
  selected: ReadonlySet<string>;
  activeId: string | null;
  kindFilter: DocumentKind | null;
  unreadOnly: boolean;
  q: string;
  sort: string;
  loading: boolean;
}

/** Bruker de samme radene som arkivet: AI-status og innholdssøk kan ikke gjenskapes med et enkelt navnesøk. */
export function documentFocus({ section, title, tab, rows, selected, activeId, kindFilter, unreadOnly, q, sort, loading }: DocumentSelection): FocusContext {
  const filters: Record<string, string> = { tab };
  const summary: string[] = [];
  const place = section.type === "building" || section.type === "property" ? section : null;
  if (place) {
    filters[place.type + "_id"] = place.id;
    if (place.type === "building") filters.include_property = "1";
  } else if (section.type === "tag") filters.tag = section.id;
  else if (section.type === "supplier") filters.supplier_id = section.id;
  else if (section.type === "kind") filters.kind = section.kind;
  else if (section.type !== "all") filters.section = section.type;
  if (section.type !== "all") summary.push(section.type === "tag" ? `Mappe «${title}»` : title);

  if (tab === "overview") summary.push("Oversikt");
  else {
    filters.sort = sort;
    if (kindFilter) {
      filters.kind = kindFilter;
      summary.push(DOCUMENT_KINDS[kindFilter]);
    }
    if (unreadOnly) {
      filters.unread = "1";
      summary.push("Ikke lest av AI");
    }
    if (q) {
      filters.q = q;
      summary.push(`«${q}»`);
    }
  }

  // Ved bytte av søk må ikke forrige treffliste eller en skjult inspeksjon overstyre de nye filtrene.
  const files = tab === "files" && !loading;
  const selectedIds = files && selected.size ? rows.filter((r) => selected.has(r.id)).map((r) => r.id) : [];
  const active = files && !selectedIds.length && activeId ? rows.find((r) => r.id === activeId) : undefined;
  return {
    type: active ? "document" : place?.type ?? "org",
    id: active?.id ?? place?.id,
    label: active?.title ?? (place ? title : undefined),
    view: {
      kind: "documents",
      filters,
      summary,
      ...(loading ? { loading: true } : {
        count: rows.length,
        ...(selectedIds.length ? { selectedIds } : { rowIds: rows.map((r) => r.id) }),
      }),
    },
  };
}
