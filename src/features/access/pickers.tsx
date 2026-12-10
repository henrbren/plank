import { useEffect, useRef, useState, type ReactNode } from "react";
import { Building2, Check, ChevronRight, MapPin, Search } from "lucide-react";
import type { TreeProperty } from "@shared/types";
import { cn, Input } from "@/components/ui";

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function scopeSummary(props: number, blds: number): string {
  return [props ? plural(props, "eiendom", "eiendommer") : "", blds ? plural(blds, "bygg", "bygg") : ""].filter(Boolean).join(" og ") || "ingenting";
}

export function Choice({ active, onClick, icon, title, body, disabled }: { active: boolean; onClick: () => void; icon: ReactNode; title: string; body: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "relative flex flex-1 items-start gap-2.5 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        active ? "border-accent bg-accent-soft/50 ring-2 ring-accent/15" : "border-line bg-panel hover:border-line-strong hover:bg-panel-2/50",
      )}
    >
      <span className={cn("mt-0.5", active ? "text-accent" : "text-muted")}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-[13.5px] font-semibold">{title}</span>
        <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-2">{body}</span>
      </span>
      {active && <Check className="absolute top-3 right-3 size-4 text-accent" />}
    </button>
  );
}

export function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div>
        <h3 className="text-[13px] font-semibold text-ink">{title}</h3>
        {hint && <p className="text-[12.5px] text-muted">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function TriCheck({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate?: boolean; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate) && !checked;
  }, [indeterminate, checked]);
  return <input ref={ref} type="checkbox" aria-label={label} className="size-4 shrink-0 cursor-pointer accent-[var(--accent)]" checked={checked} onChange={onChange} />;
}

export function PlacePicker({
  tree,
  props,
  blds,
  onChange,
}: {
  tree: TreeProperty[];
  props: Set<string>;
  blds: Set<string>;
  onChange: (props: Set<string>, blds: Set<string>) => void;
}) {
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(tree.filter((p) => p.buildings.some((b) => blds.has(b.id))).map((p) => p.id)));
  const needle = q.trim().toLowerCase();
  const visible = needle
    ? tree
        .map((p) => (p.name.toLowerCase().includes(needle) || (p.city ?? "").toLowerCase().includes(needle) ? p : { ...p, buildings: p.buildings.filter((b) => b.name.toLowerCase().includes(needle)) }))
        .filter((p) => p.name.toLowerCase().includes(needle) || (p.city ?? "").toLowerCase().includes(needle) || p.buildings.length > 0)
    : tree;

  const toggleProperty = (p: TreeProperty) => {
    const nextProps = new Set(props);
    const nextBlds = new Set(blds);
    if (nextProps.has(p.id)) nextProps.delete(p.id);
    else nextProps.add(p.id);
    for (const b of p.buildings) nextBlds.delete(b.id);
    onChange(nextProps, nextBlds);
  };
  const toggleBuilding = (p: TreeProperty, id: string) => {
    const nextProps = new Set(props);
    const nextBlds = new Set(blds);
    if (nextProps.has(p.id)) {
      // Fra hele eiendommen til alle bygg unntatt dette
      nextProps.delete(p.id);
      for (const b of p.buildings) if (b.id !== id) nextBlds.add(b.id);
    } else if (nextBlds.has(id)) nextBlds.delete(id);
    else nextBlds.add(id);
    onChange(nextProps, nextBlds);
  };

  if (tree.length === 0) return <p className="rounded-xl border border-dashed border-line p-4 text-[13px] text-muted">Organisasjonen har ingen eiendommer ennå.</p>;

  return (
    <div className="overflow-hidden rounded-xl border border-line">
      {tree.length > 5 && (
        <div className="border-b border-line bg-panel-2/40 p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Søk etter eiendom eller bygg" className="h-8 pl-8 text-[13px]" />
          </div>
        </div>
      )}
      <ul className="max-h-72 divide-y divide-line overflow-y-auto">
        {visible.map((p) => {
          const whole = props.has(p.id);
          const some = p.buildings.filter((b) => blds.has(b.id)).length;
          const isOpen = needle ? true : expanded.has(p.id);
          return (
            <li key={p.id}>
              <div className={cn("flex items-center gap-2.5 px-3 py-2", (whole || some > 0) && "bg-accent-soft/25")}>
                <TriCheck checked={whole} indeterminate={some > 0} onChange={() => toggleProperty(p)} label={`Hele ${p.name}`} />
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() =>
                    p.buildings.length &&
                    setExpanded((s) => {
                      const n = new Set(s);
                      if (n.has(p.id)) n.delete(p.id);
                      else n.add(p.id);
                      return n;
                    })
                  }
                >
                  <MapPin className="size-3.5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">{p.name}</span>
                    <span className="block text-[11.5px] text-muted">
                      {[p.city, plural(p.buildings.length, "bygg", "bygg")].filter(Boolean).join(" · ")}
                      {whole ? " · hele eiendommen" : some ? ` · ${some} valgt` : ""}
                    </span>
                  </span>
                  {p.buildings.length > 0 && <ChevronRight className={cn("size-4 shrink-0 text-muted transition-transform", isOpen && "rotate-90")} />}
                </button>
              </div>
              {isOpen && p.buildings.length > 0 && (
                <ul className="bg-panel-2/30 pb-1">
                  {p.buildings.map((b) => (
                    <li key={b.id}>
                      <label className="flex cursor-pointer items-center gap-2.5 py-1.5 pr-3 pl-9 hover:bg-panel-2/60">
                        <TriCheck checked={whole || blds.has(b.id)} onChange={() => toggleBuilding(p, b.id)} label={b.name} />
                        <Building2 className="size-3.5 shrink-0 text-muted" />
                        <span className="truncate text-[13px]">{b.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {visible.length === 0 && <li className="px-3 py-4 text-[13px] text-muted">Ingen treff på «{q}».</li>}
      </ul>
    </div>
  );
}
