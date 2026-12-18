import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Bot, Check, Sparkles } from "lucide-react";
import type { Component, Document, Task } from "@shared/types";
import { useAgentPanel, useOrg, useOrgApi } from "@/lib/app";
import { useGroupedRows, type RowSelection, type TableGroup } from "@/lib/rowSelection";
import { formatBytes, formatDate } from "@/lib/format";
import { ConditionBadge, DocKindBadge, DocStatus, DueDate, fileIcon, PriorityBadge, ServiceBadge, TaskTypeBadge } from "./domain";
import { Button, cn, useToast } from "./ui";
import { documentHref } from "@/features/documents/model";
import { usePlaceViewer } from "@/features/documents/PlaceViewer";

const th = "px-3 py-2 text-left text-[11.5px] font-semibold tracking-wide text-muted uppercase whitespace-nowrap";
const td = "px-3 py-2.5 align-middle";
// Med agentpanelet åpent kan selve tabellen være smal selv på en stor skjerm.
const detailCol = "hidden @3xl:table-cell";
const statusCol = "hidden @md:table-cell";

type SelectionProps = { selection: RowSelection; id?: string; label: string; showLabel?: boolean };

export function SelectionCheckbox({ selection, id, label, showLabel }: SelectionProps) {
  const count = selection.selectedIds.length;
  const checked = id ? selection.has(id) : count > 0 && count === selection.rowIds.length;
  return (
    <label className="flex min-h-10 cursor-pointer items-center justify-center gap-3 px-3" title={label}>
      <input
        type="checkbox"
        aria-label={label}
        className="size-4 cursor-pointer accent-[var(--accent)]"
        checked={checked}
        ref={(el) => {
          if (el && !id) el.indeterminate = count > 0 && !checked;
        }}
        onChange={(e) => (id ? selection.toggle(id) : selection.setAll(e.target.checked))}
      />
      {showLabel && label}
    </label>
  );
}

function SelectionCell(props: SelectionProps) {
  const Cell = props.id ? "td" : "th";
  return (
    <Cell className="w-10" onClick={(e) => e.stopPropagation()}>
      <SelectionCheckbox {...props} />
    </Cell>
  );
}

export function SelectionBar({ selection }: { selection: RowSelection }) {
  const panel = useAgentPanel();
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-[13px]">
      <span role="status" className="font-medium tabular-nums">{selection.selectedIds.length} av {selection.rowIds.length} valgt</span>
      <Button size="sm" icon={<Sparkles className="size-3.5 text-accent" />} onClick={panel.focusInput}>
        Spør agenten
      </Button>
      <Button size="sm" variant="ghost" onClick={() => selection.setAll(false)}>Fjern utvalget</Button>
    </div>
  );
}

export function TableShell({ children, head, selection }: { children: React.ReactNode; head: React.ReactNode; selection?: RowSelection }) {
  return (
    <>
      {selection && selection.selectedIds.length > 0 && <SelectionBar selection={selection} />}
      <div className="@container overflow-x-auto rounded-xl border border-line bg-panel">
        <table className={cn("w-full border-collapse text-[13.5px]", !selection && "min-w-[640px]")}>
          <thead className="border-b border-line bg-panel-2/40">{head}</thead>
          <tbody className="divide-y divide-line">{children}</tbody>
        </table>
      </div>
    </>
  );
}

// ─── Oppgaver ────────────────────────────────────────────────────────────────

export function TaskTable({ tasks, onOpen, showBuilding = true, selection: list, group }: { tasks: Task[]; onOpen: (t: Task) => void; showBuilding?: boolean; selection?: RowSelection; group?: TableGroup }) {
  const selection = useGroupedRows("tasks", tasks, group) ?? list;
  const call = useOrgApi();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const complete = async (t: Task) => {
    setBusy(t.id);
    try {
      await call(`/tasks/${t.id}`, { method: "PATCH", body: { status: t.status === "done" ? "open" : "done" } });
      if (t.status !== "done") toast("Oppgaven er markert som utført", "ok");
    } finally {
      setBusy(null);
    }
  };
  return (
    <TableShell
      selection={selection}
      head={
        <tr>
          {selection ? <SelectionCell selection={selection} label="Merk alle viste oppgaver" /> : <th className={cn(th, "w-10")} />}
          <th className={th}>Oppgave</th>
          <th className={cn(th, detailCol)}>Type</th>
          {showBuilding && <th className={cn(th, detailCol)}>Bygg</th>}
          <th className={cn(th, statusCol)}>Frist</th>
          {selection && <th className={cn(th, "w-10")}>Utført</th>}
        </tr>
      }
    >
      {tasks.map((t) => {
        const done = t.status === "done" || t.status === "cancelled";
        const completion = (
          <td className={td} onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => complete(t)}
              disabled={busy === t.id}
              aria-label={`${done ? "Gjenåpne" : "Marker som utført"} – ${t.title}`}
              title={done ? "Gjenåpne" : "Marker som utført"}
              className={cn(
                "flex size-5 items-center justify-center rounded-full border transition-colors",
                selection && "mx-auto",
                done ? "border-ok bg-ok text-white" : "border-line-strong hover:border-ok hover:text-ok",
                t.status === "in_progress" && "border-info",
              )}
            >
              {(done || busy === t.id) && <Check className="size-3" />}
            </button>
          </td>
        );
        return (
          <tr key={t.id} className={cn("cursor-pointer", selection?.has(t.id) ? "bg-accent-soft" : "hover:bg-panel-2/50")} onClick={() => onOpen(t)}>
            {selection ? <SelectionCell selection={selection} id={t.id} label={`Merk ${t.title}`} /> : completion}
            <td className={td}>
              <div className={cn("font-medium wrap-anywhere", done && "text-muted line-through")}>{t.title}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                {t.component_name && <span>{t.component_name}</span>}
                {t.agent_name && (
                  <span className="flex items-center gap-1">
                    <Bot className="size-3" />
                    {t.agent_name}
                  </span>
                )}
                {t.status === "in_progress" && <span className="text-info">Pågår</span>}
                {showBuilding && t.building_name && <span className="@3xl:hidden">{t.building_name}</span>}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 @3xl:hidden">
                <TaskTypeBadge type={t.type} />
                <PriorityBadge priority={t.priority} />
                <span className="@md:hidden"><DueDate date={t.due_date} done={done} /></span>
              </div>
            </td>
            <td className={cn(td, detailCol)}>
              <div className="flex gap-1.5">
                <TaskTypeBadge type={t.type} />
                <PriorityBadge priority={t.priority} />
              </div>
            </td>
            {showBuilding && <td className={cn(td, detailCol, "text-ink-2")}>{t.building_name ?? "–"}</td>}
            <td className={cn(td, statusCol)}>
              <DueDate date={t.due_date} done={done} />
            </td>
            {selection && completion}
          </tr>
        );
      })}
    </TableShell>
  );
}

// ─── Komponenter ─────────────────────────────────────────────────────────────

export function ComponentTable({ components, showLocation = true, selection: list, group }: { components: Component[]; showLocation?: boolean; selection?: RowSelection; group?: TableGroup }) {
  const selection = useGroupedRows("components", components, group) ?? list;
  const { orgId } = useOrg();
  const navigate = useNavigate();
  return (
    <TableShell
      selection={selection}
      head={
        <tr>
          {selection && <SelectionCell selection={selection} label="Merk alle viste komponenter" />}
          <th className={th}>Komponent</th>
          <th className={cn(th, detailCol)}>NS 3451</th>
          <th className={cn(th, detailCol)}>Leverandør</th>
          {showLocation && <th className={cn(th, detailCol)}>Plassering</th>}
          <th className={cn(th, statusCol)}>Tilstand</th>
          <th className={cn(th, statusCol)}>Neste service</th>
        </tr>
      }
    >
      {components.map((c) => (
        <tr key={c.id} className={cn("cursor-pointer", selection?.has(c.id) ? "bg-accent-soft" : "hover:bg-panel-2/50")} onClick={() => navigate(`/o/${orgId}/components/${c.id}`)}>
          {selection && <SelectionCell selection={selection} id={c.id} label={`Merk ${c.name}`} />}
          <td className={cn(td, "wrap-anywhere")}>
            <div className="font-medium">{c.name}</div>
            <div className="text-[12px] text-muted">{[c.manufacturer, c.model].filter(Boolean).join(" · ") || c.category || "–"}</div>
            <div className="text-[12px] text-muted @3xl:hidden">
              {[c.ns3451 && `NS ${c.ns3451}`, c.tfm, c.supplier].filter(Boolean).join(" · ")}
              {showLocation && <div>{[c.building_name, c.floor_name, c.room_name].filter(Boolean).join(" › ")}</div>}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 @md:hidden">
              <ConditionBadge condition={c.condition} />
              <ServiceBadge next={c.next_service_at} />
            </div>
          </td>
          <td className={cn(td, detailCol, "font-mono text-[12.5px]")}>
            {c.ns3451 ?? "–"}
            {c.tfm && <div className="text-[11.5px] text-muted">{c.tfm}</div>}
          </td>
          <td className={cn(td, detailCol, "text-ink-2")}>{c.supplier ?? "–"}</td>
          {showLocation && <td className={cn(td, detailCol, "text-ink-2")}>{[c.building_name, c.floor_name, c.room_name].filter(Boolean).join(" › ") || "–"}</td>}
          <td className={cn(td, statusCol)}>
            <ConditionBadge condition={c.condition} />
          </td>
          <td className={cn(td, statusCol)}>
            <ServiceBadge next={c.next_service_at} />
          </td>
        </tr>
      ))}
    </TableShell>
  );
}

// ─── Dokumenter ──────────────────────────────────────────────────────────────

/** Med `place` åpnes dokumentet over siden i stedet for i arkivet */
export function DocumentTable({ documents, showLocation = true, place, group }: { documents: Document[]; showLocation?: boolean; place?: { query: string; name: string }; group?: TableGroup }) {
  const selection = useGroupedRows("documents", documents, group);
  const { orgId } = useOrg();
  const navigate = useNavigate();
  const viewer = usePlaceViewer(place?.query ?? "", place?.name ?? "");
  const inPlace = (d: Document) => Boolean(place) && d.kind !== "ifc";
  return (
    <>
    <TableShell
      selection={selection}
      head={
        <tr>
          {selection && <SelectionCell selection={selection} label="Merk alle viste dokumenter" />}
          <th className={th}>Dokument</th>
          <th className={cn(th, detailCol)}>Type</th>
          {showLocation && <th className={cn(th, detailCol)}>Bygg</th>}
          <th className={cn(th, statusCol)}>Status</th>
          <th className={cn(th, detailCol)}>Lastet opp</th>
        </tr>
      }
    >
      {documents.map((d) => {
        const Icon = fileIcon(d.mime, d.filename);
        const href = documentHref(orgId, d);
        return (
          <tr key={d.id} className={cn("cursor-pointer", selection?.has(d.id) ? "bg-accent-soft" : "hover:bg-panel-2/50")} onClick={() => (inPlace(d) ? viewer.open(d.id) : navigate(href))}>
            {selection && <SelectionCell selection={selection} id={d.id} label={`Merk ${d.title}`} />}
            <td className={cn(td, "w-full max-w-0")}>
              <div className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-muted">
                  <Icon className="size-4" />
                </span>
                <div className="min-w-0">
                  <Link
                    to={href}
                    className="block truncate font-medium hover:underline"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (inPlace(d) && !e.metaKey && !e.ctrlKey) {
                        e.preventDefault();
                        viewer.open(d.id);
                      }
                    }}
                  >
                    {d.title}
                  </Link>
                  <div className="truncate text-[12px] text-muted">
                    {d.filename} · {formatBytes(d.size)}
                    {d.ns3451 && ` · NS ${d.ns3451}`}
                    {d.extracted?.supplier && ` · ${d.extracted.supplier}`}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-muted @3xl:hidden">
                    <DocKindBadge kind={d.kind} />
                    {showLocation && (d.building_name ?? d.property_name)}
                    {formatDate(d.created_at)}
                    <span className="@md:hidden"><DocStatus status={d.status} error={d.error} held={Boolean(d.held_at)} /></span>
                  </div>
                </div>
              </div>
            </td>
            <td className={cn(td, detailCol)}>
              <DocKindBadge kind={d.kind} />
            </td>
            {showLocation && <td className={cn(td, detailCol, "text-ink-2")}>{d.building_name ?? d.property_name ?? "–"}</td>}
            <td className={cn(td, statusCol)}>
              <DocStatus status={d.status} error={d.error} held={Boolean(d.held_at)} />
            </td>
            <td className={cn(td, detailCol, "text-ink-2 whitespace-nowrap")}>{formatDate(d.created_at)}</td>
          </tr>
        );
      })}
    </TableShell>
    {viewer.viewer}
    </>
  );
}
