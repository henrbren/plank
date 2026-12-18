import type { Artifact, BuildingPart, Component, Document, Floor, Room, Task } from "./types";

export const IFC_INDEX_LIMIT = 30_000;

/** Kun feltene som viseren trenger for å plassere innhold i ett bygg. */
export interface ModelContext {
  floors: Pick<Floor, "id" | "name" | "level" | "ifc_guid">[];
  rooms: Pick<Room, "id" | "floor_id" | "part_id" | "name" | "number" | "area" | "ifc_guid">[];
  parts: (Pick<BuildingPart, "id" | "floor_id" | "name" | "number" | "area"> & { ifc_guid: string | null })[];
  components: Pick<Component, "id" | "floor_id" | "room_id" | "part_id" | "name" | "tfm" | "ifc_guid" | "next_service_at" | "condition">[];
  tasks: Pick<Task, "id" | "floor_id" | "room_id" | "part_id" | "component_id" | "title" | "due_date" | "priority" | "type">[];
  documents: Pick<Document, "id" | "floor_id" | "room_id" | "part_id" | "component_id" | "title" | "kind">[];
  pages: Pick<Artifact, "id" | "title" | "property_id" | "building_id" | "floor_id" | "room_id" | "part_id" | "current_version">[];
}

/** Visningsfilene deles opp så hver del går gjennom Worker-en (maks ~100 MB per forespørsel). */
export const IFC_VIEW_PART_BYTES = 32 * 1024 * 1024;
export const IFC_VIEW_MAX_PARTS = 16;

/** Alle IFC-modellene på en eiendom eller i et bygg, for samlet visning */
export interface Federation {
  title: string;
  property_id: string | null;
  building_id: string | null;
  models: {
    id: string;
    title: string;
    filename: string;
    size: number;
    building_id: string | null;
    building_name: string | null;
    created_at: number;
    view: { version: number; parts: number; bytes: number; created_at: number } | null;
  }[];
}

/** Et express-id er bare entydig innenfor én IFC-fil. */
export function modelTarget(href: string) {
  const match = /^plank:\/\/model\/([a-zA-Z0-9_-]+)(?:\/([1-9]\d{0,9}))?$/.exec(href);
  return match ? { document: match[1]!, element: match[2] } : null;
}
