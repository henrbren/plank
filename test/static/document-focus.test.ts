import { describe, expect, it } from "vitest";
import { documentFocus } from "../../src/features/documents/focus";

const archive: Parameters<typeof documentFocus>[0] = {
  section: { type: "building", id: "bygg_1" },
  title: "Hovedbygg",
  tab: "files",
  rows: [
    { id: "dok_2", title: "Ny instruks" },
    { id: "dok_1", title: "Gammel instruks" },
    { id: "dok_3", title: "Vedlegg" },
  ],
  selected: new Set(),
  activeId: null,
  kindFilter: null,
  unreadOnly: false,
  q: "",
  sort: "new",
  loading: false,
};

describe("utvalg i dokumentarkivet", () => {
  it("beholder bygg, type, lesestatus, søk og rekkefølge når ett treff inspiseres", () => {
    const ctx = documentFocus({ ...archive, activeId: "dok_1", q: "ventilasjon", kindFilter: "brukermanual", unreadOnly: true });
    expect(ctx).toMatchObject({
      type: "document", id: "dok_1", label: "Gammel instruks",
      view: {
        kind: "documents", count: 3, rowIds: ["dok_2", "dok_1", "dok_3"],
        filters: { building_id: "bygg_1", include_property: "1", kind: "brukermanual", unread: "1", q: "ventilasjon", sort: "new" },
      },
    });
    expect(ctx.view?.summary).toContain("Hovedbygg");
  });

  it("prioriterer markerte dokumenter i visningsrekkefølge uten å sende skjulte filer eller forrige inspeksjon", () => {
    const ctx = documentFocus({ ...archive, selected: new Set(["dok_1", "skjult", "dok_2"]), activeId: "dok_3" });
    expect(ctx).toMatchObject({ type: "building", id: "bygg_1", view: { count: 3, selectedIds: ["dok_2", "dok_1"] } });
    expect(ctx.view?.rowIds).toBeUndefined();
  });

  it("fjerner skjulte valg og dokumentfokus etter et filterskifte", () => {
    const ctx = documentFocus({ ...archive, activeId: "skjult", selected: new Set(["skjult"]), rows: [] });
    expect(ctx).toMatchObject({ type: "building", id: "bygg_1", view: { count: 0, rowIds: [] } });
    expect(ctx.view?.selectedIds).toBeUndefined();
  });

  it("sender ingen gamle treff mens det nye søket lastes", () => {
    const ctx = documentFocus({ ...archive, loading: true, q: "heis", activeId: "dok_2", selected: new Set(["dok_1"]) });
    expect(ctx).toMatchObject({ type: "building", view: { filters: { q: "heis" }, loading: true } });
    expect(ctx.view?.count).toBeUndefined();
    expect(ctx.view?.rowIds).toBeUndefined();
    expect(ctx.view?.selectedIds).toBeUndefined();
  });

  it("lar mappeoversikten bruke hele seksjonen uten filtre fra filfanen", () => {
    const ctx = documentFocus({
      ...archive, section: { type: "tag", id: "mappe_1" }, title: "Ventilasjon", tab: "overview",
      selected: new Set(["dok_1"]), activeId: "dok_1", q: "garanti", kindFilter: "fdv", unreadOnly: true,
    });
    expect(ctx.type).toBe("org");
    expect(ctx.view?.filters).toEqual({ tab: "overview", tag: "mappe_1" });
    expect(ctx.view?.rowIds).toEqual(["dok_2", "dok_1", "dok_3"]);
    expect(ctx.view?.selectedIds).toBeUndefined();
  });
});
