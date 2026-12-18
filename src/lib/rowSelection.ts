import { useEffect, useMemo, useState } from "react";
import type { TreeProperty } from "@shared/types";
import { useFocusView, useOrg, useSetFocus } from "./app";

/** På en detaljside deler tabellene hvilket utvalg som er aktivt. Radene eies av hver tabell. */
export function usePlaceTables(place: "property" | "part" | "floor" | "room" | "component", id?: string, name?: string) {
  useSetFocus(place, id, name);
  const [active, setActive] = useState("");
  return { place, id, name, active, setActive };
}

export type TableGroup = ReturnType<typeof usePlaceTables>;

/** Bare merkede rader som fortsatt vises, i samme rekkefølge som i tabellen. */
export function useRowSelection(key: string, rows: { id: string }[] | undefined, group?: TableGroup) {
  const { orgId } = useOrg();
  const scope = `${orgId}:${key}`;
  const [choice, setChoice] = useState(() => ({ scope, ids: new Set<string>() }));
  const rowIds = useMemo(() => rows?.map((r) => r.id) ?? [], [rows]);
  // Filtrer i selve renderingen, så en melding aldri får det gamle utvalget ved filterbytte.
  const active = choice.scope === scope && (!group || group.active === scope);
  const selectedIds = useMemo(() => (active ? rowIds.filter((id) => choice.ids.has(id)) : []), [choice, active, rowIds]);
  useEffect(() => {
    if (choice.scope !== scope || choice.ids.size !== selectedIds.length) setChoice({ scope, ids: new Set(selectedIds) });
  }, [choice, scope, selectedIds]);

  const select = (ids: Set<string>) => {
    group?.setActive(scope);
    setChoice({ scope, ids });
  };
  const toggle = (id: string) => {
    const ids = new Set(selectedIds);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    select(ids);
  };
  const setAll = (checked: boolean) => select(new Set(checked ? rowIds : []));
  const has = (id: string) => active && choice.ids.has(id);
  return { rowIds, selectedIds, has, toggle, setAll };
}

export type RowSelection = ReturnType<typeof useRowSelection>;

/** Uten markering beholder agenten stedet som fokus. Skjules tabellen, forsvinner utvalget. */
export function useGroupedRows(kind: "components" | "documents" | "tasks", rows: { id: string }[], group?: TableGroup) {
  const selection = useRowSelection(`${group?.place}:${group?.id}:${kind}`, group ? rows : undefined, group);
  const status = kind === "tasks" ? (group?.place === "component" ? "all" : "open") : undefined;
  useFocusView(group?.id && selection.selectedIds.length ? {
    kind,
    filters: { [`${group.place}_id`]: group.id, ...(status && { status }) },
    summary: [...(group.name ? [group.name] : []), ...(status === "open" ? ["Åpne"] : [])],
    count: selection.rowIds.length,
    selectedIds: selection.selectedIds,
  } : undefined);
  return group ? selection : undefined;
}

/** De samme parameterne styrer trefflisten, nullstilling av valg og agentens avgrensning. */
export function useListSelection(
  kind: "components" | "tasks",
  params: URLSearchParams,
  query: { data?: { id: string }[]; isLoading: boolean; isError: boolean },
  tree: TreeProperty[] | { id: string; name: string } | undefined,
  labels: string[],
) {
  const rows = query.isError ? undefined : query.data;
  const selection = useRowSelection(`${kind}?${params}`, rows);
  const filters = Object.fromEntries(params);
  const building = useMemo(() => {
    if (!filters.building_id) return undefined;
    return Array.isArray(tree) ? tree.flatMap((p) => p.buildings).find((b) => b.id === filters.building_id) : tree;
  }, [tree, filters.building_id]);
  const summary = [building?.name, ...labels, filters.q && `«${filters.q}»`].filter((s): s is string => !!s);
  useFocusView({
    kind,
    filters,
    summary,
    loading: query.isLoading,
    count: rows?.length,
    ...(rows && (selection.selectedIds.length ? { selectedIds: selection.selectedIds } : { rowIds: selection.rowIds })),
  });
  return { ...selection, buildingName: building?.name };
}
