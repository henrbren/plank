import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { ArrowRight, Blocks, Building2, CornerDownLeft, DoorOpen, Layers, MapPin, Search, X } from "lucide-react";
import { partLabel, type TreeProperty } from "@shared/types";
import { cn } from "@/components/ui";
import { useOrg } from "@/lib/app";
import { placeImageUrl } from "./PlacePhoto";
import { FloorStack, stackLayout } from "./FloorStack";

type Kind = "property" | "building" | "part" | "floor" | "room";

interface Entry {
  kind: Kind;
  id: string;
  propertyId: string;
  label: string;
  word: string;
  path: string[];
  to: string;
  image: string | null;
  text: string;
  pathText: string;
}

const KIND_ORDER: Record<Kind, number> = {
  property: 0,
  building: 1,
  part: 2,
  floor: 3,
  room: 4,
};
const MAX_HITS = 150;
const MAX_CHIPS = 60;

const lower = (s: string) => s.toLocaleLowerCase("nb");
const byLabel = (a: string, b: string) => a.localeCompare(b, "nb", { numeric: true, sensitivity: "base" });

function buildEntries(orgId: string, tree: TreeProperty[]): Entry[] {
  const out: Entry[] = [];
  const add = (e: Omit<Entry, "text" | "pathText">, extra = "") =>
    out.push({
      ...e,
      text: lower(`${e.label} ${extra}`),
      pathText: lower(e.path.join(" ")),
    });
  for (const p of tree) {
    const base = `/o/${orgId}`;
    add(
      {
        kind: "property",
        id: p.id,
        propertyId: p.id,
        label: p.name,
        word: "Eiendom",
        path: [],
        to: `${base}/properties/${p.id}`,
        image: p.has_image ? placeImageUrl(orgId, "properties", p.id, p.updated_at) : null,
      },
      p.city ?? "",
    );
    for (const b of p.buildings) {
      const bPath = [p.name];
      add({
        kind: "building",
        id: b.id,
        propertyId: p.id,
        label: b.name,
        word: "Bygg",
        path: bPath,
        to: `${base}/buildings/${b.id}`,
        image: b.has_image ? placeImageUrl(orgId, "buildings", b.id, b.updated_at) : null,
      });
      const floorName = new Map(b.floors.map((f) => [f.id, f.name]));
      const partById = new Map(b.parts.map((x) => [x.id, x]));
      for (const part of b.parts) {
        const parent = part.parent_id ? partById.get(part.parent_id) : undefined;
        const floor = part.floor_id ? floorName.get(part.floor_id) : undefined;
        add(
          {
            kind: "part",
            id: part.id,
            propertyId: p.id,
            label: partLabel(part),
            word: part.kind || "Seksjon",
            path: [p.name, b.name, ...(parent ? [partLabel(parent)] : []), ...(floor ? [floor] : [])],
            to: `${base}/parts/${part.id}`,
            image: null,
          },
          part.number ?? "",
        );
      }
      for (const f of b.floors) {
        add({
          kind: "floor",
          id: f.id,
          propertyId: p.id,
          label: f.name,
          word: "Etasje",
          path: [p.name, b.name],
          to: `${base}/floors/${f.id}`,
          image: null,
        });
        for (const r of f.rooms) {
          add({
            kind: "room",
            id: r.id,
            propertyId: p.id,
            label: r.number ? `${r.number} ${r.name}` : r.name,
            word: "Rom",
            path: [p.name, b.name, f.name],
            to: `${base}/rooms/${r.id}`,
            image: null,
          });
        }
      }
    }
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Alle ordene må finnes i navnet eller stien. Treff i starten av navnet teller mest. */
function score(e: Entry, words: string[]): number {
  let s = 0;
  for (const w of words) {
    if (e.text.startsWith(w)) s += 4;
    else if (new RegExp(`(^|[\\s\\-/.,(])${escapeRe(w)}`).test(e.text)) s += 3;
    else if (e.text.includes(w)) s += 2;
    else if (e.pathText.includes(w)) s += 0.5;
    else return -1;
  }
  return s;
}

function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(${words.map(escapeRe).join("|")})`, "gi");
  return (
    <>
      {text.split(re).map((piece, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-[3px] bg-accent-soft px-px text-ink">
            {piece}
          </mark>
        ) : (
          piece
        ),
      )}
    </>
  );
}

function KindIcon({ entry, className }: { entry: Pick<Entry, "kind" | "image">; className?: string }) {
  if (entry.image) return <img src={entry.image} alt="" className={cn("size-full rounded-md object-cover", className)} />;
  const Icon = {
    property: MapPin,
    building: Building2,
    part: Blocks,
    floor: Layers,
    room: DoorOpen,
  }[entry.kind];
  return <Icon className={cn("size-4", className)} />;
}

export function PortfolioExplorer({ tree, initialQuery, onClose }: { tree: TreeProperty[]; initialQuery: string; onClose: () => void }) {
  const { orgId } = useOrg();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const entries = useMemo(() => buildEntries(orgId, tree), [orgId, tree]);
  const current = useMemo(() => {
    let best: Entry | null = null;
    for (const e of entries) if ((pathname === e.to || pathname.startsWith(`${e.to}/`)) && (!best || e.to.length > best.to.length)) best = e;
    return best;
  }, [entries, pathname]);
  const [selected, setSelected] = useState(() => current?.propertyId ?? tree[0]?.id ?? null);
  const property = tree.find((p) => p.id === selected) ?? tree[0] ?? null;

  const words = useMemo(() => lower(query).split(/\s+/).filter(Boolean), [query]);
  const hits = useMemo(() => {
    if (!words.length) return [];
    const scored: { e: Entry; s: number }[] = [];
    for (const e of entries) {
      const s = score(e, words);
      if (s >= 0) scored.push({ e, s });
    }
    return scored.sort((a, b) => b.s - a.s || KIND_ORDER[a.e.kind] - KIND_ORDER[b.e.kind] || byLabel(a.e.label, b.e.label)).map((x) => x.e);
  }, [entries, words]);
  const shown = hits.slice(0, MAX_HITS);
  const searching = words.length > 0;
  const buildingCount = useMemo(() => tree.reduce((sum, p) => sum + p.buildings.length, 0), [tree]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => setIndex(0), [query]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>("[data-active='true']")?.scrollIntoView({ block: "nearest" });
  }, [index, selected, searching]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
    e.preventDefault();
    if (searching) {
      if (e.key === "Enter") {
        const hit = shown[index];
        if (hit) go(hit.to);
      } else setIndex((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
      return;
    }
    if (!property) return;
    if (e.key === "Enter") return go(`/o/${orgId}/properties/${property.id}`);
    const at = tree.findIndex((p) => p.id === property.id);
    const next = tree[Math.max(0, Math.min(tree.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) setSelected(next.id);
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label="Portefølje">
      <div className="pop-backdrop absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className="pop-panel relative flex h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl border border-line bg-panel shadow-pop sm:h-[min(82vh,820px)] sm:rounded-2xl">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="size-4.5 shrink-0 text-muted" />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Søk etter eiendom, bygg, seksjon, etasje eller rom …"
            aria-label="Søk i porteføljen"
            className="h-14 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} className="rounded-md px-2 py-1 text-[12px] text-muted hover:bg-panel-2 hover:text-ink">
              Tøm
            </button>
          )}
          <button type="button" aria-label="Lukk" onClick={onClose} className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-panel-2 hover:text-ink">
            <X className="size-4" />
          </button>
        </div>

        <div ref={list} className="min-h-0 flex-1">
          {searching ? (
            <div className="h-full overflow-y-auto p-2">
              {shown.length === 0 && (
                <div className="px-3 py-16 text-center">
                  <div className="text-[14px] font-medium">Ingen treff på «{query.trim()}»</div>
                  <div className="mt-1 text-[13px] text-muted">Prøv færre ord, eller et nummer som H0301.</div>
                </div>
              )}
              {shown.map((hit, i) => (
                <button
                  key={`${hit.kind}-${hit.id}`}
                  type="button"
                  data-active={i === index ? "true" : undefined}
                  onMouseMove={() => setIndex(i)}
                  onClick={() => go(hit.to)}
                  className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left", i === index && "bg-panel-2")}
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-panel-2 text-muted">
                    <KindIcon entry={hit} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px]">
                      <Highlight text={hit.label} words={words} />
                    </span>
                    <span className="block truncate text-[12px] text-muted">
                      {hit.word}
                      {hit.path.length > 0 && ` · ${hit.path.join(" › ")}`}
                    </span>
                  </span>
                  {i === index && <CornerDownLeft className="size-3.5 shrink-0 text-muted" />}
                </button>
              ))}
              {hits.length > shown.length && (
                <div className="px-3 py-2 text-[12px] text-muted">
                  Viser {shown.length} av {hits.length.toLocaleString("nb-NO")} treff. Skriv mer for å snevre inn.
                </div>
              )}
            </div>
          ) : (
            <div className="grid h-full grid-rows-[auto_1fr] sm:grid-cols-[minmax(220px,280px)_1fr] sm:grid-rows-1">
              <div className="flex gap-1 overflow-x-auto border-b border-line p-2 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:border-r sm:border-b-0">
                <div className="hidden px-2.5 pt-1 pb-1.5 text-[11.5px] font-semibold tracking-wide text-muted uppercase sm:block">
                  {tree.length === 1 ? "1 eiendom" : `${tree.length.toLocaleString("nb-NO")} eiendommer`} · {buildingCount.toLocaleString("nb-NO")} bygg
                </div>
                {tree.map((p) => {
                  const active = p.id === property?.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      data-active={active ? "true" : undefined}
                      onClick={() => setSelected(p.id)}
                      onDoubleClick={() => go(`/o/${orgId}/properties/${p.id}`)}
                      className={cn(
                        "flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors sm:w-full",
                        active ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-panel-2",
                      )}
                    >
                      <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-md", active ? "bg-panel text-accent" : "bg-panel-2 text-muted")}>
                        <KindIcon
                          entry={{
                            kind: "property",
                            image: p.has_image ? placeImageUrl(orgId, "properties", p.id, p.updated_at) : null,
                          }}
                          className="size-3.5"
                        />
                      </span>
                      <span className="min-w-0 sm:flex-1">
                        <span className={cn("block truncate text-[13.5px]", active && "font-medium")}>{p.name}</span>
                        <span className="block truncate text-[11.5px] text-muted">{[p.city, p.buildings.length === 1 ? "1 bygg" : `${p.buildings.length} bygg`].filter(Boolean).join(" · ")}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="min-h-0 overflow-y-auto">{property && <PropertyView key={property.id} property={property} pathname={pathname} go={go} />}</div>
            </div>
          )}
        </div>

        <div className="hidden items-center gap-4 border-t border-line px-4 py-2 text-[11.5px] text-muted sm:flex">
          <span>
            <Key>↑</Key>
            <Key>↓</Key> {searching ? "flytt" : "bytt eiendom"}
          </span>
          <span>
            <Key>↵</Key> åpne
          </span>
          <span>
            <Key>esc</Key> lukk
          </span>
          {searching && <span className="ml-auto">{hits.length === 1 ? "1 treff" : `${hits.length.toLocaleString("nb-NO")} treff`}</span>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Key({ children }: { children: React.ReactNode }) {
  return <kbd className="mr-0.5 inline-flex min-w-4.5 justify-center rounded border border-line bg-panel-2 px-1 font-sans text-[10.5px]">{children}</kbd>;
}

function PropertyView({ property, pathname, go }: { property: TreeProperty; pathname: string; go: (to: string) => void }) {
  const { orgId } = useOrg();
  const to = `/o/${orgId}/properties/${property.id}`;
  return (
    <div className="pop-fade p-4 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-[18px] font-semibold">{property.name}</h2>
          <div className="text-[13px] text-muted">{[property.city, property.buildings.length === 1 ? "1 bygg" : `${property.buildings.length} bygg`].filter(Boolean).join(" · ")}</div>
        </div>
        <button type="button" onClick={() => go(to)} className="flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] hover:bg-panel-2">
          Åpne eiendom
          <ArrowRight className="size-3.5" />
        </button>
      </div>
      {property.buildings.length === 0 && <p className="mt-6 text-[13px] text-muted">Ingen bygg på eiendommen ennå.</p>}
      <div className="mt-5 flex flex-col gap-4">
        {property.buildings.map((b) => (
          <BuildingCard key={b.id} building={b} pathname={pathname} go={go} />
        ))}
      </div>
    </div>
  );
}

function BuildingCard({ building, pathname, go }: { building: TreeProperty["buildings"][number]; pathname: string; go: (to: string) => void }) {
  const { orgId } = useOrg();
  const [all, setAll] = useState(false);
  const parts = useMemo(() => building.parts.filter((p) => !p.parent_id).sort((a, b) => byLabel(partLabel(a), partLabel(b))), [building.parts]);
  const children = useMemo(() => {
    const count = new Map<string, number>();
    for (const p of building.parts) if (p.parent_id) count.set(p.parent_id, (count.get(p.parent_id) ?? 0) + 1);
    return count;
  }, [building.parts]);
  const floors = useMemo(() => [...building.floors].sort((a, b) => b.level - a.level), [building.floors]);
  const stackFloors = useMemo(() => building.floors.map((f) => ({ id: f.id, name: f.name, level: f.level, rooms: f.rooms.length })), [building.floors]);
  const stacked = useMemo(() => stackLayout(stackFloors, building.parts) !== null, [stackFloors, building.parts]);
  const shownParts = all ? parts : parts.slice(0, MAX_CHIPS);
  const to = `/o/${orgId}/buildings/${building.id}`;
  const here = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const total = building.parts.length;
  const meta = [total && `${total} ${total === 1 ? "seksjon" : "seksjoner"}`, floors.length && `${floors.length} ${floors.length === 1 ? "etasje" : "etasjer"}`]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="rounded-xl border border-line">
      <button
        type="button"
        onClick={() => go(to)}
        className={cn("group flex w-full items-center gap-3 rounded-t-xl px-3.5 py-3 text-left hover:bg-panel-2", !parts.length && !floors.length && "rounded-b-xl", here(to) && "bg-panel-2")}
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-muted">
          <KindIcon
            entry={{
              kind: "building",
              image: building.has_image ? placeImageUrl(orgId, "buildings", building.id, building.updated_at) : null,
            }}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-medium">{building.name}</span>
          {meta && <span className="block text-[12px] text-muted">{meta}</span>}
        </span>
        <ArrowRight className="size-4 shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100" />
      </button>
      {stacked ? (
        <div className="border-t border-line px-3.5 py-3">
          <FloorStack compact floors={stackFloors} parts={building.parts} go={go} />
        </div>
      ) : (parts.length > 0 || floors.length > 0) && (
        <div className="flex flex-col gap-3 border-t border-line px-3.5 py-3">
          {parts.length > 0 && (
            <ChipGrid title="Seksjoner og enheter">
              {shownParts.map((part) => (
                <Chip
                  key={part.id}
                  icon={<Blocks />}
                  label={partLabel(part)}
                  sub={children.get(part.id)}
                  active={here(`/o/${orgId}/parts/${part.id}`)}
                  onClick={() => go(`/o/${orgId}/parts/${part.id}`)}
                />
              ))}
              {parts.length > shownParts.length && (
                <button
                  type="button"
                  onClick={() => setAll(true)}
                  className="flex h-8 items-center justify-center rounded-md border border-dashed border-line px-2 text-[12.5px] text-muted hover:bg-panel-2 hover:text-ink"
                >
                  Vis alle {parts.length}
                </button>
              )}
            </ChipGrid>
          )}
          {floors.length > 0 && (
            <ChipGrid title="Etasjer">
              {floors.map((f) => (
                <Chip key={f.id} icon={<Layers />} label={f.name} sub={f.rooms.length || undefined} active={here(`/o/${orgId}/floors/${f.id}`)} onClick={() => go(`/o/${orgId}/floors/${f.id}`)} />
              ))}
            </ChipGrid>
          )}
        </div>
      )}
    </section>
  );
}

function ChipGrid({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[11.5px] font-medium text-muted">{title}</div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-1.5">{children}</div>
    </div>
  );
}

function Chip({ icon, label, sub, active, onClick }: { icon: React.ReactNode; label: string; sub?: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className={cn(
        "flex h-8 min-w-0 items-center gap-1.5 rounded-md border px-2 text-left text-[12.5px] transition-colors",
        active ? "border-accent bg-accent-soft text-ink" : "border-line text-ink-2 hover:border-line-strong hover:bg-panel-2 hover:text-ink",
      )}
    >
      <span className="shrink-0 text-muted [&>svg]:size-3.5">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {sub ? <span className="shrink-0 text-[11px] text-muted">{sub}</span> : null}
    </button>
  );
}
