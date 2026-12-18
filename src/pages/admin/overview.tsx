import type { ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ChevronRight, Gauge, Info } from "lucide-react";
import type { AdminAccessRequest, AdminLogEntry, AdminOps, AdminOrg, AdminSecurity, AdminTotals } from "@shared/types";
import { Card, cn, ErrorState, Loading, PageHeader, Stat } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatNumber, formatOre } from "@/lib/format";
import { LogList } from "./log";
import { Muted, SectionTitle, StatusBadge } from "./shared";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

interface Attention {
  tone: "bad" | "warn" | "info";
  text: ReactNode;
  to: string;
}

const ICON = { bad: AlertTriangle, warn: AlertTriangle, info: Info };
const TONE = { bad: "text-bad", warn: "text-warn", info: "text-info" };

export function AdminOverview() {
  const orgs = useQuery({ queryKey: ["admin", "orgs"], queryFn: () => api<{ orgs: AdminOrg[]; totals: AdminTotals | null }>("/admin") });
  const ops = useQuery({ queryKey: ["admin", "ops"], queryFn: () => api<AdminOps>("/admin/ops"), refetchInterval: 60_000 });
  const security = useQuery({ queryKey: ["admin", "security"], queryFn: () => api<AdminSecurity>("/admin/security") });
  const requests = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => api<{ requests: AdminAccessRequest[] }>("/admin/access-requests") });
  const log = useQuery({ queryKey: ["admin", "log", "overview"], queryFn: () => api<{ entries: AdminLogEntry[] }>("/admin/log") });

  if (orgs.isLoading || ops.isLoading || security.isLoading) return <Loading />;
  const error = orgs.error ?? ops.error ?? security.error;
  if (error) return <ErrorState error={error} />;

  const list = orgs.data?.orgs ?? [];
  const totals = orgs.data?.totals;
  const o = ops.data;
  const s = security.data;
  const pending = (requests.data?.requests ?? []).filter((r) => r.status === "pending" || r.status === "approving");
  const failedRequests = (requests.data?.requests ?? []).filter((r) => r.ms_error && r.status !== "approved" && r.status !== "rejected");

  const items: Attention[] = [];
  if (o) {
    if (!o.pulses.cron || Date.now() - o.pulses.cron > 20 * MIN) items.push({ tone: "bad", text: "Cron har ikke kjørt på over 20 minutter", to: "/admin/drift" });
    if (o.documents.stuck) items.push({ tone: "warn", text: `${o.documents.stuck} dokumenter har hengt i behandling i over 2 timer`, to: "/admin/drift" });
    if (o.agents.stuck) items.push({ tone: "warn", text: `${o.agents.stuck} agentkjøringer henger`, to: "/admin/drift" });
    if (o.invoice_errors.length) items.push({ tone: "bad", text: `${o.invoice_errors.length} fakturalinjer for AI-bruk feilet`, to: "/admin/drift" });
    const importErrors = o.imports.filter((r) => r.status === "error").length;
    if (importErrors) items.push({ tone: "warn", text: `${importErrors} hentinger fra Boligmappa har feilet`, to: "/admin/drift" });
  }
  const pastDue = list.filter((x) => x.billing_status === "past_due").length;
  if (pastDue) items.push({ tone: "bad", text: `${pastDue} kunder har forfalt betaling`, to: "/admin/kunder?filter=past_due" });
  const over = list.filter((x) => x.buildings > x.effective_limit).length;
  if (over) items.push({ tone: "warn", text: `${over} kunder er over byggkvoten`, to: "/admin/kunder?filter=over" });
  const quotes = list.filter((x) => x.quote_requested_at && !(x.plan === "kommune" && x.billing_status === "active"));
  if (quotes.length) {
    items.push({
      tone: "warn",
      text: quotes.length === 1 ? `${quotes[0]!.name} vil ha tilbud på kommunepakken` : `${quotes.length} kunder vil ha tilbud på kommunepakken`,
      to: quotes.length === 1 ? `/admin/orgs/${quotes[0]!.id}` : "/admin/kunder?filter=quote",
    });
  }
  if (pending.length) items.push({ tone: "info", text: `${pending.length} tilgangsforespørsler venter`, to: "/admin/tilgang" });
  if (failedRequests.length) items.push({ tone: "warn", text: `${failedRequests.length} tilgangsforespørsler kom ikke fram til boligmappa-ms`, to: "/admin/tilgang" });
  if (s) {
    if (s.stats.impersonations) items.push({ tone: "warn", text: `${s.stats.impersonations} «logg inn som»-økter er aktive`, to: "/admin/sikkerhet" });
    const busyLinks = s.link_requests.filter((r) => r.n >= 5).length;
    if (busyLinks) items.push({ tone: "warn", text: `${busyLinks} e-postadresser har bedt om fem eller flere innloggingslenker siste døgn`, to: "/admin/sikkerhet" });
    const hot = s.throttles.filter((t) => t.n >= 20).length;
    if (hot) items.push({ tone: "warn", text: `${hot} avsendere har mange forsøk mot innlogging eller delte lenker`, to: "/admin/sikkerhet" });
  }
  const unclaimed = list.filter((x) => x.owners === 0).length;
  if (unclaimed) items.push({ tone: "info", text: `${unclaimed} kunder venter på første innlogging fra eier`, to: "/admin/kunder?filter=unclaimed" });

  const order = { bad: 0, warn: 1, info: 2 };
  items.sort((a, b) => order[a.tone] - order[b.tone]);
  const fresh = list
    .filter((x) => x.created_at > Date.now() - 14 * DAY)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 8);

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader icon={<Gauge className="size-5" />} title="Oversikt" subtitle="Det som trenger oppfølging nå, og de viktigste tallene." />
      <div className="mb-6 grid grid-cols-2 gap-3 @xl:grid-cols-3 @4xl:grid-cols-6">
        <Stat label="Kunder" value={formatNumber(totals?.orgs ?? 0)} hint={`${totals?.paying ?? 0} betaler`} to="/admin/kunder" />
        <Stat label="Brukere" value={formatNumber(totals?.users ?? 0)} to="/admin/brukere" />
        <Stat label="Aktive innlogginger" value={formatNumber(s?.stats.sessions ?? 0)} hint={`${s?.stats.logins_24h ?? 0} nye siste døgn`} to="/admin/sikkerhet" />
        <Stat label="Bygg" value={formatNumber(totals?.buildings ?? 0)} />
        <Stat label="API-kostnad" value={formatOre(totals?.cost_ore ?? 0)} hint="Denne måneden" to="/admin/bruk" />
        <Stat label="Å fakturere" value={formatOre(totals?.billed_ore ?? 0)} hint="Inkl. mva" />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card padded={false} className="overflow-hidden lg:col-span-2">
          <SectionTitle>Trenger oppfølging</SectionTitle>
          {items.length === 0 ? (
            <div className="flex items-center gap-2 px-4 py-5 text-[13.5px] text-ok">
              <CheckCircle2 className="size-4" />
              Alt ser normalt ut.
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((it, i) => {
                const Icon = ICON[it.tone];
                return (
                  <li key={i}>
                    <Link to={it.to} className="flex items-center gap-3 px-4 py-2.5 text-[13.5px] hover:bg-panel-2/50">
                      <Icon className={cn("size-4 shrink-0", TONE[it.tone])} />
                      <span className="min-w-0 flex-1">{it.text}</span>
                      <ChevronRight className="size-4 shrink-0 text-muted" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle
            action={
              <Link to="/admin/kunder" className="text-[13px] text-accent hover:underline">
                Alle kunder
              </Link>
            }
          >
            Nye kunder siste 14 dager
          </SectionTitle>
          {fresh.length === 0 ? (
            <Muted>Ingen nye kunder.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {fresh.map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <div className="min-w-0">
                    <Link to={`/admin/orgs/${x.id}`} className="font-medium hover:underline">
                      {x.name}
                    </Link>
                    <div className="truncate text-[12px] text-muted">{x.owner_email ?? "Venter på eier"}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge status={x.billing_status} />
                    <span className="text-[12px] text-muted">{formatDate(x.created_at)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle
            action={
              <Link to="/admin/logg" className="text-[13px] text-accent hover:underline">
                Hele loggen
              </Link>
            }
          >
            Siste handlinger i admin
          </SectionTitle>
          <LogList entries={(log.data?.entries ?? []).slice(0, 10)} />
        </Card>
      </div>
    </div>
  );
}
