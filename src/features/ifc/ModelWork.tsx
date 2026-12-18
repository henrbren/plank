import { useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight, ChevronRight, ClipboardList, FileText, LayoutDashboard, LocateFixed, Wrench, type LucideIcon } from "lucide-react";
import { DOCUMENT_KINDS, TASK_PRIORITIES, TASK_STATUSES, type Task } from "@shared/types";
import { useOrg, useOrgQuery } from "@/lib/app";
import { formatDate } from "@/lib/format";
import { TaskFocus, TaskFormModal } from "@/components/forms";
import { Button, cn, ErrorState, IconButton, KeyValues, Loading, Modal } from "@/components/ui";
import { usePlaceViewer } from "@/features/documents/PlaceViewer";
import { PlacePageView } from "@/features/places/PlacePages";
import { serviceDue, type Model, type Work, type Layer } from "./model";

interface WorkProps {
  building: string;
  model: Model;
  work: Work;
  today: string;
  layer: Layer;
  onLayer: (layer: Layer) => void;
  onLocate: (target: ReturnType<Model["target"]>) => void;
  selected?: number;
}

export function ModelWork({ building, model, work, today, layer, onLayer, onLocate, selected }: WorkProps) {
  const { orgId } = useOrg();
  const docs = usePlaceViewer(`building_id=${building}&limit=10000`, "Dokumenter i bygget");
  const [task, setTask] = useState<string>();
  const [page, setPage] = useState<Work["pages"][number]>();
  const due = work.components.filter((c) => serviceDue(c, today));
  const groups = [
    ["tasks", "Åpne oppgaver", work.tasks.length],
    ["service", "Service nå", due.length],
    ["pages", "Sider", work.pages.length],
    ["components", "Komponenter", work.components.length],
    ["documents", "Dokumenter", work.documents.length],
  ] as const;
  const [limit, setLimit] = useState(20);
  const filter = (l: Layer) => {
    setLimit(20);
    onLayer(layer === l ? "all" : l);
  };
  const section = <T,>(
    key: Layer,
    label: string,
    items: T[],
    rowOf: (item: T) => { id: string; title: string; note?: string; urgent?: boolean; icon: LucideIcon; target: ReturnType<Model["target"]>; open?: () => void; href?: string },
  ) => {
    if (!items.length || (layer !== "all" && layer !== key)) return null;
    const count = layer === "all" ? 3 : limit;
    return (
      <section className="mt-4">
        <button className="mb-1 flex w-full items-center gap-1.5 text-left text-[12px] font-semibold text-ink-2 hover:text-accent" onClick={() => filter(key)}>
          {label}
          <span className="text-muted">{items.length}</span>
          {layer === "all" && <ChevronRight className="ml-auto size-3.5" />}
        </button>
        {items
          .slice(0, count)
          .map(rowOf)
          .map((row) => {
            const { item, floor } = row.target;
            const locate = item?.hasShape ? item.express_id !== selected : !selected && !!floor;
            const body = (
              <>
                <row.icon className={cn("mt-0.5 size-3.5 shrink-0 text-muted", row.urgent && "text-bad", key === "pages" && "text-accent")} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{row.title}</span>
                  {row.note && <span className={cn("block truncate text-[11.5px] text-muted", row.urgent && "text-bad")}>{row.note}</span>}
                </span>
                {!locate && <ArrowUpRight className="size-3.5 shrink-0 self-center text-muted" />}
              </>
            );
            const cls = "flex min-w-0 flex-1 items-start gap-2 rounded-md px-1.5 py-2 text-left hover:bg-panel-2";
            return (
              <div key={row.id} className="-mx-1.5 flex items-center gap-1 border-b border-line/65">
                {row.href ? (
                  <Link to={row.href} title={row.title} className={cls}>
                    {body}
                  </Link>
                ) : (
                  <button onClick={row.open} title={row.title} className={cls}>
                    {body}
                  </button>
                )}
                {locate && (
                  <IconButton size="sm" label={`Vis ${item?.hasShape ? item.label : floor?.name} i modellen`} onClick={() => onLocate(row.target)}>
                    <LocateFixed className="size-4" />
                  </IconButton>
                )}
              </div>
            );
          })}
        {items.length > count && (
          <button className="mt-2 text-[12px] font-medium text-accent" onClick={() => (layer === "all" ? filter(key) : setLimit(limit + 20))}>
            Vis flere ({items.length - count})
          </button>
        )}
      </section>
    );
  };
  const equipment = layer === "service" ? due : work.components;
  const hasWork = groups.some(([key, , n]) => n && (layer === "all" || key === layer));
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        {groups.map(([key, label, n]) =>
          n || layer === key ? (
            <button
              key={key}
              aria-pressed={layer === key}
              onClick={() => filter(key)}
              className={cn(
                "rounded-full border px-2 py-1 text-[11.5px] font-medium",
                layer === key ? "border-ink bg-ink text-bg" : "border-line bg-panel text-ink-2 hover:border-line-strong",
              )}
            >
              {label} · {n}
            </button>
          ) : null,
        )}
      </div>
      {!hasWork && (
        <div className="mt-2 text-[12.5px] leading-relaxed text-muted">
          {layer === "all" ? (
            "Ingen åpne oppgaver, komponenter, sider eller dokumenter er knyttet hit ennå."
          ) : (
            <Button variant="ghost" size="sm" onClick={() => filter(layer)}>
              Vis alt
            </Button>
          )}
        </div>
      )}
      {section("pages", "Sider i Plank", work.pages, (p) => ({
        ...p,
        icon: LayoutDashboard,
        target: model.target(p),
        open: () => setPage(p),
      }))}
      {section("tasks", "Åpne oppgaver", work.tasks, (t) => ({
        ...t,
        icon: ClipboardList,
        target: model.target(t),
        open: () => setTask(t.id),
        note: [t.type === "avvik" && "Avvik", t.due_date && `Frist ${formatDate(t.due_date)}`].filter(Boolean).join(" · "),
        urgent: t.priority === "critical" || !!(t.due_date && t.due_date < today),
      }))}
      {section(layer === "service" ? "service" : "components", layer === "service" ? "Service i dag og på overtid" : "Komponenter", equipment, (c) => ({
        ...c,
        title: c.name,
        icon: Wrench,
        target: model.target(c, c),
        href: `/o/${orgId}/components/${c.id}`,
        note: [c.condition, c.next_service_at && `Service ${formatDate(c.next_service_at)}`].filter(Boolean).join(" · "),
        urgent: !!(c.next_service_at && c.next_service_at < today),
      }))}
      {section("documents", "Dokumenter", work.documents, (d) => ({
        ...d,
        icon: FileText,
        target: model.target(d),
        note: DOCUMENT_KINDS[d.kind],
        open: () => docs.open(d.id),
      }))}
      {docs.viewer}
      {task && <ModelTask id={task} onClose={() => setTask(undefined)} />}
      {page && (
        <Modal open title={page.title} size="xl" onClose={() => setPage(undefined)}>
          <PlacePageView artifact={page} />
        </Modal>
      )}
    </>
  );
}

function ModelTask({ id, onClose }: { id: string; onClose: () => void }) {
  const { canEdit } = useOrg();
  const task = useOrgQuery<Task>(`/tasks/${id}`);
  if (task.data && canEdit) return <TaskFormModal open task={task.data} onClose={onClose} />;
  const t = task.data;
  return (
    <Modal open title={t?.title ?? "Oppgave"} onClose={onClose}>
      {t && <TaskFocus task={t} />}
      {task.error ? (
        <ErrorState error={task.error} />
      ) : t ? (
        <KeyValues
          items={[
            ["Status", TASK_STATUSES[t.status]],
            ["Prioritet", TASK_PRIORITIES[t.priority]],
            ["Frist", formatDate(t.due_date)],
            ["Ansvarlig", t.assignee],
            ["Beskrivelse", t.description],
          ]}
        />
      ) : (
        <Loading />
      )}
    </Modal>
  );
}
