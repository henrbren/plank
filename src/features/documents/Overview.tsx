import type { ReactNode } from "react";
import { LayoutDashboard, Sparkles } from "lucide-react";
import { DOCUMENT_KINDS, type DocumentRow } from "@shared/types";
import { formatDate } from "@/lib/format";
import { Button, Card, CardHeader, Stat, cn } from "@/components/ui";
import { AiStateIcon } from "./ai";
import { collectionFacts, countLabel, needsAi } from "./model";

function WarrantyBadge({ days }: { days: number }) {
  const tone = days < 0 ? "bg-bad-soft text-bad" : days <= 90 ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok";
  const text = days < 0 ? `Utløpt for ${Math.abs(days)} d siden` : days === 0 ? "Utløper i dag" : days <= 120 ? `Om ${days} d` : `Om ${Math.round(days / 30)} mnd`;
  return <span className={cn("inline-flex h-5.5 items-center rounded-full px-2 text-[12px] font-medium whitespace-nowrap", tone)}>{text}</span>;
}

function RowButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 border-b border-line px-1 py-2 text-left last:border-b-0 hover:bg-panel-2/60">
      {children}
    </button>
  );
}

/**
 * Oversikt over en samling dokumenter (en mappe, et bygg, en type …): det AI har hentet ut,
 * samlet i nøkkeltall, anlegg, leverandører og garantier.
 */
export function CollectionOverview({
  rows,
  name,
  onOpen,
  onMakePage,
}: {
  rows: DocumentRow[];
  name: string;
  onOpen: (id: string) => void;
  onMakePage: () => void;
}) {
  const facts = collectionFacts(rows);
  const unread = rows.filter((r) => needsAi(r.ai));
  const pct = facts.read + facts.unread > 0 ? Math.round((facts.read / (facts.read + facts.unread)) * 100) : 100;
  const soon = facts.warranties.filter((w) => w.days <= 365);
  const maxKind = facts.byKind[0]?.count ?? 1;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 @4xl:grid-cols-4">
        <Stat label="Dokumenter" value={facts.total.toLocaleString("nb-NO")} />
        <Stat label="Lest av AI" value={`${pct} %`} hint={facts.unread ? `${countLabel(facts.unread)} gjenstår` : "Alt er lest"} />
        <Stat label="Leverandører" value={facts.suppliers.length} hint={facts.suppliers[0] ? `Flest: ${facts.suppliers[0].name}` : "Ingen funnet ennå"} />
        <Stat label="Garantier innen ett år" value={soon.length} tone={soon.some((w) => w.days < 0) ? "bad" : soon.some((w) => w.days <= 90) ? "warn" : undefined} hint={`${facts.warranties.length} med garantidato`} />
      </div>

      <Card padded={false}>
        <div className="px-4 pt-4">
          <CardHeader title="Anlegg og leverandører" />
        </div>
        {facts.equipment.length === 0 ? (
          <p className="px-4 pb-4 text-[13px] text-muted">AI har ikke funnet anlegg, leverandører eller service i disse dokumentene ennå.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13.5px]">
              <thead>
                <tr className="border-b border-line text-left text-[11.5px] tracking-wide text-muted uppercase">
                  <th className="px-4 py-2 font-medium">Anlegg</th>
                  <th className="px-4 py-2 font-medium">Leverandør</th>
                  <th className="hidden px-4 py-2 font-medium @3xl:table-cell">Siste service</th>
                  <th className="hidden px-4 py-2 font-medium @3xl:table-cell">Intervall</th>
                  <th className="px-4 py-2 font-medium">Garanti</th>
                </tr>
              </thead>
              <tbody>
                {facts.equipment.slice(0, 60).map((r) => (
                  <tr key={r.id} className="cursor-pointer border-b border-line last:border-b-0 hover:bg-panel-2/60" onClick={() => onOpen(r.id)}>
                    <td className="max-w-72 px-4 py-2">
                      <div className="truncate font-medium">{r.component ?? r.title}</div>
                      {r.component && <div className="truncate text-[12px] text-muted">{r.title}</div>}
                    </td>
                    <td className="px-4 py-2 text-ink-2">{r.supplier ?? r.manufacturer ?? "–"}</td>
                    <td className="hidden px-4 py-2 text-ink-2 tabular-nums @3xl:table-cell">{r.last_service_at ? formatDate(r.last_service_at) : "–"}</td>
                    <td className="hidden px-4 py-2 text-ink-2 @3xl:table-cell">{r.service_interval_months ? `${r.service_interval_months} mnd` : "–"}</td>
                    <td className="px-4 py-2">
                      {r.warranty_until ? <WarrantyBadge days={Math.round((Date.parse(r.warranty_until) - Date.now()) / 86_400_000)} /> : <span className="text-muted">–</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-2">
        <Card>
          <CardHeader title="Typer" />
          <div className="flex flex-col gap-2">
            {facts.byKind.map((k) => (
              <div key={k.kind} className="flex items-center gap-3 text-[13px]">
                <span className="w-40 shrink-0 truncate text-ink-2">{DOCUMENT_KINDS[k.kind]}</span>
                <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-panel-2">
                  <span className="block h-full rounded-full bg-accent/70" style={{ width: `${(k.count / maxKind) * 100}%` }} />
                </span>
                <span className="w-8 shrink-0 text-right text-muted tabular-nums">{k.count}</span>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHeader title="Garantier" />
          {facts.warranties.length === 0 ? (
            <p className="text-[13px] text-muted">Ingen garantidatoer funnet.</p>
          ) : (
            <div>
              {facts.warranties.slice(0, 8).map((w) => (
                <RowButton key={w.row.id} onClick={() => onOpen(w.row.id)}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px]">{w.row.component ?? w.row.title}</span>
                    <span className="block text-[12px] text-muted">{formatDate(w.row.warranty_until)}</span>
                  </span>
                  <WarrantyBadge days={w.days} />
                </RowButton>
              ))}
            </div>
          )}
        </Card>
      </div>

      {unread.length > 0 && (
        <Card>
          <CardHeader title="Ikke lest av AI" />
          {unread.slice(0, 8).map((r) => (
            <RowButton key={r.id} onClick={() => onOpen(r.id)}>
              <AiStateIcon state={r.ai} />
              <span className="min-w-0 flex-1 truncate text-[13.5px]">{r.title}</span>
              <span className="text-[12px] text-muted">{formatDate(r.created_at)}</span>
            </RowButton>
          ))}
          {unread.length > 8 && <p className="pt-2 text-[12.5px] text-muted">og {unread.length - 8} til</p>}
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line-strong px-4 py-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-ink-2">
          <LayoutDashboard className="size-4.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold">Lag en egen side for «{name}»</div>
          <p className="text-[12.5px] text-muted">Agenten bygger en side med levende data fra dokumentene – som du kan feste i menyen eller dele.</p>
        </div>
        <Button size="sm" icon={<Sparkles className="size-3.5 text-accent" />} onClick={onMakePage}>
          Lag side med AI
        </Button>
      </div>
    </div>
  );
}
