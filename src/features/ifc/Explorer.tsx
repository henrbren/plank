import { useState } from "react";
import { Box, ChevronRight, DoorOpen, Eye, EyeOff, Layers, Search, X } from "lucide-react";
import { Button, IconButton, cn } from "@/components/ui";
import { typeLabel, type Item, type Storey } from "./model";

interface Props {
  storeys: Storey[];
  hidden: Set<number>;
  floor?: Storey;
  onFloor: (id?: number) => void;
  toggle: (id: number) => void;
  counts: Map<string, number>;
  type: string;
  onType: (type: string) => void;
  matches: Item[];
  onPick: (item: Item) => void;
  search: string;
  onSearch: (v: string) => void;
}

export function Explorer({ storeys, hidden, floor, onFloor, toggle, type, onType, counts, matches, onPick, search, onSearch }: Props) {
  const [limit, setLimit] = useState(40);
  const browse = !(search || type);
  const list = browse ? matches.filter((i) => i.space).sort((a, b) => a.label.localeCompare(b.label, "nb", { numeric: true })) : matches;
  return (
    <>
      <div className="mb-3 flex items-center gap-2 rounded-lg border border-line-strong bg-bg px-2.5 focus-within:border-accent">
        <Search className="size-3.5 text-muted" />
        <input
          aria-label="Søk i modellen"
          value={search}
          onChange={(e) => {
            onSearch(e.target.value);
            setLimit(40);
          }}
          placeholder="Rom, utstyr, type eller ID"
          className="min-w-0 flex-1 bg-transparent py-2 text-[13px] outline-none"
        />
        {search && (
          <IconButton size="sm" label="Tøm søk" onClick={() => onSearch("")}>
            <X className="size-3.5" />
          </IconButton>
        )}
      </div>
      {browse && storeys.length > 1 && (
        <div className="mb-4">
          <div className="mb-1 flex items-center justify-between text-[12px] font-semibold">
            Etasjer
            {hidden.size > 0 && (
              <button className="text-accent" onClick={() => onFloor()}>
                Vis alle
              </button>
            )}
          </div>
          {storeys.map((s) => (
            <div key={s.id} className={cn("-mx-1.5 flex items-center rounded-md px-1.5 hover:bg-panel-2", s.id === floor?.id && "bg-panel-2")}>
              <button className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-[13px]" onClick={() => onFloor(s.id === floor?.id ? undefined : s.id)}>
                <Layers className="size-3.5 text-muted" />
                <span className="truncate">{s.name}</span>
              </button>
              <IconButton size="sm" label={`${hidden.has(s.id) ? "Vis" : "Skjul"} ${s.name}`} onClick={() => toggle(s.id)}>
                {hidden.has(s.id) ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </IconButton>
            </div>
          ))}
        </div>
      )}
      <select
        className="mb-3 w-full rounded-lg border border-line bg-panel px-2 py-1.5 text-[12.5px]"
        aria-label="Vis elementtype"
        value={type}
        onChange={(e) => {
          onType(e.target.value);
          setLimit(40);
        }}
      >
        <option value="">Alle elementtyper</option>
        {[...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([t, n]) => (
            <option key={t} value={t}>
              {typeLabel(t)} · {n} ({t})
            </option>
          ))}
      </select>
      <h3 className="text-[12px] font-semibold">
        {browse ? "Rom og soner" : "Treff"} · {list.length}
      </h3>
      {list.slice(0, limit).map((item) => {
        const Icon = item.space ? DoorOpen : Box;
        return (
          <button key={item.express_id} className="flex w-full items-center gap-2 border-b border-line/65 py-2 text-left hover:text-accent" onClick={() => onPick(item)}>
            <Icon className="size-3.5 shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{item.label}</span>
              <span className="block truncate text-[11.5px] text-muted">
                {[item.storey, item.component || item.room || item.part ? "I Plank" : `#${item.express_id}`].filter(Boolean).join(" · ")}
              </span>
            </span>
            <ChevronRight className="size-3.5 shrink-0 text-muted" />
          </button>
        );
      })}
      {list.length === 0 && (
        <p className="mt-2 text-[12.5px] text-muted">{browse ? "Ingen rom i dette utsnittet. Velg en elementtype eller klikk i modellen." : "Ingen treff i dette utsnittet."}</p>
      )}
      {list.length > limit && (
        <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 40)}>
          Vis flere
        </Button>
      )}
    </>
  );
}
