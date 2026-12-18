import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Ban, Building2, Eye, Landmark, Lock, LockOpen, LogIn, Trash2, UserPlus } from "lucide-react";
import { PLANS, SELF_SERVE_PLAN_IDS, type AdminOrg, type AdminOrgDetail, type OrgDomain, type PlanId, type Role } from "@shared/types";
import { BRANDS, type BrandId } from "@shared/brand";
import { Badge, Button, ButtonLink, Card, cn, ErrorState, Field, Input, KeyValues, Loading, Modal, PageHeader, Select, Stat, Tabs, useConfirm, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatDateTime, formatNumber, formatOre, formatOrgNr } from "@/lib/format";
import { Ago, errorText, Muted, ROLE_LABEL, SectionTitle, StatusBadge, toInvoice, useAdminAction, useImpersonate } from "./shared";
import { LogList } from "./log";

type Tab = "overview" | "members" | "portfolio" | "billing" | "log" | "settings";

const DOC_STATUS: Record<string, string> = { ready: "Klar", stored: "Lagret (uten tekstuttrekk)", processing: "Behandles", error: "Feil" };
const BM_STATUS: Record<string, string> = { idle: "Venter", syncing: "Henter", ready: "Ferdig", error: "Feil" };

export function AdminOrg() {
  const { orgId } = useParams();
  const data = useQuery({
    queryKey: ["admin", "org", orgId],
    queryFn: () => api<AdminOrgDetail>(`/admin/orgs/${orgId}`),
    enabled: Boolean(orgId),
  });
  const [tab, setTab] = useState<Tab>("overview");

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;
  if (!data.data) return null;
  const d = data.data;
  const org = d.org;
  const documents = d.documents.reduce((sum, s) => sum + s.n, 0);

  return (
    <div className="mx-auto max-w-6xl px-4 py-7 sm:px-6">
      <Link to="/admin/kunder" className="mb-4 flex w-fit items-center gap-1.5 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" />
        Alle kunder
      </Link>
      <PageHeader
        icon={<Building2 className="size-5" />}
        title={org.name}
        subtitle={[org.org_nr ? `Org.nr ${formatOrgNr(org.org_nr)}` : null, org.owner_email ?? "Ingen eier ennå", `Opprettet ${formatDate(org.created_at)}`].filter(Boolean).join(" · ")}
        actions={
          <>
            {org.suspended_at && <Badge tone="bad">Stengt</Badge>}
            <StatusBadge status={org.billing_status} />
            <ButtonLink to={`/o/${org.id}`} icon={<Eye className="size-3.5" />}>
              Se som kunde
            </ButtonLink>
          </>
        }
      />
      {org.suspended_at && (
        <div className="mb-5 flex items-start gap-2 rounded-xl border border-bad/30 bg-bad-soft px-4 py-3 text-[13.5px] text-bad">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <div>
            Kontoen ble stengt {formatDateTime(org.suspended_at)}. Medlemmene kommer ikke inn, og planlagte agenter kjører ikke.
            {org.suspended_reason && <div className="mt-0.5 text-ink-2">Grunn: {org.suspended_reason}</div>}
          </div>
        </div>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 @xl:grid-cols-3 @4xl:grid-cols-5">
        <Stat label="Eiendommer" value={formatNumber(org.properties)} />
        <Stat label="Bygg" value={formatNumber(org.buildings)} hint={`Kvote ${org.effective_limit}`} tone={org.buildings > org.effective_limit ? "bad" : org.buildings >= org.effective_limit ? "warn" : undefined} />
        <Stat label="Dokumenter" value={formatNumber(documents)} hint={d.documents.find((s) => s.status === "error")?.n ? `${d.documents.find((s) => s.status === "error")?.n} med feil` : undefined} />
        <Stat label="API-kostnad" value={formatOre(org.month_cost_ore)} hint="Denne måneden" />
        <Stat
          label="Å fakturere"
          value={formatOre(org.billing_status === "active" && org.stripe_subscription_id ? toInvoice(org) : 0)}
          hint={org.billing_status !== "active" ? `Prøvebruk ${formatOre(org.month_trial_ore)}` : !org.stripe_subscription_id ? "Inkludert konto" : `Utover ${formatOre(org.included_ore)} og kreditter`}
        />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "overview", label: "Oversikt" },
          { value: "members", label: "Medlemmer", count: d.members.length },
          { value: "portfolio", label: "Portefølje", count: org.properties },
          { value: "billing", label: "Abonnement og kreditter" },
          { value: "log", label: "Logg" },
          { value: "settings", label: "Innstillinger" },
        ]}
      />
      {tab === "overview" && <Overview d={d} />}
      {tab === "members" && (
        <>
          <Members d={d} />
          <OrgDomains orgId={org.id} />
        </>
      )}
      {tab === "portfolio" && <Portfolio d={d} />}
      {tab === "billing" && <Billing d={d} />}
      {tab === "log" && <OrgLog d={d} />}
      {tab === "settings" && <Settings org={org} />}
    </div>
  );
}

const JOIN_MODE: Record<OrgDomain["join_mode"], string> = { off: "Av", request: "Etter godkjenning", auto: "Rett inn" };

/** E-postdomenene organisasjonen gir tilgang til. Manuell bekreftelse bare når eierskapet er sjekket på annen måte. */
function OrgDomains({ orgId }: { orgId: string }) {
  const domains = useQuery({ queryKey: ["admin", "org", orgId, "domains"], queryFn: () => api<OrgDomain[]>(`/admin/orgs/${orgId}/domains`) });
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  if (!domains.data?.length) return null;
  return (
    <Card padded={false} className="mt-4 overflow-hidden">
      <SectionTitle>E-postdomener</SectionTitle>
      <ul className="divide-y divide-line">
        {domains.data.map((dm) => (
          <li key={dm.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13.5px]">
            <span className="font-medium">@{dm.domain}</span>
            {dm.verified ? (
              <Badge tone="ok">Bekreftet{dm.verified_via === "plattform" ? " manuelt" : " i DNS"}</Badge>
            ) : (
              <Badge tone="warn">Venter på DNS</Badge>
            )}
            {dm.verified && <Badge>{JOIN_MODE[dm.join_mode]}</Badge>}
            <span className="text-muted">
              {dm.can_edit ? "redigere" : "lese"} · {dm.scope === "all" ? "hele porteføljen" : "utvalgte"} · {dm.members} via domenet
              {dm.pending ? ` · ${dm.pending} venter` : ""}
            </span>
            {!dm.verified && (
              <Button
                size="sm"
                className="ml-auto"
                loading={busy === dm.id}
                onClick={async () => {
                  const ok = await confirm({
                    title: `Bekrefte @${dm.domain} manuelt?`,
                    message: "Gjør dette bare når du vet at kunden eier domenet, f.eks. fordi du har snakket med IT-avdelingen deres. Alle med bekreftet e-post på domenet kan da be om eller få tilgang.",
                    confirm: "Bekreft domenet",
                    danger: true,
                  });
                  if (ok) void run(dm.id, () => api(`/admin/orgs/${orgId}/domains/${dm.id}/verify`, { method: "POST" }), `@${dm.domain} er bekreftet`);
                }}
              >
                Bekreft manuelt
              </Button>
            )}
          </li>
        ))}
      </ul>
      {dialog}
    </Card>
  );
}

function Overview({ d }: { d: AdminOrgDetail }) {
  const org = d.org;
  const bm = d.boligmappa;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card className="p-5">
        <KeyValues
          items={[
            ["Merke", BRANDS[(org.brand ?? "plank") as BrandId]?.name ?? org.brand],
            ["Org.nr", org.org_nr ? formatOrgNr(org.org_nr) : "–"],
            ["Eier", org.owners === 0 ? "Venter på første innlogging" : `${org.owner_name ?? ""} ${org.owner_email ?? ""}`.trim()],
            ["Medlemmer", org.members],
            ["Sist innlogget", <Ago key="l" at={org.last_login_at} empty="Aldri" />],
            ["Sist aktivitet", <Ago key="a" at={org.last_activity_at} empty="Ingen" />],
            ["Kilde", org.legacy_source ? "Flyttet fra Næringsmappa (lite.laft.io)" : "Opprettet i Plank"],
            ["Eier tok over", org.claimed_at ? formatDateTime(org.claimed_at) : "–"],
          ]}
        />
      </Card>
      <Card className="p-5">
        <h3 className="mb-3 text-[13.5px] font-semibold">Dokumenter og Boligmappa</h3>
        <KeyValues
          items={[
            ...d.documents.map((s): [string, React.ReactNode] => [DOC_STATUS[s.status] ?? s.status, <span key={s.status} className={s.status === "error" ? "text-bad" : undefined}>{formatNumber(s.n)}</span>]),
            ...(d.documents.length === 0 ? ([["Dokumenter", "Ingen"]] as [string, React.ReactNode][]) : []),
            ["Boligmappa", bm ? `${BM_STATUS[bm.status] ?? bm.status}${bm.phase ? ` (${bm.phase})` : ""}` : "Ikke koblet"],
            ...(bm ? ([["Automatisk henting", bm.auto_import ? "På" : "Av"], ["Sist oppdatert", <Ago key="u" at={bm.updated_at} />]] as [string, React.ReactNode][]) : []),
            ...(bm?.error ? ([["Feil", <span key="e" className="text-bad">{bm.error}</span>]] as [string, React.ReactNode][]) : []),
          ]}
        />
      </Card>
      <Card padded={false} className="overflow-hidden lg:col-span-2">
        <SectionTitle>Siste aktivitet i arbeidsflaten</SectionTitle>
        <ActivityList items={d.activity.slice(0, 10)} />
      </Card>
    </div>
  );
}

function ActivityList({ items }: { items: AdminOrgDetail["activity"] }) {
  if (items.length === 0) return <Muted>Ingen aktivitet ennå.</Muted>;
  return (
    <ul className="divide-y divide-line">
      {items.map((a) => (
        <li key={a.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13px]">
          <div className="min-w-0">
            <div className="text-ink">{a.summary ?? a.action}</div>
            <div className="text-[12px] text-muted">{a.actor_name ?? (a.actor_type === "agent" ? "Agent" : a.actor_type === "system" ? "System" : "Bruker")}</div>
          </div>
          <span className="shrink-0 text-[12px] whitespace-nowrap text-muted">{formatDateTime(a.created_at)}</span>
        </li>
      ))}
    </ul>
  );
}

function Members({ d }: { d: AdminOrgDetail }) {
  const orgId = d.org.id;
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const impersonate = useImpersonate();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const owners = d.members.filter((m) => m.role === "owner").length;

  const add = async () => {
    const ok = await run("add", () => api(`/admin/orgs/${orgId}/members`, { body: { email, role } }), `La til ${email.trim()}`);
    if (ok) setEmail("");
  };

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <h3 className="text-[13.5px] font-semibold">Legg til medlem</h3>
        <p className="mt-0.5 mb-3 text-[13px] text-muted">
          Personen får tilgang straks og logger inn med e-postadressen. Det sendes ingen e-post. Legg deg selv til hvis du må gjøre endringer hos kunden.
        </p>
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Input type="email" required placeholder="navn@firma.no" value={email} onChange={(e) => setEmail(e.target.value)} className="sm:max-w-xs" />
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)} className="sm:w-36">
            <option value="member">Medlem</option>
            <option value="admin">Admin</option>
            <option value="owner">Eier</option>
          </Select>
          <Button type="submit" icon={<UserPlus className="size-3.5" />} loading={busy === "add"} disabled={!email.trim()}>
            Legg til
          </Button>
        </form>
      </Card>
      <MembersFrom d={d} />
      <Card padded={false} className="overflow-hidden">
        <SectionTitle>Medlemmer</SectionTitle>
        {d.members.length === 0 ? (
          <Muted>Ingen medlemmer. Første person med rolle i Brønnøysund som logger inn, blir eier.</Muted>
        ) : (
          <ul className="divide-y divide-line">
            {d.members.map((m) => (
              <li key={m.user_id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <Link to={`/admin/brukere/${m.user_id}`} className="block truncate text-[13.5px] font-medium hover:underline">
                    {m.name ?? m.email}
                  </Link>
                  <div className="truncate text-[12px] text-muted">
                    {m.email} · sist innlogget <Ago at={m.last_login_at} empty="aldri" /> · medlem siden {formatDate(m.created_at)}
                  </div>
                </div>
                {m.blocked_at && <Badge tone="bad">Sperret</Badge>}
                {!m.blocked_at && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<LogIn className="size-3.5" />}
                    loading={impersonate.busy === m.user_id}
                    onClick={() => void impersonate.start({ id: m.user_id, email: m.email }, { id: orgId, name: d.org.name })}
                  >
                    Logg inn som
                  </Button>
                )}
                <Select
                  value={m.role}
                  disabled={busy === m.user_id}
                  onChange={(e) => {
                    const next = e.target.value as Role;
                    void run(m.user_id, () => api(`/admin/orgs/${orgId}/members/${m.user_id}`, { method: "PATCH", body: { role: next } }), `${m.email} er nå ${ROLE_LABEL[next].toLowerCase()}`);
                  }}
                  className="sm:w-32"
                >
                  {(["owner", "admin", "member"] as Role[]).map((r) => (
                    <option key={r} value={r} disabled={m.role === "owner" && r !== "owner" && owners <= 1}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </Select>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 className="size-3.5" />}
                  loading={busy === `rm:${m.user_id}`}
                  onClick={async () => {
                    const last = m.role === "owner" && owners <= 1;
                    const yes = await confirm({
                      title: "Fjerne tilgangen?",
                      message: last ? `${m.email} er eneste eier. Uten eier kan ingen administrere kontoen før du legger til en ny.` : `${m.email} mister tilgangen til ${d.org.name}.`,
                      confirm: "Fjern",
                      danger: true,
                    });
                    if (yes) void run(`rm:${m.user_id}`, () => api(`/admin/orgs/${orgId}/members/${m.user_id}`, { method: "DELETE" }), `Fjernet ${m.email}`);
                  }}
                >
                  Fjern
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {dialog}
      {impersonate.dialog}
    </div>
  );
}

/** To organisasjoner med de samme folkene, f.eks. en stiftelse og et kommunalt foretak */
function MembersFrom({ d }: { d: AdminOrgDetail }) {
  const orgId = d.org.id;
  const { run, busy } = useAdminAction();
  const [source, setSource] = useState("");
  const save = (next: string | null, done: string) => run("link", () => api(`/admin/orgs/${orgId}/members-from`, { method: "PUT", body: { source: next } }), done);

  return (
    <Card className="p-5">
      <h3 className="text-[13.5px] font-semibold">Medlemmer fra en annen organisasjon</h3>
      {d.link.from ? (
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
          <p className="flex-1 text-[13px] text-ink-2">
            Alle med tilgang til hele{" "}
            <Link to={`/admin/orgs/${d.link.from.id}`} className="font-medium hover:underline">
              {d.link.from.name}
            </Link>{" "}
            blir også medlemmer her, og kan bytte mellom organisasjonene i menyen. Eiere og administratorer der blir administratorer her.
          </p>
          <Button variant="ghost" size="sm" loading={busy === "link"} onClick={() => void save(null, "Koblingen er fjernet")}>
            Fjern koblingen
          </Button>
        </div>
      ) : (
        <>
          <p className="mt-0.5 mb-3 text-[13px] text-muted">
            Brukerne i en annen organisasjon får tilgang her også, nå og senere. Skriv organisasjonsnummeret eller ID-en til organisasjonen medlemmene skal hentes fra.
          </p>
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await save(source.trim(), "Medlemmene er koblet")) setSource("");
            }}
          >
            <Input placeholder="Org.nr eller org_…" value={source} onChange={(e) => setSource(e.target.value)} className="sm:max-w-xs" />
            <Button type="submit" loading={busy === "link"} disabled={!source.trim()}>
              Koble
            </Button>
          </form>
        </>
      )}
      {d.link.to.length > 0 && (
        <p className="mt-3 text-[13px] text-muted">
          Medlemmene herfra får også tilgang til{" "}
          {d.link.to.map((o, i) => (
            <span key={o.id}>
              {i > 0 && ", "}
              <Link to={`/admin/orgs/${o.id}`} className="text-ink hover:underline">
                {o.name}
              </Link>
            </span>
          ))}
          .
        </p>
      )}
    </Card>
  );
}

function Portfolio({ d }: { d: AdminOrgDetail }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card padded={false} className="overflow-hidden">
        <SectionTitle>Eiendommer ({d.properties.length})</SectionTitle>
        {d.properties.length === 0 ? (
          <Muted>Ingen eiendommer.</Muted>
        ) : (
          <ul className="max-h-[560px] divide-y divide-line overflow-y-auto">
            {d.properties.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-medium">{p.name}</div>
                  <div className="truncate text-[12px] text-muted">{[p.address, p.city].filter(Boolean).join(", ") || "–"}</div>
                </div>
                <span className="shrink-0 text-[12.5px] text-muted tabular-nums">{p.buildings} bygg</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card padded={false} className="overflow-hidden">
        <SectionTitle>Bygg ({d.org.buildings})</SectionTitle>
        {d.buildings.length === 0 ? (
          <Muted>Ingen bygg.</Muted>
        ) : (
          <ul className="max-h-[560px] divide-y divide-line overflow-y-auto">
            {d.buildings.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-medium">{b.name}</div>
                  <div className="truncate text-[12px] text-muted">
                    {b.property_name}
                    {b.city ? ` · ${b.city}` : ""}
                    {b.building_type ? ` · ${b.building_type}` : ""}
                  </div>
                </div>
                <span className="shrink-0 text-[12.5px] text-muted tabular-nums">{b.gross_area ? `${b.gross_area} m²` : (b.year_built ?? "")}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function Billing({ d }: { d: AdminOrgDetail }) {
  const org = d.org;
  const { run, busy } = useAdminAction();
  const [limit, setLimit] = useState(org.building_limit);
  const [note, setNote] = useState(org.billing_note ?? "");
  const [plan, setPlan] = useState<PlanId>(org.plan === "kommune" ? "standard" : org.plan);
  const [amount, setAmount] = useState(500);
  const [months, setMonths] = useState(12);
  const [creditNote, setCreditNote] = useState("");
  const activeCredit = d.credits.filter((c) => c.expires_at > Date.now()).reduce((sum, c) => sum + c.remaining_ore, 0);

  return (
    <div className="space-y-5">
      <KommunePanel key={`${org.plan}-${org.billing_status}`} org={org} />
      <Card className={cn("p-5", org.plan === "kommune" && org.billing_status === "active" && "hidden")}>
        <h3 className="mb-1 text-[13.5px] font-semibold">Plan, kvote og avtale</h3>
        <p className="mb-4 text-[13px] text-muted">
          {org.stripe_subscription_id
            ? `Planen styres av abonnementet i Stripe. ${PLANS[org.plan]?.name ?? org.plan} gir ${PLANS[org.plan]?.buildings ?? "–"} bygg. En høyere kvote her gjelder i tillegg.`
            : "Kontoen har ikke Stripe-abonnement, så planen settes her. Den bestemmer inkludert AI-bruk. En høyere kvote enn planen gir, gjelder i tillegg."}
        </p>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          {!org.stripe_subscription_id && (
            <Field label="Plan" className="sm:w-40">
              <Select value={plan} onChange={(e) => setPlan(e.target.value as PlanId)}>
                {SELF_SERVE_PLAN_IDS.map((id) => (
                  <option key={id} value={id}>
                    {PLANS[id].name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Maks bygg" className="sm:w-36">
            <Input type="number" min={0} value={limit} onChange={(e) => setLimit(Number(e.target.value))} />
          </Field>
          <Field label="Notat" className="flex-1">
            <Input value={note} placeholder="F.eks. 1 490 kr/mnd for 25 bygg" onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Button
            loading={busy === "plan"}
            onClick={() =>
              run(
                "plan",
                () =>
                  api(`/admin/orgs/${org.id}`, {
                    method: "PATCH",
                    body: { building_limit: limit, billing_note: note.trim() || null, ...(org.stripe_subscription_id ? {} : { plan }) },
                  }),
                "Lagret",
              )
            }
          >
            Lagre
          </Button>
        </div>
      </Card>

      <Card className="p-5">
        <h3 className="mb-1 text-[13.5px] font-semibold">Gi AI-kreditt</h3>
        <p className="mb-4 text-[13px] text-muted">
          Gratis kreditt som brukes før AI-bruk faktureres. Kunden har {formatOre(activeCredit)} igjen nå. Beløpet er i kroner inkl. mva, som kreditter kunden kjøper selv.
        </p>
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void run("credit", () => api(`/admin/orgs/${org.id}/credits`, { body: { amountNok: amount, months, note: creditNote.trim() || null } }), `Ga ${amount} kr i kreditt`).then(() => setCreditNote(""));
          }}
        >
          <Field label="Beløp (kr)" className="sm:w-32">
            <Input type="number" min={1} max={100000} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
          </Field>
          <Field label="Gyldig (mnd)" className="sm:w-32">
            <Input type="number" min={1} max={24} value={months} onChange={(e) => setMonths(Number(e.target.value))} />
          </Field>
          <Field label="Grunn" className="flex-1">
            <Input value={creditNote} placeholder="F.eks. kompensasjon for nedetid" onChange={(e) => setCreditNote(e.target.value)} />
          </Field>
          <Button type="submit" variant="secondary" loading={busy === "credit"} disabled={!(amount > 0)}>
            Gi kreditt
          </Button>
        </form>
      </Card>

      <Card padded={false} className="overflow-hidden">
        <SectionTitle>Kreditter</SectionTitle>
        {d.credits.length === 0 ? (
          <Muted>Ingen kreditter.</Muted>
        ) : (
          <ul className="divide-y divide-line">
            {d.credits.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                <div>
                  <div className="font-medium">
                    {formatOre(c.credit_ore)} {c.pack_id === "admin" ? <Badge tone="info">Gitt av Plank</Badge> : <span className="text-muted">kjøpt for {formatOre(c.price_ore)}</span>}
                  </div>
                  <div className="text-[12px] text-muted">
                    {formatDate(c.purchased_at)} · utløper {formatDate(c.expires_at)}
                  </div>
                </div>
                <span className={c.expires_at < Date.now() ? "text-muted line-through" : "tabular-nums"}>{formatOre(c.remaining_ore)} igjen</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** Kommunepakken slås på her etter at prisen er avtalt. Notatet er avtalen, og kunden ser det under Abonnement. */
function KommunePanel({ org }: { org: AdminOrg }) {
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const active = org.plan === "kommune" && org.billing_status === "active";
  const [note, setNote] = useState(active ? (org.billing_note ?? "") : "");
  const stripe = Boolean(org.stripe_subscription_id) && (org.billing_status === "active" || org.billing_status === "past_due");
  const save = (on: boolean) =>
    run(
      "kommune",
      () => api(`/admin/orgs/${org.id}/kommunepakke`, { method: "PUT", body: { on, note: note.trim() || null } }),
      on ? (active ? "Avtalen er lagret" : "Kommunepakken er slått på") : "Kommunepakken er avsluttet",
    );

  return (
    <Card className={cn("p-5", active && "border-ok/40")}>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <Landmark className="size-4 text-accent" />
        <h3 className="text-[13.5px] font-semibold">Kommunepakke</h3>
        {active ? (
          <Badge tone="ok" dot>
            På
          </Badge>
        ) : (
          <Badge tone="neutral">Av</Badge>
        )}
        {org.public_sector === 1 && <Badge tone="info">Offentlig i Brønnøysund</Badge>}
        {org.quote_requested_at && !active && <Badge tone="accent">Ba om tilbud {formatDate(org.quote_requested_at)}</Badge>}
      </div>
      <p className="mb-4 text-[13px] text-muted">
        {active
          ? "Avtalt abonnement uten Stripe. Alle bygg, AI-bruken faktureres ikke, og vi fakturerer etter avtalen. Slås det av, går kontoen tilbake til prøve uten at noe slettes."
          : "Slå på når prisen er avtalt. Kunden får alle bygg og fri AI-bruk med en gang, dokumentene som venter, leses, og eieren får e-post. Vi fakturerer selv etter avtalen."}
        {stripe && " Kunden har et aktivt Stripe-abonnement, som må avsluttes i Stripe først."}
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field label="Avtale" className="flex-1" hint="Pris, periode og kontaktperson. Kunden ser notatet under Abonnement.">
          <Input value={note} placeholder="F.eks. 120 000 kr/år ekskl. mva, 1.1.2027–31.12.2027, faktura til ressursnr. 4512" onChange={(e) => setNote(e.target.value)} />
        </Field>
        {active ? (
          <div className="flex gap-2">
            <Button loading={busy === "kommune"} onClick={() => void save(true)}>
              Lagre avtalen
            </Button>
            <Button
              variant="ghost"
              disabled={busy === "kommune"}
              onClick={() =>
                void confirm({
                  title: "Avslutte kommunepakken?",
                  confirm: "Avslutt",
                  message: `${org.name} går tilbake til prøve: AI-en leser ikke flere dokumenter, og agentene stopper når den gratis bruken er brukt opp. Ingenting slettes.`,
                }).then((ok) => ok && save(false))
              }
            >
              Avslutt
            </Button>
          </div>
        ) : (
          <Button variant="accent" loading={busy === "kommune"} disabled={stripe} onClick={() => void save(true)}>
            Slå på kommunepakken
          </Button>
        )}
      </div>
      {dialog}
    </Card>
  );
}

function OrgLog({ d }: { d: AdminOrgDetail }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card padded={false} className="overflow-hidden">
        <SectionTitle>Plattformadmin</SectionTitle>
        <LogList entries={d.log} compact />
      </Card>
      <Card padded={false} className="overflow-hidden">
        <SectionTitle>Aktivitet i arbeidsflaten</SectionTitle>
        <ActivityList items={d.activity} />
      </Card>
    </div>
  );
}

function Settings({ org }: { org: AdminOrg }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { run, busy } = useAdminAction();
  const [name, setName] = useState(org.name);
  const [orgNr, setOrgNr] = useState(org.org_nr ?? "");
  const [brand, setBrand] = useState<string>(org.brand ?? "plank");
  const [reason, setReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const digits = orgNr.replace(/\s/g, "");

  const remove = async () => {
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const r = await api<{ rows: number }>(`/admin/orgs/${org.id}`, { method: "DELETE", body: { confirm: confirmName } });
      toast(`${org.name} er slettet (${formatNumber(r.rows)} rader). Filene ryddes i bakgrunnen.`, "ok");
      navigate("/admin/kunder");
    } catch (err) {
      setDeleteError(errorText(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <h3 className="mb-4 text-[13.5px] font-semibold">Navn, organisasjonsnummer og merke</h3>
        <form
          className="grid gap-3 sm:grid-cols-[1fr_160px_180px_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              "identity",
              () => api(`/admin/orgs/${org.id}`, { method: "PATCH", body: { name: name.trim(), org_nr: digits || null, ...(brand !== (org.brand ?? "plank") ? { brand } : {}) } }),
              "Lagret",
            );
          }}
        >
          <Field label="Navn">
            <Input value={name} required onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Org.nr" error={digits && !/^\d{9}$/.test(digits) ? "9 siffer" : null}>
            <Input value={orgNr} inputMode="numeric" onChange={(e) => setOrgNr(e.target.value)} />
          </Field>
          <Field label="Merke">
            <Select value={brand} onChange={(e) => setBrand(e.target.value)}>
              {(Object.keys(BRANDS) as BrandId[]).map((id) => (
                <option key={id} value={id}>
                  {BRANDS[id].name}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" loading={busy === "identity"} disabled={!name.trim() || Boolean(digits && !/^\d{9}$/.test(digits))}>
            Lagre
          </Button>
        </form>
      </Card>

      <Card className="p-5">
        <h3 className="mb-1 text-[13.5px] font-semibold">{org.suspended_at ? "Åpne kontoen igjen" : "Steng kontoen"}</h3>
        <p className="mb-4 text-[13px] text-muted">
          {org.suspended_at
            ? "Medlemmene får tilgang igjen med en gang."
            : "Medlemmene kommer ikke inn før du åpner igjen. Ingenting slettes, og planlagte agenter står på pause. Stripe-abonnementet påvirkes ikke."}
        </p>
        {org.suspended_at ? (
          <Button variant="secondary" icon={<LockOpen className="size-3.5" />} loading={busy === "suspend"} onClick={() => run("suspend", () => api(`/admin/orgs/${org.id}/suspend`, { body: { suspended: false } }), "Kontoen er åpnet")}>
            Åpne kontoen
          </Button>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input placeholder="Grunn (vises bare for admin)" value={reason} onChange={(e) => setReason(e.target.value)} className="sm:max-w-md" />
            <Button
              variant="secondary"
              icon={<Ban className="size-3.5" />}
              loading={busy === "suspend"}
              onClick={() => run("suspend", () => api(`/admin/orgs/${org.id}/suspend`, { body: { suspended: true, reason: reason.trim() || null } }), "Kontoen er stengt")}
            >
              Steng kontoen
            </Button>
          </div>
        )}
      </Card>

      <Card className="border-bad/40 p-5">
        <h3 className="mb-1 text-[13.5px] font-semibold text-bad">Slett organisasjonen</h3>
        <p className="mb-4 text-[13px] text-muted">
          Sletter alt: eiendommer, bygg, dokumenter og filer, oppgaver, samtaler, agenter, sider, medlemskap og bruk. Brukerkontoene blir stående. Kan ikke angres.
          {org.legacy_source ? " Kunden kan flyttes fra Næringsmappa på nytt etterpå." : ""}
          {org.stripe_subscription_id && org.billing_status !== "canceled" ? " Kunden har et aktivt Stripe-abonnement, som må avsluttes i Stripe først." : ""}
        </p>
        <Button variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => setDeleting(true)}>
          Slett {org.name}
        </Button>
      </Card>

      <Modal
        open={deleting}
        size="sm"
        title="Slette organisasjonen?"
        onClose={() => setDeleting(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              Avbryt
            </Button>
            <Button variant="danger" loading={deleteBusy} disabled={confirmName.trim() !== org.name} onClick={remove}>
              Slett for godt
            </Button>
          </>
        }
      >
        <p className="mb-3 text-[13.5px]">
          Skriv <strong>{org.name}</strong> for å bekrefte. Alle data og filer slettes, og det kan ikke angres.
        </p>
        <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoFocus />
        {deleteError && <p className="mt-2 text-[13px] text-bad">{deleteError}</p>}
      </Modal>
    </div>
  );
}
