import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, Route } from "lucide-react";
import { FOCUS_LABEL, isFocus } from "@shared/focus";
import type { AdminBehavior, FlowNode, FunnelStep } from "@shared/types";
import { Card, EmptyState, ErrorState, Loading, Modal, PageHeader, Select, Stat, cn } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatNumber } from "@/lib/format";
import { pageName } from "@/features/clicks/pageNames";
import { Muted, SectionTitle, Table, Td, Th } from "./shared";

const RANGES = [7, 14, 30];
const DAY = 86_400_000;
/** Stien som vises når siden åpnes: den vanligste, så langt */
const AUTO_STEPS = 3;

function duration(ms: number | null): string {
  if (ms == null) return "–";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}

function pct(n: number, of: number): string {
  return of > 0 ? `${Math.round((n / of) * 100)} %` : "–";
}

function topTrail(flow: FlowNode[]): string[] {
  const trail: string[] = [];
  let level = flow;
  while (trail.length < AUTO_STEPS && level[0]) {
    trail.push(level[0].path);
    level = level[0].children;
  }
  return trail;
}

interface Column {
  nodes: FlowNode[];
  total: number;
  exits: number;
  other: number;
}

export function AdminBehaviorPage() {
  const [days, setDays] = useState(30);
  const [org, setOrg] = useState("");
  const data = useQuery({
    queryKey: ["admin", "behavior", days, org],
    queryFn: () => api<AdminBehavior>(`/admin/behavior?days=${days}${org ? `&org=${encodeURIComponent(org)}` : ""}`),
    placeholderData: keepPreviousData,
  });
  const [trail, setTrail] = useState<string[]>([]);

  useEffect(() => {
    if (data.data) setTrail(topTrail(data.data.flow));
  }, [data.data]);

  const columns = useMemo(() => {
    if (!data.data) return [];
    const flow = data.data.flow;
    const out: Column[] = [{ nodes: flow, total: flow.reduce((sum, n) => sum + n.n, 0), exits: 0, other: 0 }];
    let level = flow;
    for (const path of trail) {
      const node = level.find((n) => n.path === path);
      if (!node) break;
      out.push({ nodes: node.children, total: node.n, exits: node.exits, other: node.other });
      level = node.children;
    }
    return out;
  }, [data.data, trail]);

  const series = useMemo(() => {
    if (!data.data) return [];
    const byDay = new Map(data.data.daily.map((d) => [d.day, d]));
    const out: AdminBehavior["daily"] = [];
    const since = new Date(data.data.since);
    for (let t = Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate()); t <= Date.now(); t += DAY) {
      const day = new Date(t).toISOString().slice(0, 10);
      out.push(byDay.get(day) ?? { day, sessions: 0, users: 0 });
    }
    return out;
  }, [data.data]);

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;
  if (!data.data) return null;
  const b = data.data;
  const selected = trail[trail.length - 1] ?? null;
  const selectedPage = selected ? b.pages.find((p) => p.path === selected) : undefined;
  const selectedClicks = selected ? b.clicks.filter((c) => c.path === selected).slice(0, 12) : [];
  const maxDay = Math.max(1, ...series.map((d) => d.sessions));
  const orgOptions = org && !b.orgs.some((o) => o.id === org) ? [{ id: org, name: "Valgt kunde", sessions: 0, users: 0 }, ...b.orgs] : b.orgs;

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Route className="size-5" />}
        title="Adferd"
        subtitle="Hvor kundene starter, hvor de går videre og hva de klikker på. Like sider etter hverandre er slått sammen, så bygg → bygg er ett steg. Plattformadmin telles ikke."
        actions={
          <div className="flex gap-2">
            <Select value={org} onChange={(e) => setOrg(e.target.value)} className="w-56">
              <option value="">Alle kunder</option>
              {orgOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                  {o.sessions ? ` (${o.sessions})` : ""}
                </option>
              ))}
            </Select>
            <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-36">
              {RANGES.map((d) => (
                <option key={d} value={d}>
                  Siste {d} dager
                </option>
              ))}
            </Select>
          </div>
        }
      />

      <FunnelCard b={b} org={org} />

      {b.totals.sessions === 0 ? (
        <EmptyState
          icon={<Route className="size-5" />}
          title="Ingen sidevisninger ennå"
          description="Sidevisningene registreres fra nå. Stiene blir tydelige etter noen dager med bruk."
        />
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 @4xl:grid-cols-4">
            <Stat label="Økter" value={formatNumber(b.totals.sessions)} hint="Ny økt etter 30 minutter uten aktivitet" />
            <Stat label="Brukere" value={formatNumber(b.totals.users)} hint={org ? undefined : `hos ${formatNumber(b.totals.orgs)} ${b.totals.orgs === 1 ? "kunde" : "kunder"}`} />
            <Stat label="Sidevisninger" value={formatNumber(b.totals.views)} />
            <Stat
              label="Sider per økt"
              value={(b.totals.views / Math.max(1, b.totals.sessions)).toLocaleString("nb-NO", { maximumFractionDigits: 1 })}
            />
          </div>

          <Card className="mb-5 p-5">
            <h3 className="mb-4 text-[13.5px] font-semibold">Økter per dag (UTC)</h3>
            <div className="flex h-28 items-end gap-px">
              {series.map((d) => (
                <div key={d.day} className="group flex h-full flex-1 items-end" title={`${formatDate(d.day)}: ${d.sessions} økter · ${d.users} brukere`}>
                  <div className="w-full rounded-t-sm bg-accent/70 group-hover:bg-accent" style={{ height: `${(d.sessions / maxDay) * 100}%`, minHeight: d.sessions > 0 ? 2 : 0 }} />
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex justify-between text-[11.5px] text-muted">
              <span>{formatDate(series[0]?.day)}</span>
              <span>Høyeste dag {maxDay} økter</span>
              <span>{formatDate(series[series.length - 1]?.day)}</span>
            </div>
          </Card>

          <Card padded={false} className="mb-5 overflow-hidden">
            <SectionTitle>Stier</SectionTitle>
            <p className="-mt-1 px-4 pb-3 text-[12.5px] text-muted">
              Startsiden til venstre. Velg en side for å se hvor øktene gikk videre. Prosent er av øktene som kom til steget før.
            </p>
            <div className="flex gap-1 overflow-x-auto px-4 pb-4">
              {columns.map((col, i) => (
                <div key={i} className="flex shrink-0 items-start gap-1">
                  {i > 0 && <ChevronRight className="mt-8 size-4 shrink-0 text-muted" />}
                  <div className="w-56">
                    <div className="mb-1.5 text-[11.5px] font-medium tracking-wide text-muted uppercase">{i === 0 ? "Start" : `Steg ${i + 1}`}</div>
                    <ul className="space-y-1">
                      {col.nodes.map((node) => {
                        const on = trail[i] === node.path;
                        return (
                          <li key={node.path}>
                            <button
                              type="button"
                              onClick={() => setTrail([...trail.slice(0, i), node.path])}
                              title={node.path}
                              className={cn(
                                "relative w-full overflow-hidden rounded-md border px-2.5 py-1.5 text-left text-[12.5px]",
                                on ? "border-accent bg-accent-soft" : "border-line bg-panel hover:bg-panel-2",
                              )}
                            >
                              <span className="absolute inset-y-0 left-0 bg-accent/10" style={{ width: `${(node.n / Math.max(1, col.total)) * 100}%` }} />
                              <span className="relative flex items-center gap-2">
                                <span className="min-w-0 flex-1 truncate font-medium">{pageName(node.path)}</span>
                                <span className="tabular-nums text-muted">{formatNumber(node.n)}</span>
                                <span className="w-10 shrink-0 text-right whitespace-nowrap tabular-nums text-ink-2">{pct(node.n, col.total)}</span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                      {col.other > 0 && (
                        <li className="flex gap-2 px-2.5 py-1 text-[12px] text-muted">
                          <span className="flex-1">Andre sider</span>
                          <span className="tabular-nums">{formatNumber(col.other)}</span>
                          <span className="w-10 shrink-0 text-right whitespace-nowrap tabular-nums">{pct(col.other, col.total)}</span>
                        </li>
                      )}
                      {col.exits > 0 && (
                        <li className="flex gap-2 px-2.5 py-1 text-[12px] text-bad">
                          <span className="flex-1">Gikk ikke videre</span>
                          <span className="tabular-nums">{formatNumber(col.exits)}</span>
                          <span className="w-10 shrink-0 text-right whitespace-nowrap tabular-nums">{pct(col.exits, col.total)}</span>
                        </li>
                      )}
                      {col.nodes.length === 0 && col.exits === 0 && <li className="px-2.5 py-1 text-[12px] text-muted">Stien er lengre enn 6 steg</li>}
                    </ul>
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {selected && (
            <Card padded={false} className="mb-5 overflow-hidden">
              <SectionTitle>Klikk på {pageName(selected)}</SectionTitle>
              <div className="grid gap-5 px-4 py-3 @4xl:grid-cols-[1fr_16rem]">
                {selectedClicks.length === 0 ? (
                  <Muted>Ingen klikk på knapper eller lenker her i perioden.</Muted>
                ) : (
                  <ul className="space-y-1">
                    {selectedClicks.map((c) => (
                      <li key={c.label} className="relative overflow-hidden rounded-md px-2.5 py-1 text-[12.5px]">
                        <span className="absolute inset-y-0 left-0 bg-accent/10" style={{ width: `${(c.n / selectedClicks[0]!.n) * 100}%` }} />
                        <span className="relative flex gap-2">
                          <span className="min-w-0 flex-1 truncate">{c.label}</span>
                          <span className="tabular-nums text-muted">{formatNumber(c.n)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {selectedPage && (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 self-start text-[12.5px]">
                    <dt className="text-muted">Visninger</dt>
                    <dd className="text-right tabular-nums">{formatNumber(selectedPage.views)}</dd>
                    <dt className="text-muted">Startside</dt>
                    <dd className="text-right tabular-nums">{formatNumber(selectedPage.entrances)}</dd>
                    <dt className="text-muted">Sluttet her</dt>
                    <dd className="text-right tabular-nums">{pct(selectedPage.exits, selectedPage.views)}</dd>
                    <dt className="text-muted">Tid på siden</dt>
                    <dd className="text-right tabular-nums">{duration(selectedPage.avg_ms)}</dd>
                  </dl>
                )}
              </div>
            </Card>
          )}

          <h3 className="mb-2 text-[13.5px] font-semibold">Sider</h3>
          <Table minWidth={720}>
            <thead className="border-b border-line bg-panel-2/40">
              <tr>
                <Th>Side</Th>
                <Th className="text-right">Visninger</Th>
                <Th className="text-right">Økter</Th>
                <Th className="text-right">Startside</Th>
                <Th className="text-right">Sluttet her</Th>
                <Th className="text-right">Tid på siden</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {b.pages.map((p) => (
                <tr key={p.path} className="hover:bg-panel-2/50">
                  <Td>
                    <div className="font-medium">{pageName(p.path)}</div>
                    <div className="text-[11.5px] text-muted">{p.path}</div>
                  </Td>
                  <Td className="text-right tabular-nums">{formatNumber(p.views)}</Td>
                  <Td className="text-right tabular-nums">{formatNumber(p.sessions)}</Td>
                  <Td className="text-right tabular-nums">{formatNumber(p.entrances)}</Td>
                  <Td className="text-right tabular-nums">{pct(p.exits, p.views)}</Td>
                  <Td className="text-right tabular-nums">{duration(p.avg_ms)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>

          {!org && b.orgs.length > 0 && (
            <>
              <h3 className="mt-6 mb-2 text-[13.5px] font-semibold">Mest aktive kunder</h3>
              <Table minWidth={520}>
                <thead className="border-b border-line bg-panel-2/40">
                  <tr>
                    <Th>Kunde</Th>
                    <Th className="text-right">Økter</Th>
                    <Th className="text-right">Brukere</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {b.orgs.slice(0, 20).map((o) => (
                    <tr key={o.id} className="hover:bg-panel-2/50">
                      <Td>
                        <Link to={`/admin/orgs/${o.id}`} className="font-medium hover:underline">
                          {o.name}
                        </Link>
                      </Td>
                      <Td className="text-right tabular-nums">{formatNumber(o.sessions)}</Td>
                      <Td className="text-right tabular-nums">{formatNumber(o.users)}</Td>
                      <Td className="text-right">
                        <button type="button" onClick={() => setOrg(o.id)} className="text-[12.5px] text-accent hover:underline">
                          Vis stiene
                        </button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </>
          )}
        </>
      )}
    </div>
  );
}

const STEP_LABEL: Record<FunnelStep, string> = {
  reveal_seen: "Så hva agentene fant",
  focus_set: "Valgte bruksområde selv",
  build_started: "Startet et bygg",
  page_created: "Fikk en side",
  paywall_seen: "Traff grensen",
  checkout_started: "Startet betaling",
  paid: "Betaler",
  digest_sent: "Fikk ukesbrev",
  digest_opened: "Åpnet fra ukesbrevet",
};

/** Organisasjoner uten abonnement gjennom stegene fra «hva agentene fant» til betaling */
function FunnelCard({ b, org }: { b: AdminBehavior; org: string }) {
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const top = Math.max(1, ...b.funnel.map((s) => s.orgs));
  const base = b.funnel.find((s) => s.step === "reveal_seen")?.orgs ?? 0;
  const focusTotal = b.focus.reduce((sum, f) => sum + f.orgs, 0);

  const openPreview = async () => {
    setLoading(true);
    try {
      setPreview(await api<{ subject: string; html: string }>(`/admin/digest/${encodeURIComponent(org)}`));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card className="mb-5 p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="text-[13.5px] font-semibold">Trakt</h3>
        {org && (
          <button type="button" onClick={() => void openPreview()} className="text-[12.5px] text-muted hover:text-ink" disabled={loading}>
            {loading ? "Henter …" : "Forhåndsvis ukesbrevet"}
          </button>
        )}
      </div>
      <div className="grid gap-6 @4xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <ul className="flex flex-col gap-1.5">
          {b.funnel.map((s) => (
            <li key={s.step} className="flex items-center gap-3 text-[12.5px]">
              <span className="w-44 shrink-0 truncate text-ink-2">{STEP_LABEL[s.step]}</span>
              <span className="relative h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-panel-2">
                {s.orgs > 0 && <span className="absolute inset-y-0 left-0 rounded-full bg-accent/80" style={{ width: `${(s.orgs / top) * 100}%` }} />}
              </span>
              <span className="w-10 shrink-0 text-right font-medium tabular-nums">{s.orgs}</span>
              <span className="w-12 shrink-0 text-right text-muted tabular-nums">{s.step === "reveal_seen" || s.step.startsWith("digest") ? "" : pct(s.orgs, base)}</span>
            </li>
          ))}
        </ul>
        <div>
          <div className="mb-2 text-[12.5px] font-medium text-muted">Bruksområde</div>
          {b.focus.length === 0 ? (
            <Muted>Ingen er vurdert ennå.</Muted>
          ) : (
            <ul className="flex flex-col gap-1.5 text-[12.5px]">
              {b.focus.map((f) => (
                <li key={f.focus} className="flex items-center justify-between gap-3">
                  <span className="text-ink-2">{isFocus(f.focus) ? FOCUS_LABEL[f.focus] : f.focus}</span>
                  <span className="tabular-nums">
                    {f.orgs} <span className="text-muted">({pct(f.orgs, focusTotal)}{f.chosen ? `, ${f.chosen} valgt selv` : ""})</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-[11.5px] text-muted">Prosent er andel av dem som så hva agentene fant. Bruksområdet gjetter vi fra Brreg, dokumentene og spørsmålene til kunden velger selv.</p>
        </div>
      </div>
      <Modal open={preview != null} onClose={() => setPreview(null)} title={preview?.subject ?? ""} size="lg">
        {preview && <iframe title="Ukesbrevet" srcDoc={preview.html} sandbox="" className="h-[70vh] w-full rounded-lg border border-line bg-white" />}
      </Modal>
    </Card>
  );
}
