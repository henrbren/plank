import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  ArrowUpDown,
  Box,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Ellipsis,
  FileText,
  Folder,
  FolderInput,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  House,
  Inbox,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  List,
  MapPinOff,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Truck,
  Upload,
  X,
} from "lucide-react";
import { DOCUMENT_KINDS, type DocumentKind, type DocumentPlace, type DocumentRow, type DocumentTag, type SearchHit } from "@shared/types";
import { useAgentPanel, useOrg, useOrgApi, useOrgQuery, useSetFocus } from "@/lib/app";
import { formatDate } from "@/lib/format";
import { useProgressive } from "@/lib/progressive";
import { Button, IconButton, Input, Menu, MenuItem, Modal, Skeleton, cn, useConfirm, useToast } from "@/components/ui";
import { LocationPicker, UploadModal, type LocationValue, type UploadDefaults } from "@/components/forms";
import { AiCoverage, AiStateIcon, useAiActions } from "./ai";
import { DocumentInspector } from "./Inspector";
import { CollectionOverview } from "./Overview";
import { SuggestDocumentsModal, SuggestFoldersModal } from "./suggest";
import { TagChip, TagFormModal, TagPicker, type TagState } from "./tags";
import { DocumentViewer } from "./Viewer";
import { documentFocus } from "./focus";
import {
  AI_LABEL,
  SORTS,
  aiBusy,
  countLabel,
  fileTypeOf,
  inSection,
  matchesText,
  needsAi,
  parseSection,
  placesOf,
  sameSection,
  sectionKey,
  sortRows,
  tagHex,
  tagSoft,
  useAiStatus,
  useDocumentRows,
  useDocumentTags,
  type Section,
  type SortKey,
} from "./model";

// ─── Små hjelpere ────────────────────────────────────────────────────────────

const DRAG_TYPE = "application/x-plank-documents";

function stored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function useStored<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => stored(key, fallback, allowed));
  const set = useCallback(
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* ignorer */
      }
    },
    [key],
  );
  return [value, set];
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

function modalOpen(): boolean {
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
}

/** Uthever «treff» i utdrag fra innholdssøket */
function Snippet({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className}>
      {text.split(/(«[^»]*»)/).map((part, i) =>
        part.startsWith("«") && part.endsWith("»") ? (
          <mark key={i} className="rounded-sm bg-accent-soft px-0.5 text-ink">
            {part.slice(1, -1)}
          </mark>
        ) : (
          part
        ),
      )}
    </span>
  );
}

function TypeBadge({ row, className }: { row: Pick<DocumentRow, "filename" | "mime">; className?: string }) {
  const t = fileTypeOf(row.filename, row.mime);
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center rounded px-1 py-px text-[9.5px] font-bold tracking-wide text-white", className)} style={{ backgroundColor: t.hex }}>
      {t.label}
    </span>
  );
}

function placeOf(row: DocumentRow): string {
  return row.building_name ?? row.property_name ?? "Uten plassering";
}

// ─── Utvalget i sidepanelet ──────────────────────────────────────────────────

interface Counts {
  all: number;
  recent: number;
  ai: number;
  untagged: number;
  loose: number;
  tag: Map<string, number>;
  building: Map<string, number>;
  property: Map<string, number>;
  kind: Map<DocumentKind, number>;
}

function countRows(rows: DocumentRow[], catalog: DocumentPlace[]): Counts {
  const now = Date.now();
  const c: Counts = { all: rows.length, recent: 0, ai: 0, untagged: 0, loose: 0, tag: new Map(), building: new Map(), property: new Map(), kind: new Map() };
  const propLevel = new Map<string, number>();
  const bump = <K,>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const r of rows) {
    if (now - r.created_at < 30 * 86_400_000) c.recent++;
    if (needsAi(r.ai) || aiBusy(r.ai)) c.ai++;
    if (r.tag_ids.length === 0) c.untagged++;
    if (!r.property_id && !r.building_id) c.loose++;
    for (const t of r.tag_ids) bump(c.tag, t);
    if (r.building_id) bump(c.building, r.building_id);
    else if (r.property_id) bump(propLevel, r.property_id);
    if (r.property_id) bump(c.property, r.property_id);
    bump(c.kind, r.kind);
  }
  // Et bygg viser også dokumentene som ligger på eiendommen uten bygg
  for (const p of catalog) {
    if (p.kind === "building" && p.property_id && propLevel.has(p.property_id)) c.building.set(p.id, (c.building.get(p.id) ?? 0) + propLevel.get(p.property_id)!);
  }
  return c;
}

function NavItem({
  active,
  icon,
  label,
  count,
  onClick,
  tone,
  dropTarget,
  onDropDocs,
  menu,
  indent,
  title,
}: {
  active: boolean;
  icon: ReactNode;
  label: ReactNode;
  count?: number;
  onClick: () => void;
  tone?: "accent";
  /** Dokumenter kan slippes her */
  dropTarget?: boolean;
  onDropDocs?: (ids: string[]) => void;
  menu?: ReactNode;
  indent?: boolean;
  title?: string;
}) {
  const [over, setOver] = useState(false);
  const accepts = (e: DragEvent) => Boolean(onDropDocs) && e.dataTransfer.types.includes(DRAG_TYPE);
  return (
    <div
      className={cn(
        "group/nav relative flex items-center rounded-lg transition-colors",
        active ? "bg-panel-2 text-ink" : "text-ink-2 hover:bg-panel-2/60 hover:text-ink",
        dropTarget && "ring-1 ring-accent/30 ring-inset",
        over && "bg-accent-soft text-ink ring-2 ring-accent",
      )}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        try {
          const ids = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as string[];
          if (ids.length) onDropDocs?.(ids);
        } catch {
          /* ignorer */
        }
      }}
    >
      <button type="button" onClick={onClick} title={title} className={cn("flex h-8 min-w-0 flex-1 items-center gap-2.5 px-2.5 text-left text-[13.5px]", indent && "pl-7", active && "font-medium")}>
        <span className={cn("flex size-4 shrink-0 items-center justify-center", tone === "accent" ? "text-accent" : "text-muted")}>{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count != null && <span className={cn("text-[12px] tabular-nums", tone === "accent" && count > 0 ? "font-semibold text-accent" : "text-muted", menu && "group-hover/nav:invisible")}>{count.toLocaleString("nb-NO")}</span>}
      </button>
      {menu && <div className="absolute right-1 hidden group-hover/nav:block has-[[aria-expanded]]:block">{menu}</div>}
    </div>
  );
}

function NavHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-5 mb-1 flex h-6 items-center justify-between px-2.5">
      <span className="text-[11px] font-semibold tracking-[0.06em] text-muted uppercase">{children}</span>
      {action}
    </div>
  );
}

function ExplorerNav({
  section,
  onSection,
  counts,
  tags,
  catalog,
  canEdit,
  dragging,
  onDropDocs,
  onNewTag,
  onEditTag,
  onFindDocs,
  onDeleteTag,
  onSuggestFolders,
}: {
  section: Section;
  onSection: (s: Section) => void;
  counts: Counts;
  tags: DocumentTag[];
  catalog: DocumentPlace[];
  canEdit: boolean;
  dragging: boolean;
  onDropDocs: (tag: DocumentTag, ids: string[]) => void;
  onNewTag: () => void;
  onEditTag: (tag: DocumentTag) => void;
  onFindDocs: (tag: DocumentTag) => void;
  onDeleteTag: (tag: DocumentTag) => void;
  onSuggestFolders: () => void;
}) {
  const is = (s: Section) => sameSection(section, s);
  const properties = catalog.filter((p) => p.kind === "property");
  const buildingsOf = useMemo(() => {
    const m = new Map<string, DocumentPlace[]>();
    for (const b of catalog) if (b.kind === "building" && b.property_id) m.set(b.property_id, [...(m.get(b.property_id) ?? []), b]);
    return m;
  }, [catalog]);
  const currentProperty = section.type === "property" ? section.id : section.type === "building" ? catalog.find((p) => p.kind === "building" && p.id === section.id)?.property_id : null;
  const [open, setOpen] = useState<Set<string>>(() => new Set(currentProperty ? [currentProperty] : []));
  useEffect(() => {
    if (currentProperty) setOpen((cur) => (cur.has(currentProperty) ? cur : new Set([...cur, currentProperty])));
  }, [currentProperty]);
  const [placeQ, setPlaceQ] = useState("");
  const needle = placeQ.trim().toLocaleLowerCase("nb");
  const shownProps = properties.filter((p) => {
    const has = (counts.property.get(p.id) ?? 0) > 0 || !p.files_ready;
    if (!has) return false;
    if (!needle) return true;
    return [p.name, p.address, p.number, ...(buildingsOf.get(p.id) ?? []).flatMap((b) => [b.name, b.address, b.number, ...(b.unit_numbers ?? [])])].join(" ").toLocaleLowerCase("nb").includes(needle);
  });
  const placeList = useProgressive(shownProps.length, needle, 100);
  const currentAt = currentProperty ? shownProps.findIndex((p) => p.id === currentProperty) : -1;
  const { showUpTo } = placeList;
  useEffect(() => {
    if (currentAt >= 0) showUpTo(currentAt);
  }, [currentAt, showUpTo]);
  const kinds = (Object.keys(DOCUMENT_KINDS) as DocumentKind[]).filter((k) => (counts.kind.get(k) ?? 0) > 0);

  return (
    <nav className="flex flex-col px-2 pt-3 pb-24" aria-label="Dokumentutvalg">
      <NavItem active={is({ type: "all" })} icon={<FileText className="size-4" />} label="Alle dokumenter" count={counts.all} onClick={() => onSection({ type: "all" })} />
      <NavItem active={is({ type: "recent" })} icon={<Clock className="size-4" />} label="Nylig lagt til" count={counts.recent} onClick={() => onSection({ type: "recent" })} />
      {counts.ai > 0 && <NavItem active={is({ type: "ai" })} icon={<Sparkles className="size-4" />} label="Ikke lest av AI" count={counts.ai} tone="accent" onClick={() => onSection({ type: "ai" })} />}

      <NavHeading
        action={
          canEdit && (
            <IconButton label="Ny mappe" size="sm" className="size-6" onClick={onNewTag}>
              <Plus className="size-3.5" />
            </IconButton>
          )
        }
      >
        Mapper
      </NavHeading>
      {tags.map((tag) => (
        <NavItem
          key={tag.id}
          active={is({ type: "tag", id: tag.id })}
          icon={<Folder className="size-4" style={{ color: tagHex(tag.color), fill: `color-mix(in srgb, ${tagHex(tag.color)} 22%, transparent)` }} />}
          label={tag.name}
          title={tag.description ?? undefined}
          count={counts.tag.get(tag.id) ?? 0}
          onClick={() => onSection({ type: "tag", id: tag.id })}
          dropTarget={dragging && canEdit}
          onDropDocs={canEdit ? (ids) => onDropDocs(tag, ids) : undefined}
          menu={
            canEdit ? (
              <Menu
                trigger={(o) => (
                  <IconButton label={`Valg for ${tag.name}`} size="sm" className="size-6 bg-panel-2" aria-expanded={o || undefined}>
                    <Ellipsis className="size-3.5" />
                  </IconButton>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem icon={<Sparkles className="size-4" />} onClick={() => (close(), onFindDocs(tag))}>
                      Finn dokumenter med AI
                    </MenuItem>
                    <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), onEditTag(tag))}>
                      Endre mappen
                    </MenuItem>
                    <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), onDeleteTag(tag))}>
                      Slett mappen
                    </MenuItem>
                  </>
                )}
              </Menu>
            ) : undefined
          }
        />
      ))}
      {tags.length > 0 && counts.untagged > 0 && <NavItem active={is({ type: "untagged" })} icon={<Inbox className="size-4" />} label="Uten mappe" count={counts.untagged} onClick={() => onSection({ type: "untagged" })} />}
      {tags.length === 0 && (
        <div className="mx-1 mt-1 rounded-xl border border-dashed border-line-strong p-3">
          <p className="text-[12.5px] leading-relaxed text-ink-2">Mapper samler dokumenter på tvers av bygg – som «Brannsikring» eller «Serviceavtaler». Ett dokument kan ligge i flere.</p>
          {canEdit && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {counts.all >= 2 && (
                <Button size="sm" variant="accent" icon={<Sparkles className="size-3.5" />} onClick={onSuggestFolders}>
                  Foreslå med AI
                </Button>
              )}
              <Button size="sm" icon={<FolderPlus className="size-3.5" />} onClick={onNewTag}>
                Ny mappe
              </Button>
            </div>
          )}
        </div>
      )}

      {(shownProps.length > 0 || counts.loose > 0 || needle) && (
        <>
          <NavHeading>Steder</NavHeading>
          {properties.length > 10 && (
            <div className="mb-1 px-1">
              <Input value={placeQ} onChange={(e) => setPlaceQ(e.target.value)} placeholder="Finn eiendom eller bygg" className="h-7.5 text-[12.5px]" aria-label="Finn eiendom eller bygg" />
            </div>
          )}
          {shownProps.slice(0, placeList.shown).map((p) => {
            const buildings = (buildingsOf.get(p.id) ?? []).filter((b) => (counts.building.get(b.id) ?? 0) > 0 || !b.files_ready);
            const expanded = open.has(p.id) || Boolean(needle);
            return (
              <div key={p.id}>
                <div className="flex items-center">
                  {buildings.length > 0 ? (
                    <button
                      type="button"
                      aria-label={expanded ? "Skjul bygg" : "Vis bygg"}
                      aria-expanded={expanded}
                      onClick={() => setOpen((cur) => {
                        const next = new Set(cur);
                        if (next.has(p.id)) next.delete(p.id);
                        else next.add(p.id);
                        return next;
                      })}
                      className="flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-panel-2 hover:text-ink"
                    >
                      {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                    </button>
                  ) : (
                    <span className="size-6 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <NavItem
                      active={is({ type: "property", id: p.id })}
                      icon={<House className="size-4" />}
                      label={p.name}
                      title={p.address ?? undefined}
                      count={!p.files_ready && !(counts.property.get(p.id) ?? 0) ? undefined : counts.property.get(p.id) ?? 0}
                      onClick={() => onSection({ type: "property", id: p.id })}
                    />
                  </div>
                </div>
                {expanded &&
                  buildings.map((b) => (
                    <div key={b.id} className="pl-6">
                      <NavItem
                        active={is({ type: "building", id: b.id })}
                        icon={<Building2 className="size-4" />}
                        label={b.name}
                        count={counts.building.get(b.id) ?? 0}
                        onClick={() => onSection({ type: "building", id: b.id })}
                      />
                    </div>
                  ))}
              </div>
            );
          })}
          {placeList.more && <div ref={placeList.sentinel} className="h-px" aria-hidden />}
          {counts.loose > 0 && (
            <div className="pl-6">
              <NavItem active={is({ type: "loose" })} icon={<MapPinOff className="size-4" />} label="Uten plassering" count={counts.loose} onClick={() => onSection({ type: "loose" })} />
            </div>
          )}
        </>
      )}

      {kinds.length > 1 && (
        <>
          <NavHeading>Typer</NavHeading>
          {kinds.map((k) => (
            <NavItem key={k} active={is({ type: "kind", kind: k })} icon={<Layers className="size-4" />} label={DOCUMENT_KINDS[k]} count={counts.kind.get(k)} onClick={() => onSection({ type: "kind", kind: k })} />
          ))}
        </>
      )}
    </nav>
  );
}

// ─── Kort og rader ───────────────────────────────────────────────────────────

interface ItemProps {
  row: DocumentRow;
  tagsById: Map<string, DocumentTag>;
  snippet?: string;
  selected: boolean;
  selecting: boolean;
  active: boolean;
  canEdit: boolean;
  onPick: (e: ReactMouseEvent | ReactKeyboardEvent, id: string) => void;
  onCheck: (e: ReactMouseEvent, id: string) => void;
  onOpen: (id: string) => void;
  onDragStart: (e: DragEvent, id: string) => void;
  onDragEnd: () => void;
  onReadAi: (id: string) => void;
}

function itemKeys(e: ReactKeyboardEvent, props: ItemProps) {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter") {
    e.preventDefault();
    props.onOpen(props.row.id);
  } else if (e.key === " ") {
    e.preventDefault();
    props.onCheck(e as unknown as ReactMouseEvent, props.row.id);
  }
}

function Check2({ on, visible, onClick, label }: { on: boolean; visible: boolean; onClick: (e: ReactMouseEvent) => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={label}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-md border transition-opacity",
        on ? "border-accent bg-accent text-accent-ink" : "border-line-strong bg-panel/95 text-transparent hover:border-ink-2",
        visible || on ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
      )}
    >
      <Check className="size-3.5" strokeWidth={3} />
    </button>
  );
}

function Paper({ row, snippet }: { row: DocumentRow; snippet?: string }) {
  const lines = [92, 78, 86, 64, 88, 72, 50];
  return (
    <div className="absolute inset-x-4 top-3.5 bottom-0 overflow-hidden rounded-t-[5px] border border-b-0 border-line bg-panel px-3 pt-2.5 shadow-[0_1px_3px_rgb(0_0_0/0.06)]">
      <div className="mb-1.5 flex items-center gap-1.5">
        <TypeBadge row={row} />
        <span className="truncate text-[9.5px] font-medium text-muted">{DOCUMENT_KINDS[row.kind]}</span>
      </div>
      {snippet ? (
        <Snippet text={snippet} className="line-clamp-5 text-[10.5px] leading-[1.45] text-ink-2" />
      ) : row.summary ? (
        <p className="line-clamp-5 text-[10.5px] leading-[1.45] text-ink-2">{row.summary}</p>
      ) : (
        <div className="flex flex-col gap-[5px] pt-0.5" aria-hidden>
          {lines.map((w, i) => (
            <span key={i} className="h-[4px] rounded-full bg-line" style={{ width: `${w}%` }} />
          ))}
        </div>
      )}
    </div>
  );
}

function Thumb({ row, snippet, orgId }: { row: DocumentRow; snippet?: string; orgId: string }) {
  const type = fileTypeOf(row.filename, row.mime);
  if (type.family === "image" && row.mime !== "image/svg+xml" && row.mime !== "image/heic" && !snippet) {
    return <img src={`/api/orgs/${orgId}/documents/${row.id}/file`} alt="" loading="lazy" decoding="async" className="size-full object-cover" />;
  }
  if (type.family === "model") {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1.5 text-[#2b9a96]">
        <Box className="size-9" strokeWidth={1.25} />
        <span className="text-[10.5px] font-semibold tracking-wide">BIM-MODELL</span>
      </div>
    );
  }
  return <Paper row={row} snippet={snippet} />;
}

function AiCorner({ row }: { row: DocumentRow }) {
  if (row.ai === "model" || row.ai === "unreadable") return null;
  return (
    <span
      title={AI_LABEL[row.ai]}
      className={cn(
        "flex h-5.5 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium shadow-[0_1px_2px_rgb(0_0_0/0.08)]",
        row.ai === "done" ? "bg-panel/95 text-accent" : row.ai === "error" ? "bg-bad-soft text-bad" : "bg-panel/95 text-accent",
      )}
    >
      <AiStateIcon state={row.ai} className="size-3" />
      {aiBusy(row.ai) && <span>{row.ai === "processing" ? "Leser" : "I kø"}</span>}
    </span>
  );
}

function TagDots({ ids, tagsById, max = 3 }: { ids: string[]; tagsById: Map<string, DocumentTag>; max?: number }) {
  const tags = ids.map((id) => tagsById.get(id)).filter((t): t is DocumentTag => Boolean(t));
  if (!tags.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {tags.slice(0, max).map((t) => (
        <TagChip key={t.id} tag={t} size="sm" />
      ))}
      {tags.length > max && <span className="text-[11px] text-muted">+{tags.length - max}</span>}
    </div>
  );
}

function DocCard(props: ItemProps & { orgId: string }) {
  const { row, snippet, selected, selecting, active, canEdit, tagsById, orgId } = props;
  return (
    <div
      role="button"
      tabIndex={0}
      data-doc={row.id}
      aria-selected={selected}
      draggable={canEdit}
      onDragStart={(e) => props.onDragStart(e, row.id)}
      onDragEnd={props.onDragEnd}
      onClick={(e) => props.onPick(e, row.id)}
      onDoubleClick={() => props.onOpen(row.id)}
      onKeyDown={(e) => itemKeys(e, props)}
      className={cn(
        "group relative flex cursor-default flex-col overflow-hidden rounded-xl border bg-panel text-left outline-none transition-[border-color,box-shadow] select-none [contain-intrinsic-size:auto_236px] [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-accent/40",
        selected ? "border-accent ring-2 ring-accent/25" : active ? "border-ink/40 shadow-pop" : "border-line hover:border-line-strong hover:shadow-[0_2px_10px_rgb(0_0_0/0.05)]",
      )}
    >
      <div className="relative h-32 overflow-hidden border-b border-line bg-panel-2">
        <Thumb row={row} snippet={snippet} orgId={orgId} />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-panel-2/90 to-transparent" />
        <div className="absolute top-2 left-2">
          <Check2 on={selected} visible={selecting} onClick={(e) => props.onCheck(e, row.id)} label={`Velg ${row.title}`} />
        </div>
        <div className="absolute top-2 right-2">
          <AiCorner row={row} />
        </div>
        {needsAi(row.ai) && canEdit && !selecting && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              props.onReadAi(row.id);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute bottom-2 left-1/2 inline-flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent px-3 text-[12px] font-medium whitespace-nowrap text-accent-ink opacity-0 shadow-pop transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          >
            <Sparkles className="size-3.5" />
            {row.ai === "error" ? "Prøv igjen" : "Les med AI"}
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 px-3 pt-2.5 pb-3">
        <div className="line-clamp-2 text-[13.5px] leading-snug font-medium break-words" title={row.title}>
          {row.title}
        </div>
        <div className="flex min-w-0 items-center gap-1 text-[11.5px] text-muted">
          <span className="truncate">{placeOf(row)}</span>
          <span className="shrink-0">· {formatDate(row.created_at)}</span>
        </div>
        <div className="mt-auto pt-1">
          <TagDots ids={row.tag_ids} tagsById={tagsById} max={2} />
        </div>
      </div>
    </div>
  );
}

function DocListRow(props: ItemProps & { cols: { tags: boolean; place: boolean; date: boolean } }) {
  const { row, snippet, selected, selecting, active, canEdit, tagsById, cols } = props;
  return (
    <div
      role="button"
      tabIndex={0}
      data-doc={row.id}
      aria-selected={selected}
      draggable={canEdit}
      onDragStart={(e) => props.onDragStart(e, row.id)}
      onDragEnd={props.onDragEnd}
      onClick={(e) => props.onPick(e, row.id)}
      onDoubleClick={() => props.onOpen(row.id)}
      onKeyDown={(e) => itemKeys(e, props)}
      className={cn(
        "group flex cursor-default items-center gap-3 border-b border-line px-3 py-2 outline-none select-none last:border-b-0 [contain-intrinsic-size:auto_52px] [content-visibility:auto] focus-visible:bg-panel-2",
        selected ? "bg-accent-soft/60" : active ? "bg-panel-2" : "hover:bg-panel-2/60",
      )}
    >
      <Check2 on={selected} visible={selecting} onClick={(e) => props.onCheck(e, row.id)} label={`Velg ${row.title}`} />
      <TypeBadge row={row} className="w-9 py-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13.5px] font-medium">{row.title}</span>
          {row.ai === "done" ? null : <AiStateIcon state={row.ai} className="shrink-0" />}
        </div>
        {snippet ? (
          <Snippet text={snippet} className="line-clamp-1 text-[12px] text-muted" />
        ) : (
          <div className="truncate text-[12px] text-muted">{row.summary ?? DOCUMENT_KINDS[row.kind]}</div>
        )}
      </div>
      {cols.tags && (
        <div className="hidden w-48 shrink-0 justify-end sm:flex">
          <TagDots ids={row.tag_ids} tagsById={tagsById} max={2} />
        </div>
      )}
      {cols.place && <div className="w-40 shrink-0 truncate text-[12.5px] text-ink-2">{placeOf(row)}</div>}
      {cols.date && <div className="w-20 shrink-0 text-right text-[12.5px] text-muted tabular-nums">{formatDate(row.created_at)}</div>}
      {needsAi(row.ai) && canEdit && !selecting ? (
        <button
          type="button"
          title="Les med AI"
          aria-label="Les med AI"
          onClick={(e) => {
            e.stopPropagation();
            props.onReadAi(row.id);
          }}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-accent opacity-60 hover:bg-accent-soft group-hover:opacity-100"
        >
          <Sparkles className="size-3.5" />
        </button>
      ) : (
        <span className="size-7 shrink-0" />
      )}
    </div>
  );
}

function unitLabel(units: string[] | undefined): string | null {
  if (!units?.length) return null;
  if (units.length === 1) return `Boenhet ${units[0]}`;
  return `${units.slice(0, 3).join(", ")}${units.length > 3 ? ` · ${units.length} boenheter` : ""}`;
}

// ─── Flytt flere ─────────────────────────────────────────────────────────────

function MoveModal({ open, onClose, ids }: { open: boolean; onClose: () => void; ids: string[] }) {
  const call = useOrgApi();
  const toast = useToast();
  const [loc, setLoc] = useState<LocationValue>({ property_id: "", building_id: "", part_id: "", floor_id: "", room_id: "" });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  useEffect(() => {
    if (open) setLoc({ property_id: "", building_id: "", part_id: "", floor_id: "", room_id: "" });
  }, [open]);
  const save = async () => {
    setBusy(true);
    let ok = 0;
    try {
      for (const [i, id] of ids.entries()) {
        setProgress(`${i + 1} av ${ids.length}`);
        await call(`/documents/${id}`, { method: "PATCH", body: { property_id: loc.property_id || null, building_id: loc.building_id || null, part_id: loc.part_id || null, floor_id: loc.floor_id || null, room_id: loc.room_id || null } }, i === ids.length - 1);
        ok++;
      }
      toast(`Flyttet ${countLabel(ok)}`, "ok");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke flytte", "bad");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Flytt ${countLabel(ids.length)}`}
      footer={
        <>
          {progress && <span className="mr-auto self-center text-[12.5px] text-muted">{progress}</span>}
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Flytt
          </Button>
        </>
      }
    >
      <p className="mb-4 text-[13.5px] text-ink-2">Velg hvor dokumentene hører hjemme. Mappene de ligger i, endres ikke.</p>
      <LocationPicker value={loc} onChange={setLoc} />
    </Modal>
  );
}

// ─── Utforskeren ─────────────────────────────────────────────────────────────

type Tab = "files" | "overview";
type View = "grid" | "list";
const VIEWS = ["grid", "list"] as const;
const SORT_KEYS = SORTS.map((s) => s.value);

interface SectionInfo {
  title: string;
  subtitle?: ReactNode;
  icon: ReactNode;
  tag?: DocumentTag;
}

export function DocumentExplorer() {
  const { orgId, canEdit } = useOrg();
  const call = useOrgApi();
  const toast = useToast();
  const panel = useAgentPanel();
  const { confirm, dialog } = useConfirm();
  const { process } = useAiActions();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const legacyProperty = params.get("eiendom");
  const sectionParam = params.get("vis") ?? (legacyProperty ? `property:${legacyProperty}` : null);
  const section = useMemo(() => parseSection(sectionParam), [sectionParam]);
  const sKey = sectionKey(section);
  const tab: Tab = params.get("fane") === "oversikt" ? "overview" : "files";
  const viewerId = params.get("dok");

  const rowsQ = useDocumentRows();
  const tagsQ = useDocumentTags();
  // Stedslista er stor hos store kunder og står i «henter» så lenge Boligmappa-overføringen varer. Sjelden er nok.
  const catalogQ = useOrgQuery<DocumentPlace[]>("/documents/catalog", {
    staleTime: 30_000,
    refetchInterval: (q) => ((q.state.data as DocumentPlace[] | undefined)?.some((p) => !p.files_ready) ? 30_000 : false),
  });
  const agents = useOrgQuery<{ id: string; template: string | null }[]>("/agents", { staleTime: 60_000 });
  const rows = useMemo(() => rowsQ.data ?? [], [rowsQ.data]);
  const tags = useMemo(() => tagsQ.data ?? [], [tagsQ.data]);
  const catalog = useMemo(() => catalogQ.data ?? [], [catalogQ.data]);
  const tagsById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const places = useMemo(() => placesOf(catalog), [catalog]);
  const counts = useMemo(() => countRows(rows, catalog), [rows, catalog]);
  const working = counts.ai > 0 && rows.some((r) => aiBusy(r.ai));
  const aiStatus = useAiStatus(working);
  const aiBusyNow = aiStatus.data ? aiStatus.data.queued + aiStatus.data.processing : null;
  const { refetch: refetchRows } = rowsQ;
  useEffect(() => {
    if (aiBusyNow === 0 && working) void refetchRows();
  }, [aiBusyNow, working, refetchRows]);

  const [view, setView] = useStored<View>("plank-docs-view", "grid", VIEWS);
  const [sort, setSort] = useStored<SortKey>("plank-docs-sort", "new", SORT_KEYS);
  const [kindFilter, setKindFilter] = useState<DocumentKind | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(0);
  const [fileDrag, setFileDrag] = useState(false);
  const [upload, setUpload] = useState<{ files?: File[] } | null>(null);
  const [tagForm, setTagForm] = useState<{ tag: DocumentTag | null } | null>(null);
  const [findFor, setFindFor] = useState<DocumentTag | null>(null);
  const [suggestFolders, setSuggestFolders] = useState(false);
  const [move, setMove] = useState<string[] | null>(null);
  const [navSheet, setNavSheet] = useState(false);
  const anchor = useRef<string | null>(null);
  const viewerPushed = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [rootRef, width] = useWidth<HTMLDivElement>();
  const navDocked = width >= 760;
  const wide = width >= 1080;

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 220);
    return () => clearTimeout(t);
  }, [q]);

  // Filtrene gjelder bare innen samme seksjon.
  useEffect(() => {
    setKindFilter(null);
    setUnreadOnly(false);
  }, [sKey, orgId]);

  // Et nytt søk, filter eller fanebytte skal aldri arve en gammel markering.
  const search = q.trim();
  useLayoutEffect(() => {
    setSelected((prev) => (prev.size ? new Set() : prev));
    setActiveId(null);
    anchor.current = null;
  }, [sKey, orgId, tab, search, kindFilter, unreadOnly]);

  const searchPath = useMemo(() => {
    if (debounced.length < 2) return null;
    const p = new URLSearchParams({ q: debounced, limit: "50" });
    if (section.type === "tag") p.set("tag", section.id);
    if (section.type === "kind") p.set("kind", section.kind);
    return `/documents/search?${p}`;
  }, [debounced, section]);
  const hitsQ = useOrgQuery<SearchHit[]>(searchPath, { placeholderData: (prev) => prev, staleTime: 30_000 });
  const hits = searchPath ? hitsQ.data : undefined;

  const sectionRows = useMemo(() => rows.filter((r) => inSection(r, section, places)), [rows, section, places]);
  const snippets = useMemo(() => new Map((hits ?? []).map((h) => [h.document_id, h.snippet])), [hits]);
  const visible = useMemo(() => {
    let out = sectionRows;
    if (kindFilter) out = out.filter((r) => r.kind === kindFilter);
    if (unreadOnly) out = out.filter((r) => needsAi(r.ai) || aiBusy(r.ai));
    if (!debounced) return sortRows(out, sort);
    const order = new Map((hits ?? []).map((h, i) => [h.document_id, i]));
    const scored = out
      .map((r) => {
        const local = matchesText(r, debounced);
        const fts = order.has(r.id);
        return { r, score: (local ? 2 : 0) + (fts ? 1 : 0), i: order.get(r.id) ?? 9999 };
      })
      .filter((x) => x.score > 0);
    const sorted = sortRows(scored.map((x) => x.r), sort);
    const pos = new Map(sorted.map((r, i) => [r.id, i]));
    return scored.sort((a, b) => b.score - a.score || a.i - b.i || pos.get(a.r.id)! - pos.get(b.r.id)!).map((x) => x.r);
  }, [sectionRows, kindFilter, unreadOnly, debounced, hits, sort]);
  const { shown, more, sentinel, showUpTo } = useProgressive(visible.length, `${sKey}|${kindFilter}|${unreadOnly}|${debounced}|${sort}|${view}|${tab}`);
  const shownRows = useMemo(() => visible.slice(0, shown), [visible, shown]);

  const activeRow = activeId && !selected.size ? visible.find((r) => r.id === activeId) ?? null : null;
  const updating = search !== debounced || (searchPath !== null && (hitsQ.isLoading || hitsQ.isPlaceholderData));
  // Ved bakgrunnsoppdatering kan filer bli slettet, flyttet eller falle ut av et AI-filter.
  useEffect(() => {
    if (updating || !rowsQ.data || (!selected.size && !activeId)) return;
    const ids = new Set(visible.map((r) => r.id));
    if (activeId && !ids.has(activeId)) setActiveId(null);
    if ([...selected].some((id) => !ids.has(id))) setSelected((cur) => new Set([...cur].filter((id) => ids.has(id))));
  }, [rowsQ.data, selected, visible, updating, activeId]);

  const currentTag = section.type === "tag" ? tagsById.get(section.id) : undefined;
  const info = useMemo((): SectionInfo => {
    switch (section.type) {
      case "all":
        return { title: "Dokumenter", icon: <FileText className="size-5" />, subtitle: "FDV-dokumentasjon, tegninger, avtaler og rapporter – lest, oppsummert og sortert av AI." };
      case "recent":
        return { title: "Nylig lagt til", icon: <Clock className="size-5" />, subtitle: "Lastet opp eller hentet inn de siste 30 dagene." };
      case "ai":
        return { title: "Ikke lest av AI", icon: <Sparkles className="size-5 text-accent" />, subtitle: "Dokumenter uten sammendrag, fakta og mapper. La AI lese dem, så blir de søkbare og havner der de hører hjemme." };
      case "untagged":
        return { title: "Uten mappe", icon: <Inbox className="size-5" />, subtitle: "Dokumenter som ikke ligger i noen mappe ennå." };
      case "loose":
        return { title: "Uten plassering", icon: <MapPinOff className="size-5" />, subtitle: "Dokumenter som ikke er knyttet til en eiendom eller et bygg." };
      case "kind":
        return { title: DOCUMENT_KINDS[section.kind], icon: <Layers className="size-5" /> };
      case "supplier": {
        const name = rows.find((r) => r.supplier_id === section.id)?.supplier_name;
        return { title: name ? `Lagt inn av ${name}` : "Lagt inn av leverandør", icon: <Truck className="size-5" />, subtitle: "Dokumenter leverandøren har lastet opp via leverandørsiden." };
      }
      case "tag": {
        const tag = tagsById.get(section.id);
        return {
          title: tag?.name ?? "Mappe",
          tag,
          icon: <FolderOpen className="size-5" style={{ color: tagHex(tag?.color) }} />,
          subtitle: tag?.description ?? undefined,
        };
      }
      case "property": {
        const p = catalog.find((x) => x.kind === "property" && x.id === section.id);
        return { title: p?.name ?? "Eiendom", icon: <House className="size-5" />, subtitle: [p?.address, p?.number].filter(Boolean).join(" · ") || undefined };
      }
      case "building": {
        const b = catalog.find((x) => x.kind === "building" && x.id === section.id);
        const p = b?.property_id ? catalog.find((x) => x.kind === "property" && x.id === b.property_id) : undefined;
        return {
          title: b?.name ?? "Bygg",
          icon: <Building2 className="size-5" />,
          subtitle: (
            <span>
              {[...new Set([b?.address, unitLabel(b?.unit_numbers), p && p.name !== b?.name ? p.name : null].filter(Boolean))].join(" · ")}
              {b && (
                <Link to={`/o/${orgId}/buildings/${b.id}`} className="ml-2 font-medium text-ink-2 underline-offset-2 hover:text-ink hover:underline">
                  Gå til bygget
                </Link>
              )}
            </span>
          ),
        };
      }
    }
  }, [section, tagsById, catalog, orgId, rows]);

  const focusRows = tab === "overview" ? sectionRows : visible;
  const focusLoading = !rowsQ.data || (section.type === "building" && catalogQ.isLoading) || (tab === "files" && updating);
  const focus = useMemo(
    () => documentFocus({ section, title: info.title, tab, rows: focusRows, selected, activeId, kindFilter, unreadOnly, q: search, sort, loading: focusLoading }),
    [section, info.title, tab, focusRows, selected, activeId, kindFilter, unreadOnly, search, sort, focusLoading],
  );
  useSetFocus(focus.type, focus.id, focus.label, undefined, focus.view);

  // ─── Navigasjon ────────────────────────────────────────────────────────────

  const goSection = useCallback(
    (s: Section) => {
      const next = new URLSearchParams(params);
      next.delete("eiendom");
      next.delete("dok");
      const key = sectionKey(s);
      if (key) next.set("vis", key);
      else next.delete("vis");
      setParams(next);
      setNavSheet(false);
      setActiveId(null);
    },
    [params, setParams],
  );

  const setTab = (t: Tab) => {
    const next = new URLSearchParams(params);
    if (t === "overview") next.set("fane", "oversikt");
    else next.delete("fane");
    setParams(next, { replace: true });
  };

  const openViewer = useCallback(
    (id: string) => {
      const row = rows.find((r) => r.id === id);
      if (row?.kind === "ifc") {
        navigate(`/o/${orgId}/models/${id}`);
        return;
      }
      const next = new URLSearchParams(params);
      next.set("dok", id);
      setParams(next);
      viewerPushed.current = true;
      setActiveId(id);
    },
    [params, setParams, rows, orgId, navigate],
  );

  const closeViewer = useCallback(() => {
    // Åpnet herfra: gå tilbake, så «tilbake» i nettleseren ikke åpner visningen igjen
    if (viewerPushed.current) {
      viewerPushed.current = false;
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete("dok");
    setParams(next, { replace: true });
  }, [params, setParams, navigate]);

  useEffect(() => {
    if (!viewerId) viewerPushed.current = false;
  }, [viewerId]);

  // ─── Utvalg ────────────────────────────────────────────────────────────────

  const selecting = selected.size > 0;
  const toggle = useCallback(
    (id: string, range: boolean) => {
      setSelected((cur) => {
        const next = new Set(cur);
        if (range && anchor.current) {
          const a = visible.findIndex((r) => r.id === anchor.current);
          const b = visible.findIndex((r) => r.id === id);
          if (a !== -1 && b !== -1) {
            for (const r of visible.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(r.id);
            return next;
          }
        }
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      anchor.current = id;
    },
    [visible],
  );

  const onCheck = useCallback((e: ReactMouseEvent, id: string) => toggle(id, e.shiftKey), [toggle]);

  const onPick = useCallback(
    (e: ReactMouseEvent | ReactKeyboardEvent, id: string) => {
      if (e.shiftKey || e.metaKey || e.ctrlKey || selecting) {
        toggle(id, e.shiftKey);
        return;
      }
      anchor.current = id;
      if (wide) setActiveId((cur) => (cur === id ? cur : id));
      else openViewer(id);
    },
    [selecting, toggle, wide, openViewer],
  );

  const readOne = useCallback((id: string) => void process([id]), [process]);

  // ─── Dra og slipp ──────────────────────────────────────────────────────────

  const onDragStart = useCallback(
    (e: DragEvent, id: string) => {
      const ids = selected.has(id) ? [...selected] : [id];
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
      e.dataTransfer.effectAllowed = "copy";
      const ghost = document.createElement("div");
      ghost.textContent = ids.length === 1 ? (rows.find((r) => r.id === id)?.title ?? "1 dokument") : countLabel(ids.length);
      ghost.style.cssText = "position:fixed;top:-100px;left:-100px;max-width:240px;padding:6px 12px;border-radius:999px;background:var(--ink);color:var(--bg);font:500 13px system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
      document.body.appendChild(ghost);
      e.dataTransfer.setDragImage(ghost, 16, 16);
      setTimeout(() => ghost.remove(), 0);
      setDragging(ids.length);
    },
    [selected, rows],
  );
  const onDragEnd = useCallback(() => setDragging(0), []);

  const linkDocs = useCallback(
    async (tag: DocumentTag, ids: string[], remove = false) => {
      try {
        await call(`/document-tags/${tag.id}/documents`, { body: { document_ids: ids, remove } });
        toast(remove ? `Tok ${countLabel(ids.length)} ut av «${tag.name}»` : `La ${countLabel(ids.length)} i «${tag.name}»`, "ok");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Kunne ikke endre mappen", "bad");
      }
    },
    [call, toast],
  );

  const onFileDragOver = (e: DragEvent) => {
    if (!canEdit || !e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    if (!fileDrag) setFileDrag(true);
  };

  // ─── Tastatur ──────────────────────────────────────────────────────────────

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (viewerId || modalOpen()) return;
      if (e.key === "/" && !typing(e.target)) {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (typing(e.target)) {
        if (e.key === "Escape" && e.target === searchRef.current) {
          if (q) setQ("");
          else searchRef.current?.blur();
        }
        return;
      }
      if (e.key === "Escape") {
        if (selected.size) setSelected(new Set());
        else if (activeId) setActiveId(null);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && tab === "files" && visible.length) {
        e.preventDefault();
        setSelected(new Set(visible.map((r) => r.id)));
      } else if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key) && tab === "files" && visible.length) {
        const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-doc]")?.dataset.doc;
        const current = focused ?? activeId;
        const idx = current ? visible.findIndex((r) => r.id === current) : -1;
        let step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
        if (view === "grid" && (e.key === "ArrowDown" || e.key === "ArrowUp") && listRef.current) {
          const cols = getComputedStyle(listRef.current).gridTemplateColumns.split(" ").filter(Boolean).length || 1;
          step *= cols;
        }
        const nextIndex = Math.max(0, Math.min(visible.length - 1, idx === -1 ? 0 : idx + step));
        const next = visible[nextIndex];
        if (!next) return;
        e.preventDefault();
        showUpTo(nextIndex);
        requestAnimationFrame(() => {
          const el = listRef.current?.querySelector<HTMLElement>(`[data-doc="${next.id}"]`);
          el?.focus();
          el?.scrollIntoView({ block: "nearest" });
        });
        if (wide) setActiveId(next.id);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [viewerId, q, selected, activeId, tab, visible, view, wide, showUpTo]);

  // ─── Handlinger ────────────────────────────────────────────────────────────

  const builder = agents.data?.find((a) => a.template === "sidebygger")?.id ?? agents.data?.find((a) => a.template === "fdv-assistent")?.id;
  const makePage = () => {
    const where =
      section.type === "tag"
        ? `i mappen «${info.title}»${currentTag?.description ? ` (${currentTag.description})` : ""}. Hent dem med window.plank documents.list med tag: "${section.id}"`
        : section.type === "building"
          ? `for bygget «${info.title}» (plank://building/${section.id}). Hent dem med window.plank documents.list med building_id: "${section.id}"`
          : section.type === "property"
            ? `for eiendommen «${info.title}» (plank://property/${section.id}). Hent dem med window.plank documents.list med property_id: "${section.id}"`
            : section.type === "kind"
              ? `av typen «${info.title}». Hent dem med window.plank documents.list med kind: "${section.kind}"`
              : `i arkivet, gruppert etter mappe. Hent dem med window.plank documents.list og mappene med documents.tags`;
    panel.ask(
      `Lag en side (artifact) med oversikt over dokumentene ${where}, så siden holder seg oppdatert. Vis nøkkeltall øverst, en tabell med dokumentene (tittel, type, bygg, leverandør og garanti) som lenker til hvert dokument, og fremhev garantier og service som snart forfaller.`,
      { agentId: builder, newConversation: true },
    );
  };

  const deleteTag = async (tag: DocumentTag) => {
    const n = counts.tag.get(tag.id) ?? 0;
    if (!(await confirm({ title: `Slette mappen «${tag.name}»?`, message: n ? `${countLabel(n)} ligger i mappen. De blir liggende i arkivet – det er bare mappen som forsvinner.` : "Mappen er tom.", confirm: "Slett mappen", danger: true }))) return;
    await call(`/document-tags/${tag.id}`, { method: "DELETE" });
    toast(`Mappen «${tag.name}» er slettet`);
    if (section.type === "tag" && section.id === tag.id) goSection({ type: "all" });
  };

  const selectedIds = [...selected];
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const selectedUnread = selectedRows.filter((r) => needsAi(r.ai)).length;

  const removeSelected = async () => {
    const ids = selectedIds;
    if (!(await confirm({ title: `Slette ${countLabel(ids.length)}?`, message: "Filene og teksten AI har hentet ut, slettes for godt.", confirm: "Slett", danger: true }))) return;
    let ok = 0;
    try {
      for (const [i, id] of ids.entries()) {
        await call(`/documents/${id}`, { method: "DELETE" }, i === ids.length - 1);
        ok++;
      }
      toast(`Slettet ${countLabel(ok)}`);
      setSelected(new Set());
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke slette", "bad");
    }
  };

  const tagStateForSelection = (tagId: string): TagState => {
    const n = selectedRows.filter((r) => r.tag_ids.includes(tagId)).length;
    return n === 0 ? "off" : n === selectedRows.length ? "on" : "some";
  };

  const uploadDefaults = useMemo((): UploadDefaults | undefined => {
    switch (section.type) {
      case "tag":
        return { tag_ids: [section.id] };
      case "building":
        return { property_id: places.propertyOf.get(section.id) ?? "", building_id: section.id };
      case "property":
        return { property_id: section.id };
      case "kind":
        return { kind: section.kind };
      default:
        return undefined;
    }
  }, [section, places]);

  // ─── Visning ───────────────────────────────────────────────────────────────

  const viewerRows = viewerId && visible.some((r) => r.id === viewerId) ? visible : viewerId && sectionRows.some((r) => r.id === viewerId) ? sortRows(sectionRows, sort) : sortRows(rows, sort);
  const kindsHere = useMemo(() => {
    const m = new Map<DocumentKind, number>();
    for (const r of sectionRows) m.set(r.kind, (m.get(r.kind) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [sectionRows]);
  const unreadHere = sectionRows.filter((r) => needsAi(r.ai) || aiBusy(r.ai)).length;
  const mainWidth = width - (navDocked ? 240 : 0) - (wide && activeRow ? 360 : 0);
  const cols = { tags: mainWidth >= 760 && tags.length > 0, place: mainWidth >= 640 && section.type !== "building", date: mainWidth >= 520 };
  const loading = rowsQ.isLoading;
  const scoped = section.type !== "all";

  const itemProps = (row: DocumentRow): ItemProps => ({
    row,
    tagsById,
    snippet: snippets.get(row.id),
    selected: selected.has(row.id),
    selecting,
    active: activeRow?.id === row.id,
    canEdit,
    onPick,
    onCheck,
    onOpen: openViewer,
    onDragStart,
    onDragEnd,
    onReadAi: readOne,
  });

  const nav = (
    <ExplorerNav
      section={section}
      onSection={goSection}
      counts={counts}
      tags={tags}
      catalog={catalog}
      canEdit={canEdit}
      dragging={dragging > 0}
      onDropDocs={(tag, ids) => void linkDocs(tag, ids)}
      onNewTag={() => setTagForm({ tag: null })}
      onEditTag={(tag) => setTagForm({ tag })}
      onFindDocs={setFindFor}
      onDeleteTag={(tag) => void deleteTag(tag)}
      onSuggestFolders={() => setSuggestFolders(true)}
    />
  );

  const empty = (() => {
    if (loading) return null;
    if (rows.length === 0) {
      return (
        <div className="mx-auto mt-6 max-w-xl rounded-2xl border-2 border-dashed border-line-strong px-6 py-10 text-center">
          <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <Upload className="size-5" />
          </span>
          <h2 className="mt-4 text-[17px] font-semibold">Samle FDV-dokumentasjonen her</h2>
          <p className="mx-auto mt-1.5 max-w-md text-[13.5px] leading-relaxed text-ink-2">
            Dra filer hit – PDF, Word, Excel, bilder eller IFC. AI leser dem, skriver sammendrag, finner leverandører, garantier og serviceintervaller, og sorterer dem i mapper.
          </p>
          {canEdit && (
            <Button className="mt-5" variant="primary" icon={<Upload className="size-4" />} onClick={() => setUpload({})}>
              Velg filer
            </Button>
          )}
        </div>
      );
    }
    if (visible.length > 0) return null;
    if (debounced || kindFilter || unreadOnly) {
      return (
        <div className="py-16 text-center">
          <Search className="mx-auto size-6 text-line-strong" />
          <p className="mt-3 text-[14px] font-medium">Ingen treff{debounced ? ` på «${debounced}»` : ""}</p>
          <p className="mt-1 text-[13px] text-muted">{section.type !== "all" ? "Søket gjelder bare dette utvalget. " : ""}Prøv færre ord, eller fjern filteret.</p>
          <div className="mt-4 flex justify-center gap-2">
            {section.type !== "all" && debounced && (
              <Button size="sm" onClick={() => goSection({ type: "all" })}>
                Søk i alle dokumenter
              </Button>
            )}
            {(kindFilter || unreadOnly) && (
              <Button size="sm" variant="ghost" onClick={() => (setKindFilter(null), setUnreadOnly(false))}>
                Fjern filter
              </Button>
            )}
          </div>
        </div>
      );
    }
    if (section.type === "tag") {
      return (
        <div className="mx-auto mt-4 max-w-lg rounded-2xl border border-dashed border-line-strong px-6 py-9 text-center">
          <span className="mx-auto flex size-11 items-center justify-center rounded-xl" style={tagSoft(currentTag?.color, 18)}>
            <FolderOpen className="size-5" style={{ color: tagHex(currentTag?.color) }} />
          </span>
          <h2 className="mt-3.5 text-[16px] font-semibold">Mappen er tom</h2>
          <p className="mx-auto mt-1 max-w-sm text-[13.5px] leading-relaxed text-ink-2">
            La AI gå gjennom arkivet og finne dokumentene som hører hjemme her. Du kan også dra dokumenter til mappen i listen til venstre, eller laste opp nye.
          </p>
          {canEdit && currentTag && (
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <Button variant="accent" icon={<Sparkles className="size-4" />} onClick={() => setFindFor(currentTag)}>
                Finn dokumenter med AI
              </Button>
              <Button icon={<Upload className="size-4" />} onClick={() => setUpload({})}>
                Last opp
              </Button>
            </div>
          )}
        </div>
      );
    }
    if (section.type === "ai") {
      return (
        <div className="py-16 text-center">
          <Sparkles className="mx-auto size-6 text-accent" />
          <p className="mt-3 text-[14px] font-medium">AI har lest alt</p>
          <p className="mt-1 text-[13px] text-muted">Alle dokumentene har sammendrag og er søkbare.</p>
        </div>
      );
    }
    return (
      <div className="py-16 text-center">
        <FileText className="mx-auto size-6 text-line-strong" />
        <p className="mt-3 text-[14px] font-medium">Ingen dokumenter her ennå</p>
        {canEdit && (
          <Button className="mt-4" size="sm" icon={<Upload className="size-3.5" />} onClick={() => setUpload({})}>
            Last opp
          </Button>
        )}
      </div>
    );
  })();

  const incoming = catalog.some((p) => !p.files_ready);

  return (
    <div ref={rootRef} className="flex h-full min-h-[560px]">
      {navDocked && <aside className="w-60 shrink-0 overflow-y-auto border-r border-line bg-panel/50">{nav}</aside>}

      <div className="relative flex min-w-0 flex-1 flex-col" onDragOver={onFileDragOver}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="px-4 pt-5 pb-28 @xl:px-6">
            {!navDocked && (
              <button
                type="button"
                onClick={() => setNavSheet(true)}
                className="mb-3 inline-flex h-8 items-center gap-2 rounded-lg border border-line-strong bg-panel px-3 text-[13px] font-medium hover:bg-panel-2"
              >
                <Folder className="size-4 text-muted" />
                Mapper og steder
                <ChevronDown className="size-3.5 text-muted" />
              </button>
            )}

            {/* Overskrift */}
            <div className="flex flex-wrap items-start gap-3">
              <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-panel text-ink-2" style={info.tag ? tagSoft(info.tag.color, 14) : undefined}>
                {info.icon}
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-[21px] leading-tight font-semibold tracking-[-0.015em]">{info.title}</h1>
                <div className="mt-1 text-[13px] text-muted">
                  {loading ? "Henter …" : countLabel(sectionRows.length)}
                  {info.subtitle && <span> · {info.subtitle}</span>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {info.tag && canEdit && (
                  <>
                    <Button size="sm" icon={<Sparkles className="size-3.5 text-accent" />} onClick={() => setFindFor(info.tag!)}>
                      Finn flere med AI
                    </Button>
                    <Menu trigger={() => <IconButton label="Mappevalg"><Ellipsis className="size-4" /></IconButton>}>
                      {(close) => (
                        <>
                          <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setTagForm({ tag: info.tag! }))}>
                            Endre navn, farge og beskrivelse
                          </MenuItem>
                          <MenuItem icon={<LayoutDashboard className="size-4" />} onClick={() => (close(), makePage())}>
                            Lag side med AI
                          </MenuItem>
                          <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), void deleteTag(info.tag!))}>
                            Slett mappen
                          </MenuItem>
                        </>
                      )}
                    </Menu>
                  </>
                )}
                {canEdit && (
                  <Button size="sm" variant="primary" icon={<Upload className="size-3.5" />} onClick={() => setUpload({})}>
                    Last opp
                  </Button>
                )}
              </div>
            </div>

            {/* Søk */}
            {rows.length > 0 && (
              <div className="relative mt-4">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
                <Input
                  ref={searchRef}
                  type="search"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={section.type === "all" ? "Søk i navn, innhold og det AI har funnet …" : `Søk i «${info.title}» …`}
                  className="h-10 pr-16 pl-9 text-[14px]"
                  aria-label="Søk i dokumentene"
                />
                {!q && <kbd className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded border border-line bg-panel-2 px-1.5 text-[11px] text-muted sm:block">/</kbd>}
                {debounced && hitsQ.isFetching && <span className="absolute top-1/2 right-10 size-1.5 -translate-y-1/2 animate-pulse rounded-full bg-accent" />}
              </div>
            )}

            {incoming && (
              <p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted">
                <span className="size-1.5 animate-pulse rounded-full bg-accent" />
                Dokumenter hentes fortsatt inn fra Boligmappa. De dukker opp her etter hvert.
              </p>
            )}

            {/* AI-dekning */}
            {sectionRows.length > 0 && (
              <div className="mt-4">
                <AiCoverage
                  rows={sectionRows}
                  status={aiStatus.data}
                  hasTags={tags.length > 0}
                  canEdit={canEdit}
                  scoped={scoped}
                  onShowUnread={() => (section.type === "all" ? goSection({ type: "ai" }) : setUnreadOnly(true))}
                  onSuggestFolders={() => setSuggestFolders(true)}
                />
              </div>
            )}

            {sectionRows.length > 0 && (
              <div className={cn("flex items-center gap-1 border-b border-line", sectionRows.length > 0 ? "mt-1" : "mt-4")}>
                {(["files", "overview"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTab(t)}
                    className={cn("-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-[13.5px] font-medium", tab === t ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink")}
                  >
                    {t === "files" ? "Filer" : "Oversikt"}
                    {t === "overview" && <Sparkles className="size-3 text-accent" />}
                  </button>
                ))}
                <div className="flex-1" />
                {tab === "files" && (
                  <div className="flex items-center gap-1 pb-1">
                    <Menu
                      trigger={() => (
                        <button type="button" className="inline-flex h-7.5 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium text-ink-2 hover:bg-panel-2 hover:text-ink">
                          <ArrowUpDown className="size-3.5" />
                          <span className="hidden sm:inline">{debounced ? "Beste treff" : SORTS.find((s) => s.value === sort)?.label}</span>
                        </button>
                      )}
                    >
                      {(close) =>
                        SORTS.map((s) => (
                          <MenuItem key={s.value} active={s.value === sort} icon={s.value === sort ? <Check className="size-4" /> : <span className="inline-block size-4" />} onClick={() => (close(), setSort(s.value))}>
                            {s.label}
                          </MenuItem>
                        ))
                      }
                    </Menu>
                    <div className="flex rounded-lg border border-line bg-panel-2 p-0.5" role="radiogroup" aria-label="Visning">
                      {VIEWS.map((v) => (
                        <button
                          key={v}
                          type="button"
                          role="radio"
                          aria-checked={view === v}
                          aria-label={v === "grid" ? "Rutenett" : "Liste"}
                          title={v === "grid" ? "Rutenett" : "Liste"}
                          onClick={() => setView(v)}
                          className={cn("flex size-6.5 items-center justify-center rounded-md", view === v ? "bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-muted hover:text-ink")}
                        >
                          {v === "grid" ? <LayoutGrid className="size-3.5" /> : <List className="size-3.5" />}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Filtre */}
            {tab === "files" && sectionRows.length > 0 && (kindsHere.length > 1 || unreadHere > 0) && (
              <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
                {kindsHere.length > 1 && section.type !== "kind" && (
                  <>
                    <FilterChip on={!kindFilter} onClick={() => setKindFilter(null)}>
                      Alle typer
                    </FilterChip>
                    {kindsHere.map(([k, n]) => (
                      <FilterChip key={k} on={kindFilter === k} onClick={() => setKindFilter(kindFilter === k ? null : k)} count={n}>
                        {DOCUMENT_KINDS[k]}
                      </FilterChip>
                    ))}
                  </>
                )}
                {unreadHere > 0 && section.type !== "ai" && (
                  <FilterChip on={unreadOnly} onClick={() => setUnreadOnly((v) => !v)} count={unreadHere} accent>
                    <Sparkles className="size-3" />
                    Ikke lest av AI
                  </FilterChip>
                )}
              </div>
            )}

            {/* Innhold */}
            <div className="mt-3">
              {loading ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(188px,1fr))] gap-3">
                  {Array.from({ length: 8 }, (_, i) => (
                    <Skeleton key={i} className="h-56 rounded-xl" />
                  ))}
                </div>
              ) : tab === "overview" && sectionRows.length > 0 ? (
                <CollectionOverview rows={sectionRows} name={info.title} onOpen={openViewer} onMakePage={makePage} />
              ) : empty ? (
                empty
              ) : view === "grid" ? (
                <div ref={listRef} className="grid grid-cols-[repeat(auto-fill,minmax(188px,1fr))] gap-3" role="listbox" aria-multiselectable aria-label="Dokumenter">
                  {shownRows.map((r) => (
                    <DocCard key={r.id} {...itemProps(r)} orgId={orgId} />
                  ))}
                </div>
              ) : (
                <div ref={listRef} className="overflow-hidden rounded-xl border border-line bg-panel" role="listbox" aria-multiselectable aria-label="Dokumenter">
                  <div className="flex items-center gap-3 border-b border-line bg-panel-2/50 px-3 py-1.5 text-[11.5px] font-medium tracking-wide text-muted uppercase">
                    <Check2
                      on={visible.length > 0 && visible.every((r) => selected.has(r.id))}
                      visible
                      label="Velg alle"
                      onClick={() => setSelected((cur) => (visible.every((r) => cur.has(r.id)) ? new Set() : new Set(visible.map((r) => r.id))))}
                    />
                    <span className="w-9" />
                    <span className="flex-1">Navn</span>
                    {cols.tags && <span className="hidden w-48 text-right sm:block">Mapper</span>}
                    {cols.place && <span className="w-40">Sted</span>}
                    {cols.date && <span className="w-20 text-right">Lagt til</span>}
                    <span className="w-7" />
                  </div>
                  {shownRows.map((r) => (
                    <DocListRow key={r.id} {...itemProps(r)} cols={cols} />
                  ))}
                </div>
              )}
              {!loading && tab === "files" && more && <div ref={sentinel} className="h-px" aria-hidden />}
              {!loading && tab === "files" && visible.length > 0 && (
                <p className="mt-4 text-center text-[12px] text-muted">
                  {debounced ? `${countLabel(visible.length, "treff", "treff")}` : countLabel(visible.length)}
                  {canEdit && visible.length > 1 && " · Hold Shift for å velge flere, og dra dem til en mappe"}
                </p>
              )}
              {!loading && tab === "files" && sectionRows.length > 0 && !debounced && (
                <div className="mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line-strong px-4 py-3">
                  <LayoutDashboard className="size-4.5 shrink-0 text-muted" />
                  <p className="min-w-0 flex-1 text-[13px] text-ink-2">
                    <span className="font-medium text-ink">Trenger du en oversikt å dele?</span> Agenten kan lage en egen side for «{info.title}» som oppdaterer seg selv.
                  </p>
                  <Button size="sm" icon={<Sparkles className="size-3.5 text-accent" />} onClick={makePage}>
                    Lag side med AI
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Massehandlinger */}
        {selecting && (
          <div className={cn("pointer-events-none absolute inset-x-0 z-20 flex justify-center px-3", panel.open ? "bottom-4" : "bottom-4 lg:bottom-20")}>
            <div className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-2xl border border-line bg-panel p-1.5 shadow-pop">
              <span role="status" className="px-2 text-[13px] font-semibold whitespace-nowrap tabular-nums">{selected.size} av {visible.length} valgt</span>
              <Button size="sm" icon={<Sparkles className="size-3.5 text-accent" />} onClick={panel.focusInput}>
                Spør agenten
              </Button>
              {selected.size < visible.length && (
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(visible.map((r) => r.id)))}>
                  Velg alle {visible.length}
                </Button>
              )}
              <span className="mx-0.5 h-5 w-px shrink-0 bg-line" />
              {canEdit && (
                <>
                  <Menu
                    side="top"
                    align="start"
                    trigger={() => (
                      <Button size="sm" variant="ghost" icon={<FolderInput className="size-3.5" />}>
                        Mappe
                      </Button>
                    )}
                  >
                    {() => (
                      <TagPicker
                        tags={tags}
                        stateOf={tagStateForSelection}
                        onToggle={(tag, on) => linkDocs(tag, selectedIds, !on)}
                        onCreate={async (name) => {
                          try {
                            const tag = await call<DocumentTag>("/document-tags", { body: { name } }, false);
                            await linkDocs(tag, selectedIds);
                          } catch (err) {
                            toast(err instanceof Error ? err.message : "Kunne ikke lage mappen", "bad");
                          }
                        }}
                      />
                    )}
                  </Menu>
                  {currentTag && (
                    <Button size="sm" variant="ghost" icon={<FolderMinus className="size-3.5" />} onClick={() => void linkDocs(currentTag, selectedIds, true).then(() => setSelected(new Set()))}>
                      Ta ut
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Sparkles className="size-3.5 text-accent" />}
                    onClick={() => void process(selectedRows.filter((r) => r.ai !== "model" && r.ai !== "unreadable").map((r) => r.id)).then((n) => n && setSelected(new Set()))}
                  >
                    {selectedUnread ? `Les ${selectedUnread} med AI` : "Les på nytt"}
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Building2 className="size-3.5" />} onClick={() => setMove(selectedIds)}>
                    Flytt
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} className="text-bad hover:text-bad" onClick={() => void removeSelected()}>
                    Slett
                  </Button>
                </>
              )}
              <IconButton label="Fjern utvalget (Esc)" size="sm" onClick={() => setSelected(new Set())}>
                <X className="size-4" />
              </IconButton>
            </div>
          </div>
        )}

        {/* Slipp filer */}
        {fileDrag && (
          <div
            className="absolute inset-2 z-30 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent-soft/80 backdrop-blur-[2px]"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDrag(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setFileDrag(false);
              const files = Array.from(e.dataTransfer.files);
              if (files.length) setUpload({ files });
            }}
          >
            <Upload className="size-7 text-accent" />
            <p className="mt-3 text-[15px] font-semibold">Slipp for å laste opp{section.type !== "all" ? ` til «${info.title}»` : ""}</p>
            <p className="mt-1 text-[13px] text-ink-2">AI leser filene og sorterer dem i mappene dine.</p>
          </div>
        )}
      </div>

      {wide && activeRow && tab === "files" && (
        <aside className="flex w-[360px] shrink-0 flex-col border-l border-line">
          <DocumentInspector key={activeRow.id} row={activeRow} onClose={() => setActiveId(null)} onOpen={() => openViewer(activeRow.id)} className="h-full" />
        </aside>
      )}

      {viewerId && <DocumentViewer orgId={orgId} rows={viewerRows} activeId={viewerId} onActive={(id) => {
        const next = new URLSearchParams(params);
        next.set("dok", id);
        setParams(next, { replace: true });
        setActiveId(id);
      }} onClose={closeViewer} title={info.title} />}

      {navSheet && (
        <Modal open onClose={() => setNavSheet(false)} title="Mapper og steder">
          <div className="-mx-3 -my-2">{nav}</div>
        </Modal>
      )}

      <UploadModal open={upload != null} onClose={() => setUpload(null)} defaults={uploadDefaults} initialFiles={upload?.files} />
      <TagFormModal
        open={tagForm != null}
        onClose={() => setTagForm(null)}
        tag={tagForm?.tag ?? null}
        onSaved={(tag, created) => {
          if (!created) return;
          goSection({ type: "tag", id: tag.id });
          if (tag.description && rows.length > 0) setFindFor(tag);
        }}
        onDeleted={() => {
          if (section.type === "tag" && tagForm?.tag && section.id === tagForm.tag.id) goSection({ type: "all" });
        }}
      />
      <SuggestDocumentsModal open={findFor != null} onClose={() => setFindFor(null)} tag={findFor} rows={rows} />
      <SuggestFoldersModal open={suggestFolders} onClose={() => setSuggestFolders(false)} rows={rows} />
      <MoveModal open={move != null} onClose={() => setMove(null)} ids={move ?? []} />
      {dialog}
    </div>
  );
}

function FilterChip({ on, onClick, count, accent, children }: { on: boolean; onClick: () => void; count?: number; accent?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors",
        on ? (accent ? "border-accent bg-accent text-accent-ink" : "border-ink bg-ink text-bg") : accent ? "border-accent/40 text-accent hover:bg-accent-soft" : "border-line-strong text-ink-2 hover:bg-panel-2 hover:text-ink",
      )}
    >
      {children}
      {count != null && <span className={cn("tabular-nums", on ? "opacity-70" : "text-muted")}>{count}</span>}
    </button>
  );
}
