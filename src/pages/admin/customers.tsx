import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Landmark, Shield } from "lucide-react";
import { PLANS, SELF_SERVE_PLAN_IDS, type AdminOrg, type AdminTotals } from "@shared/types";
import { BRANDS, type BrandId } from "@shared/brand";
import { Badge, Card, EmptyState, ErrorState, Input, Loading, PageHeader, Select, Stat } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatNumber, formatOre, formatOrgNr } from "@/lib/format";
import { Ago, compare, StatusBadge, Table, Td, Th, useSort } from "./shared";

type Filter =
  | "all"
  | "paying"
  | "trial"
  | "past_due"
  | "canceled"
  | "unclaimed"
  | "over"
  | "suspended"
  | "legacy"
  | "public"
  | "kommune"
  | "quote"
  | `brand:${BrandId}`;

const kommuneActive = (o: AdminOrg) => o.plan === "kommune" && o.billing_status === "active";
/** Ba om tilbud og har ikke fått pakken ennå */
const wantsQuote = (o: AdminOrg) => Boolean(o.quote_requested_at) && !kommuneActive(o);

const FILTERS: { value: Filter; label: string; test: (o: AdminOrg) => boolean }[] = [
  { value: "all", label: "Alle", test: () => true },
  { value: "paying", label: "Betaler", test: (o) => o.billing_status === "active" },
  { value: "quote", label: "Vil ha tilbud på kommunepakken", test: wantsQuote },
  { value: "kommune", label: "Kommunepakke", test: kommuneActive },
  { value: "public", label: "Offentlig sektor", test: (o) => o.public_sector === 1 },
  { value: "trial", label: "Prøver (ikke startet/demo)", test: (o) => o.billing_status === "none" || o.billing_status === "demo" },
  { value: "past_due", label: "Forfalt betaling", test: (o) => o.billing_status === "past_due" },
  { value: "canceled", label: "Avsluttet abonnement", test: (o) => o.billing_status === "canceled" },
  { value: "unclaimed", label: "Uten eier", test: (o) => o.owners === 0 },
  { value: "over", label: "Over byggkvoten", test: (o) => o.buildings > o.effective_limit },
  { value: "suspended", label: "Stengt", test: (o) => Boolean(o.suspended_at) },
  { value: "legacy", label: "Flyttet fra Næringsmappa", test: (o) => Boolean(o.legacy_source) },
  ...(Object.keys(BRANDS) as BrandId[]).map((id) => ({
    value: `brand:${id}` as Filter,
    label: `Merke: ${BRANDS[id].name}`,
    test: (o: AdminOrg) => (o.brand ?? "plank") === id,
  })),
];

type SortKey = "name" | "owner" | "buildings" | "documents" | "ai" | "seen" | "created";

function aiValue(o: AdminOrg) {
  return o.billing_status === "active" ? o.month_billed_ore : o.month_trial_ore;
}

const SORT_VALUE: Record<SortKey, (o: AdminOrg) => string | number | null> = {
  name: (o) => o.name,
  owner: (o) => o.owner_email,
  buildings: (o) => o.buildings,
  documents: (o) => o.documents,
  ai: aiValue,
  seen: (o) => o.last_login_at ?? o.last_activity_at,
  created: (o) => o.created_at,
};

interface Signup {
  id: string;
  org_nr: string;
  org_name: string | null;
  org_form: string | null;
  brand: string;
  status: string;
  email: string;
  name: string | null;
  created_at: number;
}

export function AdminHome() {
  const data = useQuery({ queryKey: ["admin", "orgs"], queryFn: () => api<{ orgs: AdminOrg[]; totals: AdminTotals | null }>("/admin") });
  const signups = useQuery({ queryKey: ["admin", "signups"], queryFn: () => api<{ signups: Signup[] }>("/admin/signups") });
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const filter = (params.get("filter") as Filter | null) ?? "all";
  const { sort, toggle } = useSort<SortKey>("created");
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value && value !== "all") next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const orgs = useMemo(() => data.data?.orgs ?? [], [data.data]);
  const shown = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("nb");
    const digits = q.replace(/\s/g, "");
    const test = FILTERS.find((f) => f.value === filter)?.test ?? (() => true);
    return orgs
      .filter((o) => test(o))
      .filter((o) => !q || [o.name, o.owner_email, o.owner_name].some((v) => v?.toLocaleLowerCase("nb").includes(q)) || (digits.length >= 3 && o.org_nr?.includes(digits)))
      .sort((a, b) => compare(SORT_VALUE[sort.key](a), SORT_VALUE[sort.key](b), sort.dir));
  }, [orgs, search, filter, sort]);

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;
  const totals = data.data?.totals;
  const over = orgs.filter((o) => o.buildings > o.effective_limit).length;
  const unclaimed = orgs.filter((o) => o.owners === 0).length;
  const queued = (signups.data?.signups ?? []).filter((s) => s.status === "queued");
  const th = { sort, onSort: (k: string) => toggle(k as SortKey) };

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Shield className="size-5" />}
        title="Kunder"
        subtitle={`Organisasjoner, bygg og abonnement. ${SELF_SERVE_PLAN_IDS.map((id) => `${PLANS[id].name} ${PLANS[id].priceNok.toLocaleString("nb-NO")} kr/mnd dekker ${PLANS[id].buildings} bygg`).join(", ")}. Kommunepakken har pris etter avtale og slås på hos kunden.`}
      />
      {orgs.some(wantsQuote) && (
        <Card className="mb-6 p-5">
          <h2 className="flex items-center gap-2 text-[14px] font-semibold">
            <Landmark className="size-4 text-accent" />
            Vil ha tilbud på kommunepakken
          </h2>
          <p className="mt-1 mb-3 text-[13px] text-muted">Ta kontakt, avtal pris, og slå på pakken under Abonnement hos kunden.</p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {orgs.filter(wantsQuote).map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-[13.5px]">
                <div className="min-w-0">
                  <Link to={`/admin/orgs/${o.id}`} className="truncate font-medium hover:underline">
                    {o.name}
                  </Link>
                  <div className="truncate text-[12px] text-muted">
                    {o.org_nr ? `${formatOrgNr(o.org_nr)} · ` : ""}
                    {formatNumber(o.buildings)} bygg · {o.owner_email ?? "uten eier"}
                  </div>
                </div>
                <span className="shrink-0 text-[12px] text-muted">{o.quote_requested_at ? formatDate(o.quote_requested_at) : ""}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {queued.length > 0 && (
        <Card className="mb-6 p-5">
          <h2 className="text-[14px] font-semibold">Eldre kommuneforespørsler</h2>
          <p className="mt-1 mb-3 text-[13px] text-muted">
            Sendt til kommune.laft.io før kommuner kom inn i Plank. Nye kommuner kommer rett inn med e-post på eget domene, ellers via Tilgangsforespørsler.
          </p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {queued.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-[13.5px]">
                <div className="min-w-0">
                  <div className="truncate font-medium">{s.org_name || s.org_nr}</div>
                  <div className="truncate text-[12px] text-muted">
                    {s.org_nr}
                    {s.org_form ? ` · ${s.org_form}` : ""} · {s.email}
                  </div>
                </div>
                <span className="shrink-0 text-[12px] text-muted">{formatDate(s.created_at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 @xl:grid-cols-3 @4xl:grid-cols-6">
        <Stat label="Kunder" value={formatNumber(totals?.orgs ?? 0)} hint={`${totals?.paying ?? 0} betaler`} />
        <Stat label="Brukere" value={formatNumber(totals?.users ?? 0)} to="/admin/brukere" />
        <Stat label="Bygg" value={formatNumber(totals?.buildings ?? 0)} hint={over ? `${over} kunder over kvoten` : "Alle innenfor kvoten"} tone={over ? "warn" : undefined} />
        <Stat label="Uten eier" value={unclaimed} hint="Venter på første innlogging" />
        <Stat label="API-kostnad" value={formatOre(totals?.cost_ore ?? 0)} hint="Denne måneden" to="/admin/bruk" />
        <Stat label="Å fakturere" value={formatOre(totals?.billed_ore ?? 0)} hint="Inkl. mva, betalende kunder" />
      </div>
      {orgs.length === 0 ? (
        <EmptyState title="Ingen kunder ennå" description="Organisasjoner dukker opp her når noen oppretter en konto." />
      ) : (
        <>
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input placeholder="Søk på navn, org.nr eller eier" value={search} onChange={(e) => setParam("q", e.target.value)} className="sm:max-w-xs" autoFocus />
            <Select value={filter} onChange={(e) => setParam("filter", e.target.value)} className="sm:w-64">
              {FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label} ({orgs.filter(f.test).length})
                </option>
              ))}
            </Select>
            <span className="text-[12.5px] text-muted sm:ml-auto">
              Viser {shown.length} av {orgs.length}
            </span>
          </div>
          <Table minWidth={980}>
            <thead className="border-b border-line bg-panel-2/40">
              <tr>
                <Th sortKey="name" {...th}>
                  Kunde
                </Th>
                <Th sortKey="owner" {...th}>
                  Eier
                </Th>
                <Th sortKey="buildings" {...th}>
                  Bygg
                </Th>
                <Th sortKey="documents" {...th}>
                  Dokumenter
                </Th>
                <Th sortKey="ai" {...th}>
                  AI denne mnd
                </Th>
                <Th>Abonnement</Th>
                <Th sortKey="seen" {...th}>
                  Sist innlogget
                </Th>
                <Th sortKey="created" {...th}>
                  Opprettet
                </Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((o) => (
                <tr key={o.id} className="hover:bg-panel-2/50">
                  <Td>
                    <Link to={`/admin/orgs/${o.id}`} className="font-medium hover:underline">
                      {o.name}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                      {o.org_nr && <span>{formatOrgNr(o.org_nr)}</span>}
                      {o.brand && o.brand !== "plank" && <span>· {BRANDS[o.brand as BrandId]?.name ?? o.brand}</span>}
                      {o.legacy_source && <span>· fra Næringsmappa</span>}
                      {o.public_sector === 1 && <Badge tone="neutral">Offentlig</Badge>}
                      {wantsQuote(o) && <Badge tone="accent">Vil ha tilbud</Badge>}
                      {o.suspended_at && <Badge tone="bad">Stengt</Badge>}
                    </div>
                  </Td>
                  <Td className="text-ink-2">
                    {o.owners === 0 ? (
                      <span className="text-[12.5px] text-muted">Venter på eier</span>
                    ) : (
                      <>
                        <div>{o.owner_name ?? "–"}</div>
                        <div className="text-[12px] text-muted">{o.owner_email}</div>
                      </>
                    )}
                    <div className="text-[12px] text-muted">
                      {o.members} {o.members === 1 ? "medlem" : "medlemmer"}
                    </div>
                  </Td>
                  <Td className="tabular-nums">
                    <span className={o.buildings > o.effective_limit ? "text-bad" : o.buildings >= o.effective_limit ? "text-warn" : ""}>{o.buildings}</span>
                    {!kommuneActive(o) && <span className="text-muted"> / {o.effective_limit}</span>}
                  </Td>
                  <Td className="tabular-nums">{formatNumber(o.documents)}</Td>
                  <Td className="tabular-nums">
                    <div>{formatOre(aiValue(o))}</div>
                    <div className="text-[12px] text-muted">{o.billing_status === "active" ? `kost ${formatOre(o.month_cost_ore)}` : "ikke fakturert"}</div>
                  </Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={o.billing_status} />
                      {o.billing_status === "active" && <span className="text-[12.5px] text-ink-2">{PLANS[o.plan]?.name ?? o.plan}</span>}
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap">
                    <Ago at={o.last_login_at} empty="Aldri" />
                  </Td>
                  <Td className="whitespace-nowrap text-muted">{formatDate(o.created_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {shown.length === 0 && <p className="py-6 text-center text-[13px] text-muted">Ingen kunder passer søket.</p>}
        </>
      )}
    </div>
  );
}
