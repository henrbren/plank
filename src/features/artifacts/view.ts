import { DOCUMENT_KINDS, TASK_TYPES, type FocusView } from "../../../shared/types";
import { normalizeView } from "../../../shared/workspace";

const FILTERS = new Set([
  "q", "status", "kind", "type", "tag", "ns3451", "due_before", "service_due_before", "sort",
  "property_id", "building_id", "part_id", "floor_id", "room_id", "component_id",
]);

const LABELS: Record<string, Record<string, string>> = {
  status: { open: "Åpne", done: "Utførte", all: "Alle", in_progress: "Pågår", cancelled: "Avbrutt" },
  type: TASK_TYPES,
  kind: DOCUMENT_KINDS,
};

function filterLabel([key, value]: [string, string]) {
  if (key.endsWith("_id") || key === "tag") return "";
  if (key === "q") return `«${value}»`;
  if (key === "due_before" || key === "service_due_before") return `Frist innen ${value}`;
  const labels = LABELS[key];
  return labels && Object.hasOwn(labels, value) ? labels[value] : value;
}

/** Sider kan vise én av Planks lister. Ingen HTML, frie instruksjoner eller tilgangsvalg fra rammen. */
export function artifactView(data: unknown): FocusView | undefined {
  if (!data || typeof data !== "object") return;
  const { kind, rowIds, selectedIds = [], filters = {} } = data as Record<string, unknown>;
  if (kind !== "tasks" && kind !== "documents" && kind !== "components") return;
  if (!Array.isArray(rowIds) || !Array.isArray(selectedIds) || !filters || typeof filters !== "object") return;
  if (selectedIds.length > rowIds.length) return;
  if (!rowIds.every((id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id))) return;
  const ids = new Set(rowIds);
  if (ids.size !== rowIds.length || !selectedIds.every((id) => ids.has(id))) return;
  const marked = new Set(selectedIds);
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (FILTERS.has(key) && typeof value === "string" && value) clean[key] = value.slice(0, 150);
  }
  return normalizeView({
    kind, filters: clean, count: rowIds.length,
    summary: Object.entries(clean).map(filterLabel),
    ...(marked.size ? { selectedIds: rowIds.filter((id) => marked.has(id)) } : { rowIds }),
  });
}
