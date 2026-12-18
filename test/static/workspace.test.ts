import { describe, expect, it } from "vitest";
import type { FocusContext, FocusView } from "../../shared/types";
import { activeFocus, focusSummary, MAX_VIEW_IDS, normalizeView, resolveFocus } from "../../shared/workspace";
import { artifactView } from "../../src/features/artifacts/view";

const building: FocusContext = { type: "building", id: "a", label: "Bygg A" };
const tasks: FocusView = { kind: "tasks", filters: { status: "open" }, summary: ["Bygg A", "Åpne"], count: 4, selectedIds: ["t2", "t4"] };

describe("aktiv arbeidsflate", () => {
  it("tar bare med synlige rader fra riktig side og beholder vertens versjon og sted", () => {
    const page: FocusContext = {
      type: "artifact", id: "side1", label: "Ukens jobber",
      view: { kind: "artifacts", filters: { version: "2", building_id: "a" }, summary: ["Versjon 2"] },
    };
    const input = {
      kind: "tasks", rowIds: ["a", "b", "c"], selectedIds: ["c", "a"],
      filters: { status: "open", version: "9", extra: "skjult" },
    };
    const view = artifactView(input)!;
    expect(view.selectedIds).toEqual(["a", "c"]);
    expect(view.summary).toEqual(["Åpne"]);
    expect(resolveFocus([{ artifactId: "side1", view }, page]).view).toMatchObject({
      kind: "tasks", count: 3, filters: { status: "open", version: "2", building_id: "a" },
    });
    expect(view.filters).toEqual({ status: "open" });
    expect(resolveFocus([{ artifactId: "annen", view }, page])).toEqual(page);
    expect(artifactView({ ...input, selectedIds: ["d"] })).toBeUndefined();
    expect(artifactView({ ...input, kind: "laft" })).toBeUndefined();
    expect(artifactView(null)).toBeUndefined();
  });

  it("beholder organisasjonens liste, også ved null treff", () => {
    expect(activeFocus(resolveFocus([]))).toBeNull();
    const view = { ...tasks, count: 0, selectedIds: undefined, rowIds: [] };
    const focus = resolveFocus([{ view }, { type: "org" }]);
    expect(activeFocus(focus)?.view).toEqual(view);
    expect(focusSummary(focus).count).toBe("0 i visningen");
  });

  it("kan skille oppgaven som er åpen fra markeringen, og går tilbake når den lukkes", () => {
    const task: FocusContext = { type: "task", id: "t3", label: "Kontroll" };
    const layers = [{ view: tasks }, building];
    expect(resolveFocus([task, ...layers])).toEqual({ ...task, view: tasks });
    const focus = resolveFocus(layers);
    expect(focus).toEqual({ ...building, view: tasks });
    expect(focusSummary(focus)).toEqual({ label: "Oppgaver · Bygg A · Åpne", count: "2 av 4 markert" });
    expect(resolveFocus([building])).toEqual(building);
  });

  it("lar ikke oppdaterte bakgrunnsrader overstyre en åpen fil eller BIM-visning", () => {
    const file: FocusContext = { type: "document", id: "d" };
    const bim = { ...building, bim: { documentId: "m", storey: "Plan 1", elementId: 17 } };
    expect(resolveFocus([file, bim, { view: tasks }, building])).toEqual(file);
    expect(resolveFocus([bim, { view: tasks }, building])).toEqual(bim);
  });

  it("sender verken gamle rader under lasting eller delvise utvalg ved grensen", () => {
    expect(normalizeView({ ...tasks, loading: true, rowIds: ["old"] })).toEqual({
      kind: "tasks", loading: true, summary: tasks.summary, filters: tasks.filters,
    });
    const rows = Array.from({ length: MAX_VIEW_IDS + 1 }, (_, i) => String(i));
    const all = normalizeView({ ...tasks, count: rows.length, selectedIds: rows });
    expect(all.overflow).toBe(rows.length);
    expect(all.selectedIds).toBeUndefined();
    expect(all.rowIds).toBeUndefined();
    const small = normalizeView({ ...tasks, count: rows.length, rowIds: rows });
    expect(small.selectedIds).toEqual(tasks.selectedIds);
    expect(small.rowIds).toBeUndefined();
    expect(small.overflow).toBeUndefined();
  });
});
