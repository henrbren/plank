import { VIEW_LABELS, type FocusContext, type FocusView } from "./types";

export const MAX_VIEW_IDS = 10_000;
export const MAX_FILTERS = 24;
export const MAX_SUMMARY = 12;

export type FocusLayer = FocusContext | { view: FocusView; artifactId?: string };

/** En sen oppdatering fra bakgrunnen skal ikke flytte fokus ut av en åpen visning. */
function priority(layer: FocusLayer) {
  if (!("type" in layer)) return layer.artifactId ? 4 : 1; // liste i en side eller en fane
  if (layer.bim) return 2;
  if (layer.type === "task" || (layer.type === "document" && !layer.view)) return 5;
  if (layer.type === "artifact") return 3;
  return 0;
}

export function resolveFocus(layers: Iterable<FocusLayer>): FocusContext {
  let focus: FocusContext = { type: "org" };
  for (const layer of [...layers].sort((a, b) => priority(a) - priority(b))) {
    if (!("type" in layer)) {
      if (!layer.artifactId) focus = { ...focus, view: layer.view };
      else if (focus.type === "artifact" && focus.id === layer.artifactId && focus.view) {
        // Siden styrer sin egen liste. Vertens sted og versjon gjelder fortsatt.
        const filters = { ...layer.view.filters, ...focus.view.filters };
        const summary = [...focus.view.summary, ...layer.view.summary];
        focus = { ...focus, view: normalizeView({ ...layer.view, filters, summary }) };
      }
    } else if (layer.type === "task" && !layer.view && focus.view?.kind === "tasks") {
      // «Denne oppgaven» og «disse oppgavene» kan gjelde to forskjellige ting.
      focus = { ...layer, view: focus.view };
    } else focus = layer;
  }
  return focus;
}

export function activeFocus(focus: FocusContext): FocusContext | null {
  return focus.type !== "org" || focus.view || focus.label || focus.bim ? focus : null;
}

/** Samme oppsummering i skrivefeltet og på den lagrede meldingen. Ingen ID-lister i teksten. */
export function focusSummary(focus: FocusContext) {
  const v = focus.view;
  const labels = new Set([v && VIEW_LABELS[v.kind], focus.label, ...(v?.summary ?? [])]);
  if (focus.bim?.storey) labels.add(focus.bim.storey);
  if (focus.bim?.elementId) labels.add(`Element ${focus.bim.elementId}`);
  const selected = v?.selectedIds?.length;
  let count = "";
  if (v?.loading) count = "Henter utvalg…";
  else if (v?.overflow) count = `${v.overflow} rader · Avgrens utvalget`;
  else if (selected) count = v.count == null ? `${selected} markert` : `${selected} av ${v.count} markert`;
  else if (v?.count != null) count = `${v.count} i visningen`;
  return { label: [...labels].filter(Boolean).join(" · ") || "Arbeidsflaten", count };
}

/** Avgrens fritekst, men ikke kutt i et utvalg uten å si fra. */
export function normalizeView(view: FocusView): FocusView {
  const { selectedIds, rowIds, loading, count, ...base } = view;
  const ids = selectedIds?.length ? selectedIds : rowIds;
  const tooMany = ids && ids.length > MAX_VIEW_IDS;
  return {
    ...base,
    filters: Object.fromEntries(Object.entries(view.filters).slice(0, MAX_FILTERS).map(([k, v]) => [k, v.slice(0, 500)])),
    summary: view.summary.filter(Boolean).slice(0, MAX_SUMMARY).map((s) => s.slice(0, 150)),
    ...(loading ? { loading: true } : {
      count,
      ...(tooMany ? { overflow: ids.length } : selectedIds?.length ? { selectedIds } : { rowIds }),
    }),
  };
}
