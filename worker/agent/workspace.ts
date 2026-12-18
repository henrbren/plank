import { z } from "zod";
import { VIEW_LABELS, type FocusView, type ToolGroup } from "../../shared/types";
import { MAX_FILTERS, MAX_SUMMARY, MAX_VIEW_IDS } from "../../shared/workspace";
import { scopeSql } from "../lib/access";
import { all } from "../lib/db";
import { TOOL_RESULT_CAP } from "./history";
import type { ToolContext, ToolOutcome } from "./tools";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const ids = z.array(z.string().regex(/^[a-zA-Z0-9_:-]{1,80}$/)).max(MAX_VIEW_IDS)
  .refine((rows) => new Set(rows).size === rows.length, "Samme rad er oppgitt flere ganger");

const viewSchema = z.object({
  kind: z.enum(Object.keys(VIEW_LABELS) as (keyof typeof VIEW_LABELS)[]),
  filters: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(500))
    .refine((filters) => Object.keys(filters).length <= MAX_FILTERS),
  summary: z.array(z.string().max(150)).max(MAX_SUMMARY),
  count: z.number().int().nonnegative().optional(),
  selectedIds: ids.optional(),
  rowIds: ids.optional(),
  loading: z.boolean().optional(),
  overflow: z.number().int().gt(MAX_VIEW_IDS).optional(),
}).refine((v) => {
  if ((v.loading || v.overflow) && (v.selectedIds || v.rowIds)) return false;
  if (v.selectedIds?.length && v.rowIds) return false;
  if (v.rowIds && v.count != null && v.rowIds.length !== v.count) return false;
  return !v.selectedIds?.length || v.count == null || v.selectedIds.length <= v.count;
}, "Utvalget stemmer ikke med visningen");

export const focusSchema = z.object({
  type: z.enum(["org", "property", "building", "part", "floor", "room", "document", "component", "task", "artifact"]),
  id: id.optional(),
  label: z.string().max(200).optional(),
  bim: z.object({
    documentId: id,
    elementId: z.number().int().positive().optional(),
    storey: z.string().max(200).optional(),
  }).optional(),
  view: viewSchema.optional(),
}).nullish();

export const VIEW_GROUP: Partial<Record<FocusView["kind"], ToolGroup>> = {
  documents: "documents", components: "components", tasks: "tasks", artifacts: "artifacts",
  map: "portfolio", laft: "laft", boligmappa: "boligmappa",
};

// Kun faste kolonner, aldri SQL fra klientens filtre. Ikke returner dokumenttekst, HTML eller lagringsnøkler.
const COLUMNS = {
  components: "r.name, r.tfm, r.ns3451, r.manufacturer, r.model, r.next_service_at, r.condition, r.room_id, r.building_id",
  tasks: "r.title, r.type, r.status, r.due_date, r.priority, r.component_id, r.building_id, r.property_id",
  documents: "r.title, r.kind, r.status, r.component_id, r.building_id, r.property_id",
  artifacts: "r.title, r.current_version, r.building_id, r.property_id",
  map: "r.name, r.address, r.city",
};

/** Ett oppslag per side. Både organisasjon, brukerens bygg og agentens avgrensning sjekkes på nytt. */
async function pageRows(ctx: ToolContext, kind: keyof typeof COLUMNS, page: string[]) {
  const property = kind === "map";
  const component = kind === "components";
  const access = scopeSql(property ? { property: "r.id" } : { building: "r.building_id", property: component ? undefined : "r.property_id" });
  const conditions = ["r.org_id = ?", access.sql];
  const params = [ctx.orgId, ...access.params];
  if (ctx.scope.building_id) {
    conditions.push(property ? "r.id = (SELECT property_id FROM buildings WHERE id = ? AND org_id = r.org_id)" : "r.building_id = ?");
    params.push(ctx.scope.building_id);
  } else if (ctx.scope.property_id) {
    conditions.push(property ? "r.id = ?" : component ? "b.property_id = ?" : "COALESCE(b.property_id, r.property_id) = ?");
    params.push(ctx.scope.property_id);
  }
  const table = property ? "properties" : kind;
  return all<{ id: string }>(
    ctx.env.DB,
    `SELECT r.id, ${COLUMNS[kind]}${property ? "" : ", b.name AS building_name"}
     FROM json_each(?) AS pick JOIN ${table} r ON r.id = pick.value
     ${property ? "" : "LEFT JOIN buildings b ON b.id = r.building_id AND b.org_id = r.org_id"}
     WHERE ${conditions.join(" AND ")} ORDER BY pick.key`,
    JSON.stringify(page), ...params,
  );
}

export async function readView(ctx: ToolContext, groups: Set<ToolGroup>, offset: number): Promise<ToolOutcome> {
  const view = ctx.view;
  const ids = view?.selectedIds?.length ? view.selectedIds : view?.rowIds;
  const group = view && VIEW_GROUP[view.kind];
  const missingScope = (ctx.agent.scope_type === "building" && !ctx.scope.building_id)
    || (ctx.agent.scope_type === "property" && !ctx.scope.property_id);
  if (!view || !group || !groups.has(group) || missingScope || view.loading || view.overflow || !ids?.length) {
    return { isError: true, content: "Ingen tilgjengelige rader i denne visningen. Ikke utvid søket automatisk.", summary: "Utvalget kan ikke leses" };
  }
  if (!Number.isInteger(offset) || offset < 0 || offset >= ids.length) {
    return { isError: true, content: "Ugyldig startposisjon i utvalget.", summary: "Ugyldig startposisjon" };
  }
  const page = ids.slice(offset, offset + 100);
  const kind = view.kind;
  // Integrasjoner sender kun eksterne referanser. De gir aldri tilgang til Plank-rader med samme ID.
  const external = kind === "laft" || kind === "boligmappa";
  const hits = kind in COLUMNS ? await pageRows(ctx, kind as keyof typeof COLUMNS, page) : [];
  const byId = new Map(hits.map((r) => [r.id, r]));
  // La hele JSON-svaret få plass i historikken. Neste side starter ved første uleste ID,
  // også når en tidligere rad har forsvunnet eller inneholder en lang tittel.
  const rows = [];
  let remaining = TOOL_RESULT_CAP - 256;
  let end = offset;
  let unavailable = 0;
  for (const id of page) {
    const hit = external ? { external_id: id } : byId.get(id);
    if (hit) {
      const row = Object.fromEntries(Object.entries(hit).filter(([, v]) => v != null));
      const size = JSON.stringify(row).length + 1;
      if (size > remaining && rows.length) break;
      if (size > remaining) return { isError: true, content: "Raden er for stor til å leses i utvalget.", summary: "For stor rad" };
      remaining -= size;
      rows.push(row);
    } else unavailable++;
    end++;
  }
  const nextOffset = end < ids.length ? end : null;
  return {
    content: JSON.stringify({ kind, total: ids.length, offset, nextOffset, unavailable, rows }),
    summary: `${VIEW_LABELS[kind]} · ${offset + 1}–${end} av ${ids.length}${unavailable ? ` · ${unavailable} utilgjengelige` : ""}`,
  };
}
