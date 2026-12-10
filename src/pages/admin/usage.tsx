import { useMemo, useState } from "react";
import { Link } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import type { AdminUsage } from "@shared/types";
import { Card, ErrorState, Loading, PageHeader, Select, Stat } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatNumber, formatOre } from "@/lib/format";
import { Muted, SectionTitle, Table, Td, Th } from "./shared";

const SOURCE: Record<string, string> = { chat: "Samtaler i agentpanelet", schedule: "Planlagte agenter", document: "Dokumentlesing" };
const RANGES = [7, 30, 90, 365];
const DAY = 86_400_000;

function modelName(id: string) {
  const m = /claude-([a-z]+)-(\d+)-(\d+)/.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : id;
}

function tokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString("nb-NO", { maximumFractionDigits: 1 })} mill.`;
  if (n >= 1000) return `${Math.round(n / 1000).toLocaleString("nb-NO")} k`;
  return String(n);
}

export function AdminUsagePage() {
  const [days, setDays] = useState(30);
  const data = useQuery({ queryKey: ["admin", "usage", days], queryFn: () => api<AdminUsage>(`/admin/usage?days=${days}`), placeholderData: keepPreviousData });

  const series = useMemo(() => {
    if (!data.data) return [];
    const byDay = new Map(data.data.daily.map((d) => [d.day, d]));
    const out: AdminUsage["daily"] = [];
    const start = Date.UTC(new Date(data.data.since).getUTCFullYear(), new Date(data.data.since).getUTCMonth(), new Date(data.data.since).getUTCDate());
    for (let t = start; t <= Date.now(); t += DAY) {
      const day = new Date(t).toISOString().slice(0, 10);
      out.push(byDay.get(day) ?? { day, cost_ore: 0, billed_ore: 0, calls: 0 });
    }
    return out;
  }, [data.data]);

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;
  if (!data.data) return null;
  const u = data.data;
  const max = Math.max(1, ...series.map((d) => d.cost_ore));

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Sparkles className="size-5" />}
        title="AI-bruk"
        subtitle="Hva Claude koster oss, og hva kundene faktureres. Kostnad er det Anthropic tar. Fakturerbart er bruk hos kunder med aktivt abonnement, med påslag og mva."
        actions={
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-40">
            {RANGES.map((d) => (
              <option key={d} value={d}>
                Siste {d} dager
              </option>
            ))}
          </Select>
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 @4xl:grid-cols-4">
        <Stat label="Kostnad" value={formatOre(u.totals.cost_ore)} hint={`${formatOre(Math.round(u.totals.cost_ore / Math.max(1, days)))} per dag i snitt`} />
        <Stat label="Fakturerbart" value={formatOre(u.totals.billable_ore)} hint="Kunder med abonnement, inkl. påslag og mva" />
        <Stat label="Prøvebruk" value={formatOre(u.totals.billed_ore - u.totals.billable_ore)} hint="Utsalgspris, faktureres ikke" />
        <Stat label="AI-kall" value={formatNumber(u.totals.calls)} />
      </div>

      <Card className="mb-5 p-5">
        <h3 className="mb-4 text-[13.5px] font-semibold">Kostnad per dag (UTC)</h3>
        {u.totals.calls === 0 ? (
          <p className="text-[13px] text-muted">Ingen AI-bruk i perioden.</p>
        ) : (
          <>
            <div className="flex h-40 items-end gap-px">
              {series.map((d) => (
                <div key={d.day} className="group relative flex h-full flex-1 items-end" title={`${formatDate(d.day)}: ${formatOre(d.cost_ore)} · ${d.calls} kall`}>
                  <div className="w-full rounded-t-sm bg-accent/70 group-hover:bg-accent" style={{ height: `${(d.cost_ore / max) * 100}%`, minHeight: d.cost_ore > 0 ? 2 : 0 }} />
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex justify-between text-[11.5px] text-muted">
              <span>{formatDate(series[0]?.day)}</span>
              <span>Høyeste dag {formatOre(max)}</span>
              <span>{formatDate(series[series.length - 1]?.day)}</span>
            </div>
          </>
        )}
      </Card>

      <div className="mb-5 grid gap-5 lg:grid-cols-2">
        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Per modell</SectionTitle>
          {u.models.length === 0 ? (
            <Muted>Ingen bruk.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {u.models.map((m) => (
                <li key={m.model} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <div>
                    <div className="font-medium">{modelName(m.model)}</div>
                    <div className="text-[12px] text-muted">
                      {formatNumber(m.calls)} kall · {tokens(m.input_tokens)} inn · {tokens(m.output_tokens)} ut
                    </div>
                  </div>
                  <span className="tabular-nums">{formatOre(m.cost_ore)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Per bruksområde</SectionTitle>
          {u.sources.length === 0 ? (
            <Muted>Ingen bruk.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {u.sources.map((s) => (
                <li key={s.source} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <div>
                    <div className="font-medium">{SOURCE[s.source] ?? s.source}</div>
                    <div className="text-[12px] text-muted">{formatNumber(s.calls)} kall</div>
                  </div>
                  <span className="tabular-nums">{formatOre(s.cost_ore)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <h3 className="mb-2 text-[13.5px] font-semibold">Kunder med mest bruk</h3>
      {u.orgs.length === 0 ? (
        <p className="text-[13px] text-muted">Ingen bruk i perioden.</p>
      ) : (
        <Table minWidth={640}>
          <thead className="border-b border-line bg-panel-2/40">
            <tr>
              <Th>Kunde</Th>
              <Th className="text-right">Kall</Th>
              <Th className="text-right">Kostnad</Th>
              <Th className="text-right">Fakturerbart</Th>
              <Th className="text-right">Prøvebruk</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {u.orgs.map((o) => (
              <tr key={o.org_id} className="hover:bg-panel-2/50">
                <Td>
                  <Link to={`/admin/orgs/${o.org_id}`} className="font-medium hover:underline">
                    {o.org_name}
                  </Link>
                </Td>
                <Td className="text-right tabular-nums">{formatNumber(o.calls)}</Td>
                <Td className="text-right tabular-nums">{formatOre(o.cost_ore)}</Td>
                <Td className="text-right tabular-nums">{o.billable_ore ? formatOre(o.billable_ore) : <span className="text-muted">–</span>}</Td>
                <Td className="text-right tabular-nums">{o.billed_ore - o.billable_ore ? formatOre(o.billed_ore - o.billable_ore) : <span className="text-muted">–</span>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
