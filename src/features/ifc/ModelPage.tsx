import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import {
  ArrowLeft,
  Box,
  Check,
  ChevronDown,
  Ellipsis,
  Eye,
  EyeOff,
  Layers,
  Layers3,
  Maximize,
  Minus,
  PanelRight,
  Plus,
  RotateCcw,
  Scan,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { ModelContext } from "@shared/ifc";
import type { Document, IfcSummary } from "@shared/types";
import { useAgentPanel, useOrg, useOrgApi, useOrgQuery, useSetFocus } from "@/lib/app";
import { useLeaseModules } from "@/lib/modules";
import { formatBytes, formatNumber } from "@/lib/format";
import { Button, cn, ErrorState, IconButton, Loading, Menu, MenuItem, useConfirm, useToast } from "@/components/ui";
import { ConnectModel } from "./ConnectModel";
import { Explorer } from "./Explorer";
import { ModelActions, placeOfSelection, Selection } from "./ModelDetails";
import { ModelWork } from "./ModelWork";
import { viewParams, connectModel, normalize, roomTone, serviceDue, workView, type Item, type Layer, type Storey, type ElementInfo, type RoomTone, typeLabel } from "./model";
import { IfcViewer } from "./viewer";

export default function ModelPage() {
  const { id } = useParams();
  const { orgId } = useOrg();
  const doc = useOrgQuery<Document>(`/documents/${id}`);
  if (doc.error && !doc.data) return <ErrorState error={doc.error} />;
  if (!doc.data) return <Loading />;
  return <ModelWorkspace key={`${orgId}/${id}`} doc={doc.data} />;
}

export function EmbeddedModel({ id }: { id: string }) {
  const doc = useOrgQuery<Document>(`/documents/${id}`);
  if (doc.error) return <ErrorState error={doc.error} />;
  return doc.data ? <ModelWorkspace key={id} doc={doc.data} embedded /> : <Loading />;
}

function useViewer(doc: Document) {
  const { orgId } = useOrg();
  const container = useRef<HTMLDivElement>(null);
  const [progress, setProgress] = useState("Laster ned modellen …");
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);
  const [scene, setScene] = useState<{ viewer: IfcViewer; storeys: Storey[]; elements: ElementInfo[] }>();
  const { id, size } = doc;
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    let viewer: IfcViewer | undefined;
    setError(undefined);
    setProgress("Laster ned modellen …");
    const load = async () => {
      const res = await fetch(`/api/orgs/${orgId}/documents/${id}/file`, { credentials: "same-origin", signal });
      if (!res.ok || !res.body) throw new Error(`Kunne ikke laste ned filen (${res.status}).`);
      const total = Number(res.headers.get("content-length")) || size;
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        setProgress(`Laster ned modellen … ${Math.min(100, Math.round((received / Math.max(1, total)) * 100))} %`);
      }
      if (signal.aborted || !container.current) return;
      const data = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
      }
      viewer = new IfcViewer(container.current);
      await viewer.load(data, (msg) => !signal.aborted && setProgress(msg));
      if (!signal.aborted) setScene({ viewer, storeys: viewer.getStoreyList(), elements: viewer.getElements() });
    };
    void load().catch((err) => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Kunne ikke vise modellen.");
    });
    return () => {
      abort.abort();
      viewer?.dispose();
    };
  }, [orgId, id, size, attempt]);
  return { container, progress, error, scene, retry: () => retry((n) => n + 1) };
}

const noHiddenStoreys = new Set<number>();
const tones: Record<RoomTone, string> = { room: "bg-[#ded9cd]", linked: "bg-[#60a797]", attention: "bg-[#e6ab3b]", overdue: "bg-[#d76040]" };
const toolStyle = "flex items-center rounded-xl border border-line bg-panel/95 p-1 shadow-card backdrop-blur";

function ModelWorkspace({ doc, embedded }: { doc: Document; embedded?: boolean }) {
  const { orgId, canEdit } = useOrg();
  const nav = useNavigate();
  const location = useLocation();
  const panel = useAgentPanel();
  const { komponenter, sider, dokumenter } = useLeaseModules();
  const toast = useToast();
  const call = useOrgApi();
  const { confirm, dialog } = useConfirm();
  const summary = useOrgQuery<IfcSummary | null>(`/ifc/summary/${doc.id}`);
  const context = useOrgQuery<ModelContext>(doc.building_id ? `/ifc/context/${doc.building_id}` : null);
  const { container, progress, error, scene, retry } = useViewer(doc);
  const viewer = scene?.viewer;
  const model = useMemo(() => {
    const data = context.data;
    return connectModel(
      scene?.elements ?? [],
      scene?.storeys ?? [],
      data && {
        ...data,
        components: komponenter ? data.components : [],
        documents: dokumenter ? data.documents : [],
        pages: sider ? data.pages : [],
      },
    );
  }, [scene, context.data, komponenter, sider, dokumenter]);

  const [connect, setConnect] = useState(false);
  const [showPanel, setShowPanel] = useState(true);
  const [tab, setTab] = useState<"work" | "model">(doc.building_id ? "work" : "model");
  const [plan, setPlan] = useState(false);
  const [separate, setSeparate] = useState(false);
  const [labels, setLabels] = useState(true);
  const [selectedId, setSelectedId] = useState<number>();
  // Et eksplisitt etasjevalg gir etasjens oppgaver også i bygg med bare én etasje.
  const [floorFilter, setFloorFilter] = useState<Set<number>>();
  const hidden = floorFilter ?? noHiddenStoreys;
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [layer, setLayer] = useState<Layer>("all");
  const [zoomTo, setZoomTo] = useState<number>();
  const pinRoot = useRef<HTMLDivElement>(null);
  const hover = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const selected = selectedId == null ? undefined : model.byId.get(selectedId);
  const storeys = scene?.storeys ?? [];
  const floor = floorFilter && storeys.length - hidden.size === 1 ? storeys.find((s) => !hidden.has(s.id)) : undefined;
  const site = selected ?? { floor: floor ? model.byStorey.get(floor.id) : undefined };
  const work = model.work(site);
  const target = placeOfSelection(site, selected);
  const bim = useMemo(
    () => ({ documentId: doc.id, elementId: selectedId, storey: (selected?.storey || floor?.name)?.slice(0, 200) }),
    [doc.id, selectedId, selected?.storey, floor?.name],
  );
  const today = new Date().toLocaleDateString("sv-SE");
  const base = `/o/${orgId}`;
  const parent = doc.building_id ? `${base}/buildings/${doc.building_id}?tab=bim` : `${base}/documents`;
  const view = viewParams(selectedId, floor?.name);
  const back = doc.building_id ? `${parent}&model=${doc.id}${view ? "&" + view : ""}` : parent;

  const resetFilters = () => {
    setType("");
    setSearch("");
    setLayer("all");
  };
  const showStorey = (id?: number | null) => {
    setFloorFilter(id == null ? undefined : new Set(storeys.filter((s) => s.id !== id).map((s) => s.id)));
  };
  const pick = (item?: Item, focus = false) => {
    setSelectedId(item?.express_id);
    setZoomTo(focus && item?.hasShape ? item.express_id : undefined);
    setLayer("all");
    if (item) setShowPanel(true);
    if (focus && item) {
      setSeparate(false);
      resetFilters();
      if (item.storeyId == null) setPlan(false);
      showStorey(item.storeyId);
    }
  };
  const chooseFloor = (id?: number) => {
    setSeparate(false);
    pick();
    resetFilters();
    showStorey(id);
    if (id == null) setPlan(false);
  };
  const reset = () => {
    chooseFloor();
    setTab(doc.building_id ? "work" : "model");
    setLabels(true);
  };
  const switchView = (top: boolean) => {
    setSeparate(false);
    if (top && !floor && storeys.length) {
      const first = selected?.storeyId ?? storeys.findLast((s) => !hidden.has(s.id) && s.elevation >= 0)?.id ?? storeys.find((s) => !hidden.has(s.id))?.id;
      showStorey(first);
      if (!selected) resetFilters();
    }
    setPlan(top);
  };
  const toggle = (id: number) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    if (next.size >= storeys.length) return toast("Minst én etasje må være synlig.");
    pick();
    resetFilters();
    setFloorFilter(next.size ? next : undefined);
    if (next.size < storeys.length - 1) setPlan(false);
    else setSeparate(false);
  };

  // Åpne lenker fra registeret, agenten og brukerens egne sider, også i en allerede åpen modell.
  useEffect(() => {
    if (!scene) return;
    const params = new URLSearchParams(location.search);
    if (embedded && params.has("model") && params.get("model") !== doc.id) return;
    if (!embedded && panel.open && window.innerWidth < 1024) panel.setOpen(false);
    const id = params.get("element");
    const name = params.get("etasje");
    if (id) {
      const item = model.byId.get(Number(id));
      if (item) pick(item, true);
      else toast("Elementet finnes ikke i denne modellen.", "bad");
    } else if (name) {
      const storey = scene.storeys.find((s) => s.name === name);
      if (storey) chooseFloor(storey.id);
      else toast("Etasjen finnes ikke i denne modellen.", "bad");
    } else if (!embedded && (floorFilter || selected || separate || plan || type || search)) reset();
    // Bytte av fane eller oppdatering av registerdata skal ikke flytte kameraet.
  }, [scene, location.key]);

  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [tab, selectedId, floor?.id, layer]);

  const scope = useMemo(() => {
    const slice = model.items.filter((i) => (i.storeyId == null ? !floorFilter : !hidden.has(i.storeyId)));
    const counts = new Map<string, number>();
    for (const item of slice) counts.set(item.ifc_type, (counts.get(item.ifc_type) ?? 0) + 1);
    const words = normalize(search).split(" ").filter(Boolean);
    const matches = slice.filter((i) => (!type || i.ifc_type === type) && words.every((w) => i.search.includes(w)));

    const visible = new Set<number>();
    const paint = new Map<number, RoomTone>();
    const pins: { item: Item; tone: RoomTone; count: number; score: number }[] = [];
    for (const i of matches) {
      if (!i.hasShape) continue;
      if (
        plan &&
        !type &&
        !search &&
        i.express_id !== selectedId &&
        (/^IfcRoof$/i.test(i.ifc_type) || (["CEILING", "ROOF"].includes(String(i.props?.PredefinedType)) && /^(IfcCovering|IfcSlab)$/i.test(i.ifc_type)))
      )
        continue;
      visible.add(i.express_id);
      if (!i.space && !i.component && i.express_id !== selectedId) continue;
      const local = model.work(i);
      const tone = roomTone(i, local, today);
      if (i.space) paint.set(i.express_id, tone);
      const active = i.express_id === selectedId;
      const linked = !!(i.room || i.part || i.component);
      const count = !linked ? 0 : layer === "all" ? local.tasks.length : layer === "service" ? local.components.filter((c) => serviceDue(c, today)).length : local[layer].length;
      const overview = storeys.length > 1 && !floor && !separate;
      if (!active && !count && (layer !== "all" || !i.space || (overview && tone !== "overdue"))) continue;
      const score = active ? 10 : count ? 6 : tone === "overdue" ? 5 : linked ? 3 : 1;
      pins.push({ item: i, tone, count, score });
    }
    return { matches, counts, visible, paint, pins: pins.sort((a, b) => b.score - a.score).slice(0, 200) };
  }, [model, floorFilter, hidden, type, search, selectedId, layer, plan, today, floor, storeys.length, separate]);
  useLayoutEffect(() => {
    viewer?.show(scope.visible, selectedId ?? null, scope.paint, plan);
    viewer?.setLabels(labels ? pinRoot.current : null);
  }, [viewer, scope, selectedId, plan, labels]);
  // Vent til pekeren roer seg før vi strålesporer store modeller.
  useEffect(() => {
    const host = container.current;
    const tip = hover.current;
    if (!viewer || !host || !tip) return;
    let timer: number | undefined;
    const clear = () => {
      window.clearTimeout(timer);
      tip.hidden = true;
    };
    const move = (e: PointerEvent) => {
      clear();
      if (e.buttons || e.pointerType !== "mouse") return;
      timer = window.setTimeout(() => {
        const item = model.byId.get(viewer.pick(e.clientX, e.clientY) ?? -1);
        if (!item) return;
        const rect = host.getBoundingClientRect();
        tip.textContent = [item.label, item.storey].filter(Boolean).join(" · ");
        tip.hidden = false;
        tip.style.left = `${Math.max(6, Math.min(rect.width - tip.offsetWidth - 6, e.clientX - rect.left + 14))}px`;
        tip.style.top = `${Math.max(6, Math.min(rect.height - tip.offsetHeight - 6, e.clientY - rect.top + 16))}px`;
      }, 140);
    };
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", clear);
    host.addEventListener("pointerdown", clear);
    host.addEventListener("wheel", clear);
    return () => {
      clear();
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", clear);
      host.removeEventListener("pointerdown", clear);
      host.removeEventListener("wheel", clear);
    };
  }, [viewer, container, model, scope, separate]);

  const prevView = useRef<{ viewer: IfcViewer; plan: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!viewer) return;
    viewer.separate(separate);
    viewer.fit(zoomTo, prevView.current?.viewer === viewer && prevView.current.plan === plan);
    prevView.current = { viewer, plan };
  }, [viewer, hidden, type, zoomTo, plan, separate, search]);

  const remove = async () => {
    if (!(await confirm({ title: "Slette BIM-modellen?", message: `«${doc.title}» og indeksen slettes. Etasjer og rom i registeret beholdes.`, confirm: "Slett", danger: true })))
      return;
    try {
      await call(`/documents/${doc.id}`, { method: "DELETE" });
      toast("BIM-modellen er slettet");
      if (!embedded) nav(parent);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Kunne ikke slette modellen.", "bad");
    }
  };
  const noLink = summary.data === null || !doc.building_id;
  const onConnect = () => setConnect(true);
  const locate = ({ item, floor }: { item?: Item; floor?: Storey }) => {
    if (item?.hasShape) pick(item, true);
    else chooseFloor(floor?.id);
  };
  const filtered = !!(search || type || floorFilter || plan || separate || selected || layer !== "all");
  const spaceCount = useMemo(() => model.items.filter((i) => i.space).length, [model]);
  const workAvailable = !!context.data && (!selected || !!target) && (!floor || !!site.floor || !!target);
  const visibleFloors = floorFilter ? storeys.filter((s) => !hidden.has(s.id)).map((s) => s.name).join(", ") : "";
  const activeWork = workAvailable && doc.building_id && (selected || tab === "work") ? workView(work, layer, today) : undefined;
  useSetFocus(target?.type ?? "document", target?.id ?? doc.id, target?.label ?? selected?.label ?? floor?.name ?? doc.title, bim, {
    kind: activeWork?.kind ?? "bim",
    filters: {
      tab: selected ? "element" : tab,
      ...(doc.building_id && { building_id: doc.building_id }),
      ...(visibleFloors && { storey: visibleFloors }),
      ...(type && { ifc_type: type }),
      ...(search.trim() && { q: search.trim() }),
      ...activeWork?.filters,
    },
    summary: [
      plan ? "Plantegning" : "3D",
      ...(visibleFloors && !floor ? [visibleFloors] : []),
      ...(type ? [typeLabel(type)] : []),
      ...(search.trim() ? [`«${search.trim()}»`] : []),
      ...(activeWork?.summary ?? []),
    ],
    count: activeWork?.count ?? (scene && !selected && (type || search) ? scope.matches.length : undefined),
    rowIds: activeWork?.rowIds,
    loading: !scene && !error,
  });
  const inspect = () => {
    setTab("model");
    setShowPanel(true);
    pick();
    requestAnimationFrame(() => scroll.current?.querySelector("input")?.focus());
  };

  return (
    <div className="@container/model flex min-h-0 flex-1 flex-col bg-bg">
      {dialog}
      <header className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-2.5">
        {!embedded && (
          <Link to={back} aria-label="Tilbake til bygget eller arkivet" className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-ink">
            <ArrowLeft className="size-4" />
          </Link>
        )}
        <div className="min-w-0 flex-1">
          {embedded ? (
            <span className="text-[12px] text-muted">
              {viewer?.schema ?? "IFC"} · {formatBytes(doc.size)}
            </span>
          ) : (
            <>
              <Link to={back} className="block truncate text-[11.5px] text-muted hover:text-ink">
                {doc.building_name ?? "Dokumenter"} · BIM
              </Link>
              <h1 className="truncate text-[14px] font-semibold" title={doc.title}>
                {doc.title}
              </h1>
            </>
          )}
        </div>
        {viewer && canEdit && noLink && (
          <Button size="sm" variant="accent" className="hidden @[480px]/model:inline-flex" onClick={onConnect}>
            Koble til Plank
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label="Spør en agent"
          className={cn("relative", (panel.open || panel.unread) && "bg-accent-soft text-accent")}
          onClick={() => panel.setOpen(!panel.open)}
        >
          <Sparkles className="size-4" />
          <span className="hidden @[480px]/model:inline">{panel.unread ? "Nytt svar" : "Agent"}</span>
        </Button>
        <IconButton label={showPanel ? "Skjul innhold" : "Vis innhold"} active={showPanel} onClick={() => setShowPanel(!showPanel)}>
          <PanelRight className="size-4" />
        </IconButton>
        <Menu
          trigger={() => (
            <IconButton label="Modellvalg">
              <Ellipsis className="size-4" />
            </IconButton>
          )}
        >
          {(close) => (
            <>
              <div className="px-3 py-2 text-[12px] text-muted">
                {viewer?.schema ?? "IFC"} · {formatBytes(doc.size)}
              </div>
              {canEdit && viewer && (
                <MenuItem
                  icon={<Layers className="size-4" />}
                  onClick={() => {
                    close();
                    onConnect();
                  }}
                >
                  {noLink ? "Koble til Plank" : "Oppdater indeks og rom"}
                </MenuItem>
              )}
              {summary.data && (
                <MenuItem
                  icon={<Sparkles className="size-4" />}
                  onClick={() => {
                    close();
                    panel.ask(`Gi meg en oversikt over «${doc.title}» med etasjer, rom og elementtyper. Koble funn til oppgaver og sider i Plank.`);
                  }}
                >
                  Analyser modellen
                </MenuItem>
              )}
              {canEdit && (
                <MenuItem
                  danger
                  icon={<Trash2 className="size-4" />}
                  onClick={() => {
                    close();
                    void remove();
                  }}
                >
                  Slett modell
                </MenuItem>
              )}
            </>
          )}
        </Menu>
      </header>
      <div className="flex min-h-0 flex-1 flex-col @[760px]/model:flex-row">
        <div className="@container/stage relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[radial-gradient(ellipse_at_center,var(--panel)_10%,var(--panel-2)_90%)]">
          <div
            className="pointer-events-none absolute inset-0 opacity-45"
            style={{ backgroundImage: "radial-gradient(var(--line-strong) 0.8px, transparent 0.8px)", backgroundSize: "18px 18px" }}
          />
          <div
            ref={container}
            className="absolute inset-x-0 top-14 bottom-10 cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              pointer.current = e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
            }}
            onPointerCancel={() => {
              pointer.current = null;
            }}
            onClick={(e) => {
              if (!viewer || !pointer.current || Math.hypot(e.clientX - pointer.current.x, e.clientY - pointer.current.y) > 4) return;
              const hit = viewer.pick(e.clientX, e.clientY);
              if (hit != null || selected) pick(model.byId.get(hit ?? -1));
            }}
          />
          {viewer && (
            <>
              <div className="pointer-events-none absolute inset-x-0 top-14 bottom-10 z-10">
                <div ref={hover} hidden className="absolute max-w-[min(280px,90%)] truncate rounded-md bg-ink px-2 py-1 text-[12px] text-bg shadow-card" />
              </div>
              <div ref={pinRoot} className="pointer-events-none absolute inset-x-0 top-14 bottom-10 overflow-hidden">
                {labels &&
                  scope.pins.map(({ item, count, tone }) => (
                    <button
                      key={item.express_id}
                      data-pin={item.express_id}
                      title={[item.label, item.storey].filter(Boolean).join(" · ")}
                      onClick={() => pick(item, true)}
                      className={cn(
                        "pointer-events-auto absolute top-0 left-0 flex h-6 max-w-40 items-center gap-1.5 rounded-full border border-line bg-panel/95 px-2 text-[11.5px] font-medium shadow-card hover:border-accent",
                        item === selected && "border-accent bg-accent text-accent-ink",
                      )}
                    >
                      <span className={cn("size-2 shrink-0 rounded-full", item === selected ? "bg-accent-ink" : tones[tone])} />
                      <span className="truncate">{item.label}</span>
                      {!!count && <span className="rounded-full bg-ink px-1 text-[10px] text-bg">{count}</span>}
                    </button>
                  ))}
              </div>
              <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
                <div className={cn(toolStyle, "min-w-0")}>
                  {storeys.length > 0 && (
                    <label className="relative flex min-w-0 items-center gap-1.5 px-1.5 py-1 text-[12px] font-medium">
                      <Layers className="size-3.5 shrink-0 text-muted" />
                      <span className="max-w-44 truncate">{floor?.name ?? (hidden.size ? `${storeys.length - hidden.size} etasjer` : "Hele bygget")}</span>
                      <ChevronDown className="size-3 shrink-0" />
                      <select
                        className="absolute inset-0 w-full cursor-pointer opacity-0"
                        aria-label="Velg etasje"
                        value={floor?.id ?? (hidden.size ? "custom" : "")}
                        onChange={(e) => chooseFloor(Number(e.target.value) || undefined)}
                      >
                        {hidden.size > 0 && !floor && (
                          <option disabled value="custom">
                            {storeys.length - hidden.size} etasjer
                          </option>
                        )}
                        <option value="">Hele bygget</option>
                        {storeys.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <IconButton size="sm" label="Søk i modellen" onClick={inspect}>
                    <Search className="size-4" />
                  </IconButton>
                </div>
                <div className={toolStyle}>
                  {[false, true].map((top) => (
                    <button
                      key={String(top)}
                      onClick={() => switchView(top)}
                      aria-pressed={!separate && plan === top}
                      className={cn(
                        "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium",
                        !separate && plan === top ? "bg-ink text-bg" : "text-muted hover:text-ink",
                      )}
                    >
                      {top ? <Scan className="size-3.5" /> : <Box className="size-3.5" />}
                      {top ? "Plan" : "3D"}
                    </button>
                  ))}
                  {storeys.length > 1 && (
                    <button
                      aria-label="Skill etasjene"
                      title="Skill etasjene"
                      aria-pressed={separate}
                      onClick={() => {
                        chooseFloor();
                        setSeparate(!separate);
                      }}
                      className={cn("flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] font-medium", separate ? "bg-ink text-bg" : "text-muted hover:text-ink")}
                    >
                      <Layers3 className="size-3.5" />
                      <span className="hidden @[465px]/stage:inline">Del opp</span>
                    </button>
                  )}
                </div>
              </div>
              <div className={cn(toolStyle, "absolute top-1/2 right-3 -translate-y-1/2 flex-col")}>
                <IconButton size="sm" label="Zoom inn" onClick={() => viewer.zoom(1.35)}>
                  <Plus className="size-4" />
                </IconButton>
                <IconButton size="sm" label="Zoom ut" onClick={() => viewer.zoom(1 / 1.35)}>
                  <Minus className="size-4" />
                </IconButton>
                <IconButton size="sm" label="Tilpass visning" onClick={() => viewer.fit()}>
                  <Maximize className="size-3.5" />
                </IconButton>
                <IconButton size="sm" label={labels ? "Skjul merker" : "Vis merker"} onClick={() => setLabels(!labels)}>
                  {labels ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                </IconButton>
              </div>
              {!scope.visible.size && (
                <div className="absolute inset-0 m-auto flex h-fit w-fit flex-col items-center gap-2 text-[13px] text-muted">
                  Ingen synlig geometri
                  <Button size="sm" onClick={reset}>
                    Vis hele bygget
                  </Button>
                </div>
              )}
              <div className="absolute inset-x-3 bottom-2 flex items-center gap-3 text-[11.5px] text-ink-2">
                {filtered && (
                  <Button size="sm" icon={<RotateCcw className="size-3.5" />} onClick={reset}>
                    Nullstill
                  </Button>
                )}
                {scope.paint.size && context.data ? (
                  <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
                    {(
                      [
                        ["linked", "Koblet"],
                        ["attention", "Oppfølging"],
                        ["overdue", "Forfalt / kritisk"],
                      ] as const
                    ).map(([k, label]) => (
                      <span key={k} className="inline-flex items-center gap-1">
                        <span className={cn("size-2 rounded-full", tones[k])} />
                        {label}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="truncate">{type ? typeLabel(type) : plan ? "Dra for å flytte" : "Dra for å rotere · Klikk for detaljer"}</span>
                )}
              </div>
            </>
          )}
          {!viewer && (
            <div className="absolute inset-0 flex items-center justify-center p-5">
              <div className="flex max-w-sm flex-wrap items-center gap-2.5 rounded-xl border border-line bg-panel px-4 py-3 text-[13px] text-ink-2 shadow-card">
                {error ? (
                  <>
                    <span role="alert">{error}</span>
                    <Button onClick={retry} size="sm">
                      Prøv igjen
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="size-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                    {progress}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        {showPanel && viewer && (
          <aside className="flex h-[40%] min-h-0 shrink-0 flex-col border-t border-line bg-panel @[760px]/model:h-full @[760px]/model:w-[276px] @[880px]/model:w-[310px] @[760px]/model:border-t-0 @[760px]/model:border-l">
            <div className="flex items-center gap-4 border-b border-line px-4">
              {(["work", "model"] as const).map((key) => (
                <button
                  key={key}
                  aria-pressed={tab === key && !selected}
                  onClick={() => {
                    setTab(key);
                    pick();
                    resetFilters();
                  }}
                  className={cn("border-b-2 py-3 text-[13px] font-medium", tab === key && !selected ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink")}
                >
                  {key === "work" ? "I Plank" : "Utforsk"}
                </button>
              ))}
              <IconButton className="ml-auto" size="sm" label="Lukk innhold" onClick={() => setShowPanel(false)}>
                <X className="size-4" />
              </IconButton>
            </div>
            <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto p-4">
              {selected || tab === "work" ? (
                <>
                  {selected ? (
                    <Selection viewerDocument={doc.id} key={selected.express_id} item={selected} viewer={viewer} onBack={() => pick()} />
                  ) : (
                    <>
                      <h2 className="text-[16px] font-semibold break-words">{floor?.name ?? doc.building_name ?? doc.title}</h2>
                      <p className="mt-0.5 mb-3 text-[12px] text-muted">
                        {floor ? `${scope.matches.filter((i) => i.space).length} rom og soner` : `${storeys.length} etasjer · ${spaceCount} rom og soner`} ·{" "}
                        {formatNumber(scope.matches.length)} elementer
                      </p>
                      {noLink && !summary.isLoading && (
                        <div className="mb-3 text-[12.5px] leading-relaxed text-ink-2">
                          <p className="mb-2">
                            {!canEdit
                              ? "Denne modellen er ikke koblet til Plank ennå."
                              : !doc.building_id
                                ? "Velg et bygg for å hente inn oppgaver og dokumentasjon."
                                : "Koble til for å gjøre modellen søkbar for agentene og importere rom."}
                          </p>
                          {canEdit ? (
                            <Button size="sm" variant="accent" className="@[480px]/model:hidden" onClick={onConnect}>
                              Koble til Plank
                            </Button>
                          ) : null}
                        </div>
                      )}
                      {summary.data && (
                        <div className="mb-3 flex items-center gap-1 text-[11.5px] text-ok">
                          <Check className="size-3.5" />
                          Søkbar for agentene
                        </div>
                      )}
                    </>
                  )}
                  <ModelActions doc={doc} context={context.data} site={site} item={selected} onConnect={onConnect} />
                  {summary.error && (
                    <button onClick={() => void summary.refetch()} className="mt-2 text-[12px] text-bad underline">
                      Kunne ikke hente modellstatus. Prøv igjen
                    </button>
                  )}
                  {context.error && (
                    <div className="mt-3 text-[12px] text-bad">
                      Kunne ikke hente innhold.{" "}
                      <button className="underline" onClick={() => void context.refetch()}>
                        Prøv igjen
                      </button>
                    </div>
                  )}
                  {context.isLoading && <Loading />}
                  {workAvailable && doc.building_id && (
                    <div className="mt-4 border-t border-line pt-4">
                      <ModelWork
                        key={`${selectedId ?? floor?.name ?? "all"}-${location.key}`}
                        building={doc.building_id}
                        model={model}
                        work={work}
                        layer={layer}
                        onLayer={setLayer}
                        selected={selectedId}
                        today={today}
                        onLocate={locate}
                      />
                    </div>
                  )}
                  {!selected && floor && !site.floor && doc.building_id && <p className="mt-3 text-[12px] text-muted">Etasjen er ikke koblet til bygget ennå.</p>}
                  {!selected && (
                    <Button className="mt-4 w-full" size="sm" onClick={inspect} icon={<Search className="size-3.5" />}>
                      Finn rom eller element
                    </Button>
                  )}
                </>
              ) : (
                <Explorer
                  storeys={storeys}
                  hidden={hidden}
                  floor={floor}
                  onFloor={chooseFloor}
                  toggle={toggle}
                  type={type}
                  onType={setType}
                  counts={scope.counts}
                  matches={scope.matches}
                  search={search}
                  onSearch={setSearch}
                  onPick={(i) => pick(i, true)}
                />
              )}
            </div>
          </aside>
        )}
      </div>
      {connect && viewer && canEdit && <ConnectModel doc={doc} viewer={viewer} model={model} summary={summary.data} onClose={() => setConnect(false)} />}
    </div>
  );
}
