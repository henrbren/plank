import { Fragment, useMemo } from "react";
import { Link, useLocation } from "react-router";
import { Blocks, Layers } from "lucide-react";
import { partLabel } from "@shared/types";
import { cn } from "@/components/ui";
import { useOrg } from "@/lib/app";

export interface StackFloor {
  id: string;
  name: string;
  level: number;
  rooms: number;
}

export interface StackPart {
  id: string;
  parent_id: string | null;
  floor_id: string | null;
  kind: string;
  name: string;
  number: string | null;
  open_tasks?: number;
}

interface StackLayout {
  /** null er seksjoner som ligger rett under bygget */
  columns: (StackPart | null)[];
  rows: { floor: StackFloor; cells: StackPart[][]; count: number }[];
  loose: StackPart[];
}

const byPart = (a: StackPart, b: StackPart) =>
  (a.number ?? "\uffff").localeCompare(b.number ?? "\uffff", "nb", { numeric: true }) || a.name.localeCompare(b.name, "nb", { numeric: true });

/**
 * Etasjene som rader og oppgangene som kolonner. En oppgang er en seksjon uten egen etasje
 * som har enheter i etasjene. Gir null når ingen seksjoner er knyttet til en etasje.
 */
export function stackLayout(floors: StackFloor[], parts: StackPart[]): StackLayout | null {
  const floorIds = new Set(floors.map((f) => f.id));
  const byId = new Map(parts.map((p) => [p.id, p]));
  const placed = (p: StackPart) => p.floor_id !== null && floorIds.has(p.floor_id);
  const top = (p: StackPart) => {
    let cur = p;
    for (let i = 0; i < 8 && cur.parent_id && byId.has(cur.parent_id); i++) cur = byId.get(cur.parent_id)!;
    return cur;
  };
  // Enheter i en seksjon i samme etasje vises gjennom seksjonen
  const onFloor = parts.filter((p) => placed(p) && !(p.parent_id && byId.get(p.parent_id)?.floor_id === p.floor_id));
  if (!onFloor.length) return null;

  const containerOf = (p: StackPart) => {
    const t = top(p);
    return t.id !== p.id && !placed(t) ? t : null;
  };
  const containers = new Map<string, StackPart>();
  let plain = false;
  for (const p of onFloor) {
    const c = containerOf(p);
    if (c) containers.set(c.id, c);
    else plain = true;
  }
  const columns: (StackPart | null)[] = [...(plain ? [null] : []), ...[...containers.values()].sort(byPart)];
  const column = new Map(columns.map((c, i) => [c?.id ?? "", i]));
  const rows = [...floors]
    .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, "nb"))
    .map((floor) => {
      const cells = columns.map(() => [] as StackPart[]);
      let count = 0;
      for (const p of onFloor) {
        if (p.floor_id !== floor.id) continue;
        cells[column.get(containerOf(p)?.id ?? "")!]!.push(p);
        count++;
      }
      for (const cell of cells) cell.sort(byPart);
      return { floor, cells, count };
    });
  const loose = parts.filter((p) => !p.parent_id && !placed(p) && !containers.has(p.id)).sort(byPart);
  return { columns, rows, loose };
}

/** Snitt av bygget: etasjene ovenfra og ned, med seksjonene og enhetene i hver etasje */
export function FloorStack({ floors, parts, compact = false, go }: { floors: StackFloor[]; parts: StackPart[]; compact?: boolean; go?: (to: string) => void }) {
  const { orgId } = useOrg();
  const { pathname } = useLocation();
  const layout = useMemo(() => stackLayout(floors, parts), [floors, parts]);
  if (!layout) return null;
  const { columns, rows, loose } = layout;
  const header = columns.some(Boolean);
  const here = (to: string) => pathname === to || pathname.startsWith(`${to}/`);
  const partTo = (p: StackPart) => `/o/${orgId}/parts/${p.id}`;
  const pick = (to: string) => (e: React.MouseEvent) => {
    if (!go || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(to);
  };
  const template = `${compact ? "minmax(5.5rem,7rem)" : "minmax(7.5rem,9.5rem)"} repeat(${columns.length}, minmax(${compact ? "7rem" : "9rem"}, 1fr))`;

  const tile = (p: StackPart) => {
    const to = partTo(p);
    const tasks = p.open_tasks ?? 0;
    return (
      <Link
        key={p.id}
        to={to}
        onClick={pick(to)}
        title={[partLabel(p), p.kind, tasks > 0 && `${tasks} åpne oppgaver`].filter(Boolean).join(" · ")}
        className={cn(
          "relative flex max-w-[11rem] min-w-0 flex-col rounded-md border px-2 leading-tight transition-colors",
          compact ? "py-1" : "py-1.5",
          here(to) ? "border-accent bg-accent-soft" : "border-line bg-bg hover:border-line-strong hover:bg-panel-2",
        )}
      >
        <span className="truncate text-[12.5px] font-medium tabular-nums">{p.number ?? p.name}</span>
        {!compact && p.number && <span className="truncate text-[11px] text-muted">{p.name}</span>}
        {tasks > 0 && <span className="absolute -top-1 -right-1 size-2 rounded-full bg-warn ring-2 ring-panel" />}
      </Link>
    );
  };

  return (
    <div className={cn("overflow-x-auto rounded-xl border border-line", compact ? "bg-bg/40" : "bg-panel")}>
      <div className="grid" style={{ gridTemplateColumns: template }}>
        {header && (
          <>
            <div className="flex items-center px-3 py-2 text-[11px] font-medium tracking-wide text-muted uppercase">Etasje</div>
            {columns.map((c) =>
              c ? (
                <Link
                  key={c.id}
                  to={partTo(c)}
                  onClick={pick(partTo(c))}
                  className={cn("flex min-w-0 items-center gap-1.5 border-l border-line px-3 py-2 text-[12.5px] font-medium hover:bg-panel-2", here(partTo(c)) && "text-accent")}
                >
                  <Blocks className="size-3.5 shrink-0 text-muted" />
                  <span className="truncate">{partLabel(c)}</span>
                </Link>
              ) : (
                <div key="" className="flex items-center border-l border-line px-3 py-2 text-[12.5px] text-muted">
                  Bygget
                </div>
              ),
            )}
          </>
        )}
        {rows.map(({ floor, cells, count }, i) => {
          const to = `/o/${orgId}/floors/${floor.id}`;
          const line = (i > 0 || header) && "border-t border-line";
          const meta = [count > 0 && `${count} ${count === 1 ? "enhet" : "enheter"}`, floor.rooms > 0 && `${floor.rooms} rom`].filter(Boolean).join(" · ");
          return (
            <Fragment key={floor.id}>
              <Link to={to} onClick={pick(to)} className={cn("flex min-w-0 flex-col justify-center px-3 hover:bg-panel-2", compact ? "py-1.5" : "py-2", line, here(to) && "bg-accent-soft")}>
                <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
                  <Layers className="size-3.5 shrink-0 text-muted" />
                  <span className="truncate">{floor.name}</span>
                </span>
                {!compact && <span className="truncate pl-5 text-[11.5px] text-muted">{meta || "Tom"}</span>}
              </Link>
              {cells.map((cell, c) => (
                <div key={c} className={cn("flex min-w-0 flex-wrap content-center gap-1 border-l border-line p-1.5", line)}>
                  {cell.map(tile)}
                </div>
              ))}
            </Fragment>
          );
        })}
        {loose.length > 0 && (
          <>
            <div className={cn("flex items-center px-3 py-2 text-[12.5px] text-muted", "border-t border-line")}>Uten etasje</div>
            <div className="flex min-w-0 flex-wrap content-center gap-1 border-t border-l border-line p-1.5" style={{ gridColumn: `span ${columns.length}` }}>
              {loose.map(tile)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
