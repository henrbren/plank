import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { AlertTriangle, ArrowLeft, Box, Check, ChevronDown, ExternalLink, Ghost, Layers, Maximize, Minus, PanelRight, Plus, RotateCcw, Scan, Search, X } from "lucide-react";
import type { Federation } from "@shared/ifc";
import { useFocusView, useOrg, useOrgQuery, useSetFocus } from "@/lib/app";
import { formatBytes, formatNumber } from "@/lib/format";
import { Button, ButtonLink, cn, EmptyState, ErrorState, IconButton, Loading } from "@/components/ui";
import { typeLabel } from "../model";
import { CATEGORIES, type CategoryId } from "./categories";
import { loadModelView } from "./load";
import { FederatedViewer, type ElementRef } from "./viewer";

/** Samlet 3D-visning av alle IFC-modellene på en eiendom eller i et bygg */
export default function FederatedPage() {
  const [params] = useSearchParams();
  const property = params.get("eiendom");
  const building = params.get("bygg");
  const query = building ? `building_id=${encodeURIComponent(building)}` : property ? `property_id=${encodeURIComponent(property)}` : null;
  const fed = useOrgQuery<Federation>(query ? `/ifc/federation?${query}` : null);
  useFocusView(!fed.data?.models.length ? {
    kind: "bim",
    filters: query ? Object.fromEntries(new URLSearchParams(query)) : {},
    summary: ["Samlet modell", fed.data?.title ?? ""],
    loading: fed.isLoading,
  } : undefined);
  if (!query) return <ErrorState error={new Error("Velg en eiendom eller et bygg.")} />;
  if (fed.error && !fed.data) return <ErrorState error={fed.error} />;
  if (!fed.data) return <Loading />;
  if (!fed.data.models.length)
    return (
      <div className="p-6">
        <EmptyState icon={<Box className="size-5" />} title="Ingen IFC-modeller her" description="Last opp IFC-filer på eiendommen eller byggene for å se dem samlet." />
      </div>
    );
  return <FederatedWorkspace key={query} federation={fed.data} />;
}

type Status = { state: "waiting" | "loading" | "ready" | "error"; text?: string; fraction?: number; converted?: boolean; error?: string };

const ALL = CATEGORIES.map((c) => c.id);
const set = (ids: CategoryId[]) => new Set<CategoryId>(ids);
const PRESETS: { id: string; label: string; categories: CategoryId[]; exterior?: boolean; ghost?: boolean }[] = [
  { id: "alt", label: "Alt", categories: ALL.filter((c) => c !== "rom" && c !== "utsparinger") },
  { id: "utsiden", label: "Utsiden", categories: ["vegger", "vinduer", "dekker", "kledning", "baering", "trapper", "annet"], exterior: true },
  { id: "bygg", label: "Bygg", categories: CATEGORIES.filter((c) => c.group === "bygg" && c.id !== "rom").map((c) => c.id) },
  { id: "teknikk", label: "Teknikk", categories: ["ror", "ventilasjon", "vvs", "elektro"], ghost: true },
  { id: "ror", label: "Rør og VVS", categories: ["ror", "vvs"], ghost: true },
  { id: "ventilasjon", label: "Ventilasjon", categories: ["ventilasjon"], ghost: true },
  { id: "rom", label: "Rom", categories: ["rom"], ghost: true },
];
const sameSet = (a: Set<CategoryId>, b: CategoryId[]) => a.size === b.length && b.every((x) => a.has(x));
const toolStyle = "flex items-center rounded-xl border border-line bg-panel/95 p-1 shadow-card backdrop-blur";

function FederatedWorkspace({ federation }: { federation: Federation }) {
  const { orgId, canEdit } = useOrg();
  const container = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const touched = useRef(false);
  const [viewer, setViewer] = useState<FederatedViewer>();
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [loaded, setLoaded] = useState(0);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [categories, setCategories] = useState(() => set(PRESETS[0]!.categories));
  const [systems, setSystems] = useState<Set<number> | null>(null);
  const [level, setLevel] = useState<number | null>(null);
  const [exterior, setExterior] = useState(false);
  const [ghost, setGhost] = useState(false);
  const [clip, setClip] = useState<number | null>(null);
  const [selected, setSelected] = useState<ElementRef | null>(null);
  const [showPanel, setShowPanel] = useState(true);
  const [search, setSearch] = useState("");
  const [systemsOpen, setSystemsOpen] = useState(false);
  const modelKey = federation.models.map((m) => `${m.id}:${m.view?.created_at ?? 0}`).join(",");

  useEffect(() => {
    if (!container.current) return;
    const v = new FederatedViewer(container.current);
    setViewer(v);
    setSelected(null); // Elementets plass i viseren kan ha endret seg ved ny innlasting.
    setLoaded(0);
    const abort = new AbortController();
    const last: Record<string, number> = {};
    const update = (id: string, s: Status) => {
      // Ikke tegn panelet på nytt for hver nedlastede bit
      const step = Math.round((s.fraction ?? 0) * 100);
      if (s.state === "loading" && last[id] === step) return;
      last[id] = step;
      setStatus((prev) => ({ ...prev, [id]: s }));
    };
    // Små modeller først, så noe vises raskt. Arkitekt er nesten alltid minst.
    const order = [...federation.models].sort((a, b) => (a.view?.bytes ?? a.size / 8) - (b.view?.bytes ?? b.size / 8));
    setStatus(Object.fromEntries(order.map((m) => [m.id, { state: "waiting" } satisfies Status])));
    void (async () => {
      for (const m of order) {
        if (abort.signal.aborted) return;
        update(m.id, { state: "loading", text: "Starter", fraction: 0 });
        try {
          const { view, converted } = await loadModelView(orgId, m, {
            canEdit,
            signal: abort.signal,
            progress: (text, fraction) => !abort.signal.aborted && update(m.id, { state: "loading", text, fraction }),
          });
          if (abort.signal.aborted) return;
          v.add(m.id, m.title, view);
          update(m.id, { state: "ready", converted });
          setLoaded((n) => n + 1);
          if (!touched.current) v.fit();
        } catch (err) {
          if (abort.signal.aborted) return;
          update(m.id, { state: "error", error: err instanceof Error ? err.message : "Kunne ikke laste modellen." });
        }
      }
    })();
    return () => {
      abort.abort();
      v.dispose();
      setViewer(undefined);
    };
    // Bare nye modeller eller nye visningsfiler skal starte innlastingen på nytt
  }, [orgId, canEdit, modelKey]);

  useLayoutEffect(() => {
    viewer?.apply({ hiddenModels: hidden, categories, systems, level, exterior, ghost });
  }, [viewer, loaded, hidden, categories, systems, level, exterior, ghost]);
  useEffect(() => viewer?.select(selected), [viewer, selected]);
  useEffect(() => viewer?.setClip(clip), [viewer, clip]);

  const counts = useMemo(() => viewer?.counts({ hiddenModels: hidden, level }), [viewer, loaded, hidden, level]);
  const range = useMemo(() => viewer?.heightRange() ?? null, [viewer, loaded]);
  const levels = viewer?.levels ?? [];
  const details = selected && viewer ? viewer.describe(selected) : null;
  const results = useMemo(() => (viewer && search.trim().length > 1 ? viewer.search(search) : []), [viewer, loaded, search]);
  const systemList = useMemo(
    () =>
      viewer && counts
        ? [...counts.systems.entries()].map(([id, n]) => ({ id, name: viewer.systems[id]!, n })).sort((a, b) => a.name.localeCompare(b.name, "nb", { numeric: true }))
        : [],
    [viewer, counts],
  );
  const preset = PRESETS.find((p) => sameSet(categories, p.categories) && !!p.exterior === exterior && !!p.ghost === ghost && !systems);
  const ready = Object.values(status).filter((s) => s.state === "ready").length;
  const busy = federation.models.length - ready - Object.values(status).filter((s) => s.state === "error").length;
  const far = viewer?.slots.filter((s) => s.offset > 2000) ?? [];
  const exteriorFallback = exterior && viewer && loaded > 0 && !viewer.hasExternal;
  const floor = level != null ? levels[level]?.label : undefined;
  const systemNames = systems ? systemList.filter((s) => systems.has(s.id)).map((s) => s.name) : [];
  const searchTerm = !details && search.trim().length > 1 ? search.trim() : "";
  // Samme express-ID kan finnes i flere modeller. Bruk alltid ID-ene fra valgt modellfil sammen.
  const bim = details ? { documentId: details.modelId, elementId: details.expressID, storey: details.storey?.slice(0, 200) } : undefined;
  useSetFocus(federation.building_id ? "building" : "property", federation.building_id ?? federation.property_id ?? undefined, federation.title, bim, {
    kind: "bim",
    filters: {
      tab: "federation",
      ...(preset && { preset: preset.id }),
      categories: [...categories].join(","),
      ...(systems && { systems: systemNames.join(", ") }),
      ...(floor && { storey: floor }),
      ...(hidden.size && { hidden_models: [...hidden].join(",") }),
      ...(searchTerm && { q: searchTerm }),
    },
    summary: [
      "Samlet modell",
      ...(details ? [details.name || typeLabel(details.type), details.modelTitle] : []),
      preset?.label ?? (categories.size ? `${categories.size} kategorier` : "Ingen kategorier"),
      ...(systems ? [systemNames.join(", ") || "Ingen systemer"] : []),
      ...(floor ? [floor] : []),
      ...(hidden.size ? [`${hidden.size} skjult`] : []),
      ...(searchTerm ? [`«${searchTerm}»`] : []),
    ],
    count: searchTerm ? results.length : undefined,
    loading: busy > 0,
  });

  const base = `/o/${orgId}`;
  const back = federation.building_id ? `${base}/buildings/${federation.building_id}?tab=bim` : `${base}/properties/${federation.property_id}`;
  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setCategories(set(p.categories));
    setExterior(!!p.exterior);
    setGhost(!!p.ghost);
    setSystems(null);
  };
  const toggleCategory = (id: CategoryId) => {
    const next = new Set(categories);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCategories(next);
  };
  const toggleModel = (id: string) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setHidden(next);
  };
  const toggleSystem = (id: number) => {
    const next = new Set(systems ?? systemList.map((s) => s.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSystems(next.size === systemList.length ? null : next);
  };
  const reset = () => {
    applyPreset(PRESETS[0]!);
    setHidden(new Set());
    setLevel(null);
    setClip(null);
    setSelected(null);
    viewer?.fit();
  };
  const focus = (ref: ElementRef) => {
    setSelected(ref);
    setShowPanel(true);
    viewer?.fit(ref);
  };

  return (
    <div className="@container/model flex min-h-0 flex-1 flex-col bg-bg">
      <header className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-2.5">
        <Link to={back} aria-label="Tilbake" className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-ink">
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0 flex-1">
          <Link to={back} className="block truncate text-[11.5px] text-muted hover:text-ink">
            {federation.title} · BIM
          </Link>
          <h1 className="truncate text-[14px] font-semibold">Samlet modell · {federation.models.length} filer</h1>
        </div>
        {busy > 0 && (
          <span className="hidden items-center gap-1.5 text-[12px] text-muted @[520px]/model:flex">
            <span className="size-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            {ready} av {federation.models.length} lastet
          </span>
        )}
        <IconButton label={showPanel ? "Skjul panelet" : "Vis panelet"} active={showPanel} onClick={() => setShowPanel(!showPanel)}>
          <PanelRight className="size-4" />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col @[760px]/model:flex-row">
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[radial-gradient(ellipse_at_center,var(--panel)_10%,var(--panel-2)_90%)]">
          <div
            className="pointer-events-none absolute inset-0 opacity-45"
            style={{ backgroundImage: "radial-gradient(var(--line-strong) 0.8px, transparent 0.8px)", backgroundSize: "18px 18px" }}
          />
          <div
            ref={container}
            className="absolute inset-x-0 top-14 bottom-10 cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              touched.current = true;
              pointer.current = e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
            }}
            onWheel={() => (touched.current = true)}
            onClick={(e) => {
              if (!viewer || !pointer.current || Math.hypot(e.clientX - pointer.current.x, e.clientY - pointer.current.y) > 4) return;
              const hit = viewer.pick(e.clientX, e.clientY);
              setSelected(hit);
              if (hit) setShowPanel(true);
            }}
          />
          <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
            <div className={cn(toolStyle, "min-w-0")}>
              <label className="relative flex min-w-0 items-center gap-1.5 px-1.5 py-1 text-[12px] font-medium">
                <Layers className="size-3.5 shrink-0 text-muted" />
                <span className="max-w-52 truncate">{level != null ? (levels[level]?.label ?? "Etasje") : "Alle etasjer"}</span>
                <ChevronDown className="size-3 shrink-0" />
                <select
                  className="absolute inset-0 w-full cursor-pointer opacity-0"
                  aria-label="Velg etasje"
                  value={level ?? ""}
                  onChange={(e) => {
                    setLevel(e.target.value === "" ? null : Number(e.target.value));
                    setSelected(null);
                  }}
                >
                  <option value="">Alle etasjer</option>
                  {levels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                      {l.elevation != null ? ` · kote ${l.elevation.toLocaleString("nb", { maximumFractionDigits: 1 })}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className={cn(toolStyle, "max-w-[70%] overflow-x-auto")}>
              {PRESETS.slice(0, 5).map((p) => (
                <button
                  key={p.id}
                  onClick={() => applyPreset(p)}
                  aria-pressed={preset?.id === p.id}
                  className={cn("shrink-0 rounded-lg px-2.5 py-1.5 text-[12px] font-medium", preset?.id === p.id ? "bg-ink text-bg" : "text-muted hover:text-ink")}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <div className={cn(toolStyle, "absolute top-1/2 right-3 -translate-y-1/2 flex-col")}>
            <IconButton size="sm" label="Zoom inn" onClick={() => viewer?.zoom(1.35)}>
              <Plus className="size-4" />
            </IconButton>
            <IconButton size="sm" label="Zoom ut" onClick={() => viewer?.zoom(1 / 1.35)}>
              <Minus className="size-4" />
            </IconButton>
            <IconButton size="sm" label="Tilpass visning" onClick={() => viewer?.fit()}>
              <Maximize className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label="Se ovenfra" onClick={() => viewer?.fit(undefined, "top")}>
              <Scan className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label={ghost ? "Skjul resten av bygget" : "Vis resten av bygget svakt"} active={ghost} onClick={() => setGhost(!ghost)}>
              <Ghost className="size-4" />
            </IconButton>
          </div>
          {range && (
            <div className={cn(toolStyle, "absolute bottom-12 left-3 gap-2 px-2.5 py-1.5 text-[12px]")}>
              <span className="font-medium">Snitt</span>
              <input
                type="range"
                aria-label="Snitthøyde"
                min={range.min}
                max={range.max}
                step={0.05}
                value={clip ?? range.max}
                onChange={(e) => {
                  const y = Number(e.target.value);
                  setClip(y >= range.max - 0.01 ? null : y);
                }}
                className="w-28 accent-[var(--accent)] @[520px]/model:w-40"
              />
              <span className="w-20 text-muted tabular-nums">
                {clip == null ? "Av" : `kote ${(clip - (viewer?.elevationShift ?? 0)).toLocaleString("nb", { maximumFractionDigits: 1 })}`}
              </span>
            </div>
          )}
          <div className="absolute inset-x-3 bottom-2 flex items-center gap-3 text-[11.5px] text-ink-2">
            {(preset?.id !== "alt" || level != null || clip != null || hidden.size > 0) && (
              <Button size="sm" icon={<RotateCcw className="size-3.5" />} onClick={reset}>
                Nullstill
              </Button>
            )}
            <span className="truncate">Dra for å rotere · Høyreklikk for å flytte · Klikk for detaljer</span>
          </div>
          {!ready && (
            <div className="absolute inset-0 flex items-center justify-center p-5">
              <div className="flex max-w-sm items-center gap-2.5 rounded-xl border border-line bg-panel px-4 py-3 text-[13px] text-ink-2 shadow-card">
                <span className="size-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                Laster modellene …
              </div>
            </div>
          )}
        </div>
        {showPanel && (
          <aside className="flex h-[42%] min-h-0 shrink-0 flex-col border-t border-line bg-panel @[760px]/model:h-full @[760px]/model:w-[300px] @[880px]/model:w-[330px] @[760px]/model:border-t-0 @[760px]/model:border-l">
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {details ? (
                <div>
                  <button className="mb-2 flex items-center gap-1 text-[12px] text-muted hover:text-ink" onClick={() => setSelected(null)}>
                    <ArrowLeft className="size-3.5" />
                    Tilbake til filtrene
                  </button>
                  <h2 className="text-[16px] font-semibold break-words">{details.name || typeLabel(details.kind?.replace(/(TYPE|STYLE)$/, "") ?? details.type)}</h2>
                  <p className="mb-3 text-[12px] text-muted">
                    {details.category} · {details.modelTitle}
                  </p>
                  <dl className="mb-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]">
                    {(
                      [
                        ["Etasje", details.storey],
                        ["System", details.system],
                        ["Type", typeLabel(details.type)],
                        ["Typeobjekt", details.kind && typeLabel(details.kind)],
                        ["Merke", details.tag],
                        ["Objekttype", details.objectType],
                        ["Variant", details.predefined],
                        ["Utvendig", details.external ? "Ja" : null],
                        ["GUID", details.guid],
                      ] as [string, string | null][]
                    )
                      .filter(([, v]) => v)
                      .map(([k, v]) => (
                        <div key={k} className="contents">
                          <dt className="text-muted">{k}</dt>
                          <dd className="break-words">{v}</dd>
                        </div>
                      ))}
                  </dl>
                  <div className="flex flex-col gap-2">
                    <Button size="sm" icon={<Maximize className="size-3.5" />} onClick={() => viewer?.fit(selected!)}>
                      Zoom til elementet
                    </Button>
                    {details.system && viewer && (
                      <Button
                        size="sm"
                        onClick={() => {
                          const sys = viewer.systemOf(selected!);
                          setSystems(new Set([sys]));
                          setCategories(set(["ror", "ventilasjon", "vvs", "elektro", "isolasjon"]));
                          setGhost(true);
                          setExterior(false);
                        }}
                      >
                        Vis bare dette systemet
                      </Button>
                    )}
                    <ButtonLink size="sm" variant="primary" icon={<ExternalLink className="size-3.5" />} to={`${base}/models/${details.modelId}?element=${details.expressID}`}>
                      Åpne i modellen
                    </ButtonLink>
                    <p className="text-[11.5px] text-muted">Der ser du alle egenskaper og kan koble elementet til rom, utstyr og oppgaver.</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mb-4 flex items-center gap-2 rounded-lg border border-line-strong bg-bg px-2.5 focus-within:border-accent">
                    <Search className="size-3.5 text-muted" />
                    <input
                      aria-label="Søk i modellene"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Navn, merke, type eller GUID"
                      className="min-w-0 flex-1 bg-transparent py-2 text-[13px] outline-none"
                    />
                    {search && (
                      <IconButton size="sm" label="Tøm søk" onClick={() => setSearch("")}>
                        <X className="size-3.5" />
                      </IconButton>
                    )}
                  </div>
                  {search.trim().length > 1 ? (
                    <ul className="-mx-1.5">
                      {results.length === 0 && <li className="px-1.5 text-[12.5px] text-muted">Ingen treff</li>}
                      {results.map((r) => (
                        <li key={`${r.ref.slot}:${r.ref.element}`}>
                          <button className="w-full rounded-md px-1.5 py-1.5 text-left hover:bg-panel-2" onClick={() => focus(r.ref)}>
                            <div className="truncate text-[13px]">{r.label}</div>
                            <div className="truncate text-[11.5px] text-muted">{r.detail}</div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <>
                      <Section title="Vis">
                        <div className="flex flex-wrap gap-1.5">
                          {PRESETS.map((p) => (
                            <button
                              key={p.id}
                              onClick={() => applyPreset(p)}
                              className={cn(
                                "rounded-full border px-2.5 py-1 text-[12px] font-medium",
                                preset?.id === p.id ? "border-ink bg-ink text-bg" : "border-line text-ink-2 hover:border-line-strong",
                              )}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                        {exteriorFallback && (
                          <p className="mt-2 text-[11.5px] text-muted">Modellene sier ikke hva som er utvendig. Viser vegger, vinduer, kledning og tak.</p>
                        )}
                      </Section>
                      <Section title="Modeller">
                        {federation.models.map((m) => {
                          const s = status[m.id] ?? { state: "waiting" };
                          const off = hidden.has(m.id);
                          const slot = viewer?.slots.find((x) => x.id === m.id);
                          return (
                            <div key={m.id} className="-mx-1.5 rounded-md px-1.5 py-1 hover:bg-panel-2">
                              <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                                <input type="checkbox" className="accent-[var(--accent)]" checked={!off} disabled={s.state !== "ready"} onChange={() => toggleModel(m.id)} />
                                <span className={cn("min-w-0 flex-1 truncate", off && "text-muted")}>{m.title}</span>
                                {s.state === "ready" && <Check className="size-3.5 text-ok" />}
                                {s.state === "error" && <AlertTriangle className="size-3.5 text-bad" />}
                              </label>
                              <div className="pl-6 text-[11.5px] text-muted">
                                {s.state === "loading" ? (
                                  <span className="flex items-center gap-2">
                                    <span className="h-1 flex-1 overflow-hidden rounded-full bg-panel-2">
                                      <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round((s.fraction ?? 0) * 100)}%` }} />
                                    </span>
                                    <span className="truncate">{s.text}</span>
                                  </span>
                                ) : s.state === "error" ? (
                                  <span className="text-bad">{s.error}</span>
                                ) : s.state === "waiting" ? (
                                  <span>{m.view ? `Venter · ${formatBytes(m.view.bytes)}` : `Klargjøres første gang · ${formatBytes(m.size)} IFC`}</span>
                                ) : (
                                  <span>
                                    {[m.building_name ?? "Hele eiendommen", slot && `${formatNumber(slot.meta.elements.id.length)} elementer`, s.converted && (canEdit ? "klargjort og lagret" : "klargjort")]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </span>
                                )}
                              </div>
                              {slot && slot.offset > 2000 && <div className="pl-6 text-[11.5px] text-warn">Ligger {formatNumber(Math.round(slot.offset))} m fra de andre – sjekk nullpunktet</div>}
                            </div>
                          );
                        })}
                        {far.length === 0 && ready > 1 && <p className="mt-1 text-[11.5px] text-muted">Modellene er plassert etter felles nullpunkt.</p>}
                      </Section>
                      <Section title="Kategorier">
                        {(["bygg", "teknikk"] as const).map((group) => (
                          <div key={group} className="mb-2">
                            <div className="mb-0.5 text-[11px] font-medium tracking-wide text-muted uppercase">{group === "bygg" ? "Bygg" : "Teknikk"}</div>
                            {CATEGORIES.filter((c) => c.group === group).map((c) => {
                              const n = counts?.categories.get(c.id) ?? 0;
                              if (!n && !categories.has(c.id)) return null;
                              return (
                                <label key={c.id} className="-mx-1.5 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[13px] hover:bg-panel-2">
                                  <input type="checkbox" className="accent-[var(--accent)]" checked={categories.has(c.id)} onChange={() => toggleCategory(c.id)} />
                                  <span className="min-w-0 flex-1 truncate">{c.label}</span>
                                  <span className="text-[11.5px] text-muted tabular-nums">{formatNumber(n)}</span>
                                </label>
                              );
                            })}
                          </div>
                        ))}
                        <label className="-mx-1.5 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[13px] hover:bg-panel-2">
                          <input type="checkbox" className="accent-[var(--accent)]" checked={exterior} onChange={() => setExterior(!exterior)} />
                          <span className="flex-1">Bare utvendige deler</span>
                        </label>
                        <label className="-mx-1.5 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[13px] hover:bg-panel-2">
                          <input type="checkbox" className="accent-[var(--accent)]" checked={ghost} onChange={() => setGhost(!ghost)} />
                          <span className="flex-1">Vis resten av bygget svakt</span>
                        </label>
                      </Section>
                      {systemList.length > 0 && (
                        <Section
                          title="Systemer"
                          action={
                            systems ? (
                              <button className="text-[12px] text-accent" onClick={() => setSystems(null)}>
                                Vis alle
                              </button>
                            ) : (
                              <button className="text-[12px] text-accent" onClick={() => setSystemsOpen(!systemsOpen)}>
                                {systemsOpen ? "Skjul" : `${systemList.length} systemer`}
                              </button>
                            )
                          }
                        >
                          {(systemsOpen || systems) &&
                            systemList.map((s) => (
                              <label key={s.id} className="group -mx-1.5 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[12.5px] hover:bg-panel-2">
                                <input type="checkbox" className="accent-[var(--accent)]" checked={!systems || systems.has(s.id)} onChange={() => toggleSystem(s.id)} />
                                <span className="min-w-0 flex-1 truncate" title={s.name}>
                                  {s.name}
                                </span>
                                <button
                                  className="text-[11px] text-accent opacity-0 group-hover:opacity-100 hover:underline focus:opacity-100"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    setSystems(new Set([s.id]));
                                  }}
                                >
                                  bare
                                </button>
                                <span className="text-[11.5px] text-muted tabular-nums">{formatNumber(s.n)}</span>
                              </label>
                            ))}
                          {!systemsOpen && !systems && <p className="text-[12px] text-muted">Velg ett eller flere anlegg, f.eks. tilluft eller varme tur.</p>}
                        </Section>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <div className="mb-1.5 flex items-center justify-between text-[12px] font-semibold">
        {title}
        {action}
      </div>
      {children}
    </section>
  );
}
