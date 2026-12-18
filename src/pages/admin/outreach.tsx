import { useDeferredValue, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Ban, Download, Mail, Plus, Search, Send } from "lucide-react";
import type { OutreachCampaign, OutreachCampaignInput, OutreachExcludedOrg, OutreachLead, OutreachOverview, OutreachStatus, OutreachSuppression } from "@shared/types";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Select, Stat, Tabs, Textarea, useConfirm, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import { formatNumber, formatOrgNr } from "@/lib/format";
import { Ago, Muted, SectionTitle, Table, Td, Th, useAdminAction } from "./shared";

export const CAMPAIGN_STATUS: Record<OutreachStatus, { label: string; tone: Tone }> = {
  draft: { label: "Utkast", tone: "neutral" },
  running: { label: "Sender", tone: "ok" },
  paused: { label: "Pauset", tone: "warn" },
  done: { label: "Ferdig", tone: "info" },
};

export function pct(n: number, of: number): string {
  if (!of) return "–";
  return `${Math.round((n / of) * 100)} %`;
}

type Tab = "kampanjer" | "leads" | "sperreliste";

export function AdminOutreach() {
  const [params, setParams] = useSearchParams();
  const tab = (["kampanjer", "leads", "sperreliste"].includes(params.get("fane") ?? "") ? params.get("fane") : "kampanjer") as Tab;
  const navigate = useNavigate();
  const { run, busy } = useAdminAction();
  const q = useQuery({ queryKey: ["admin", "outreach"], queryFn: () => api<OutreachOverview>("/admin/outreach") });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} />;
  const d = q.data;

  const create = () =>
    run("new", async () => {
      const input = await api<OutreachCampaignInput>("/admin/outreach/default");
      const r = await api<{ id: string }>("/admin/outreach/campaigns", { body: input });
      navigate(`/admin/utsendelser/${r.id}`);
    });

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Send className="size-5" />}
        title="Utsendelser"
        subtitle="E-post til virksomheter som har dokumenter i Boligmappa, men ikke har hentet dem i Næringsmappa ennå."
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} loading={busy === "new"} onClick={create} disabled={!d.leads.total}>
            Ny kampanje
          </Button>
        }
      />
      <SetupNotes d={d} onLeads={() => setParams({ fane: "leads" })} />
      <div className="mb-6 grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        <Stat label="Leads" value={formatNumber(d.leads.total)} hint={d.leads.last_sync ? <>Hentet <Ago at={d.leads.last_sync} /></> : "Ikke hentet ennå"} />
        <Stat label="Med e-post" value={formatNumber(d.leads.with_email)} hint={d.leads.brreg_pending ? `${formatNumber(d.leads.brreg_pending)} ikke sjekket i Brønnøysund` : "Alle sjekket i Brønnøysund"} />
        <Stat label="Kan kontaktes nå" value={formatNumber(d.leads.eligible)} hint="Ikke kunde, ikke sperret, ikke kontaktet siste 30 dager" />
        <Stat label="Sendt siste døgn" value={formatNumber(d.sent_24h)} hint={`Tak nå: ${formatNumber(d.daily_limit)} per døgn`} />
      </div>
      <Tabs<Tab>
        value={tab}
        onChange={(v) => setParams(v === "kampanjer" ? {} : { fane: v })}
        tabs={[
          { value: "kampanjer", label: "Kampanjer", count: d.campaigns.length },
          { value: "leads", label: "Leads", count: d.leads.total },
          { value: "sperreliste", label: "Sperreliste", count: d.suppressions + d.excluded_orgs },
        ]}
      />
      {tab === "kampanjer" && <Campaigns campaigns={d.campaigns} onCreate={create} creating={busy === "new"} hasLeads={d.leads.total > 0} />}
      {tab === "leads" && <Leads d={d} />}
      {tab === "sperreliste" && (
        <>
          <ExcludedOrgs />
          <Suppressions />
        </>
      )}
    </div>
  );
}

function SetupNotes({ d, onLeads }: { d: OutreachOverview; onLeads: () => void }) {
  const notes: { tone: "bad" | "warn"; text: React.ReactNode }[] = [];
  if (!d.sender.email) notes.push({ tone: "bad", text: "E-post er ikke satt opp (RESEND_API_KEY mangler). Kampanjer kan lages, men ingenting blir sendt." });
  if (d.sender.shared_with_login)
    notes.push({
      tone: "warn",
      text: (
        <>
          Avsenderen <b>{d.sender.from_email}</b> bruker samme domene som innloggingslenkene. Blir salgs-e-postene merket som spam, kan innloggingen også havne i søppelpost. Sett <code>OUTREACH_FROM</code> til et eget underdomene.
        </>
      ),
    });
  if (!d.sender.webhook) notes.push({ tone: "warn", text: "Resend-webhooken er ikke satt opp (RESEND_WEBHOOK_SECRET). Bounce og spamklager blir ikke sperret automatisk, og «Levert» vises ikke." });
  if (!d.leads.total)
    notes.push({
      tone: "warn",
      text: (
        <>
          Ingen leads ennå.{" "}
          <button className="font-medium underline" onClick={onLeads}>
            Hent dem fra Boligmappa
          </button>{" "}
          før du lager en kampanje.
        </>
      ),
    });
  if (!notes.length) return null;
  return (
    <div className="mb-5 space-y-2">
      {notes.map((n, i) => (
        <div key={i} className={`flex items-start gap-2.5 rounded-xl border p-3 text-[13px] ${n.tone === "bad" ? "border-bad/30 bg-bad-soft text-bad" : "border-warn/30 bg-warn-soft text-ink-2"}`}>
          <AlertTriangle className={`mt-0.5 size-4 shrink-0 ${n.tone === "bad" ? "" : "text-warn"}`} />
          <div>{n.text}</div>
        </div>
      ))}
    </div>
  );
}

function Campaigns({ campaigns, onCreate, creating, hasLeads }: { campaigns: OutreachCampaign[]; onCreate: () => void; creating: boolean; hasLeads: boolean }) {
  if (!campaigns.length)
    return (
      <EmptyState
        icon={<Send className="size-5" />}
        title="Ingen kampanjer ennå"
        description="En kampanje sender én eller flere e-poster til et utvalg leads. Du kan teste to varianter mot hverandre, og den beste sendes automatisk til resten."
        action={
          hasLeads && (
            <Button variant="primary" icon={<Plus className="size-4" />} loading={creating} onClick={onCreate}>
              Lag første kampanje
            </Button>
          )
        }
      />
    );
  return (
    <Table minWidth={900}>
      <thead className="border-b border-line">
        <tr>
          <Th>Kampanje</Th>
          <Th className="text-right">Mottakere</Th>
          <Th className="text-right">Sendt</Th>
          <Th className="text-right">Åpnet</Th>
          <Th className="text-right">Klikket</Th>
          <Th className="text-right">Ba om tilgang</Th>
          <Th className="text-right">Kontoer</Th>
          <Th className="text-right">Avmeldt</Th>
          <Th>Startet</Th>
        </tr>
      </thead>
      <tbody>
        {campaigns.map((c) => {
          const f = c.funnel;
          const s = CAMPAIGN_STATUS[c.status];
          return (
            <tr key={c.id} className="border-b border-line last:border-0 hover:bg-panel-2/50">
              <Td>
                <Link to={`/admin/utsendelser/${c.id}`} className="font-medium hover:underline">
                  {c.name || "Uten navn"}
                </Link>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Badge tone={s.tone} dot={c.status === "running"}>
                    {s.label}
                  </Badge>
                  {c.waiting > 0 && <Badge tone="info">{formatNumber(c.waiting)} venter på testen</Badge>}
                  {c.winner && <Badge tone="accent">Vinner: {c.winner}</Badge>}
                </div>
              </Td>
              <Td className="text-right tabular-nums">{c.status === "draft" ? "–" : formatNumber(f.recipients)}</Td>
              <Td className="text-right tabular-nums">{formatNumber(f.sent)}</Td>
              <Td className="text-right tabular-nums">{pct(f.opened, f.sent)}</Td>
              <Td className="text-right tabular-nums">{pct(f.clicked, f.sent)}</Td>
              <Td className="text-right tabular-nums">{formatNumber(f.requested)}</Td>
              <Td className="text-right tabular-nums">{formatNumber(f.org)}</Td>
              <Td className="text-right tabular-nums">{formatNumber(f.unsubscribed)}</Td>
              <Td>
                <Ago at={c.started_at} empty="Ikke startet" />
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

// ─── Leads ───────────────────────────────────────────────────────────────────

const FILTERS = [
  { value: "all", label: "Alle" },
  { value: "email", label: "Med e-post" },
  { value: "contacted", label: "Kontaktet" },
  { value: "clicked", label: "Har klikket" },
  { value: "customers", label: "Er kunde" },
];

function Leads({ d }: { d: OutreachOverview }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("email");
  const deferred = useDeferredValue(search.trim());
  const { run, busy } = useAdminAction();
  const [progress, setProgress] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["admin", "outreach", "leads", deferred, filter],
    queryFn: () => api<OutreachLead[]>(`/admin/outreach/leads?q=${encodeURIComponent(deferred)}&filter=${filter}`),
    placeholderData: (prev) => prev,
  });

  const sync = () =>
    run(
      "sync",
      async () => {
        let after: string | null = null;
        let synced = 0;
        do {
          const r: { synced: number; next: string | null } = await api("/admin/outreach/sync", { body: { after } });
          synced += r.synced;
          after = r.next;
          setProgress(`Henter fra Boligmappa … ${formatNumber(synced)}`);
        } while (after);
        let found = 0;
        for (let i = 0; i < 60; i++) {
          const r = await api<{ checked: number; found: number; left: number }>("/admin/outreach/brreg", { body: {} });
          found += r.found;
          setProgress(`Sjekker Brønnøysund … ${formatNumber(r.left)} igjen`);
          if (!r.left || !r.checked) break;
        }
        setProgress(null);
        return { synced, found };
      },
      (r) => `Hentet ${formatNumber(r.synced)} leads. Fant ${formatNumber(r.found)} e-postadresser i Brønnøysund.`,
    ).finally(() => setProgress(null));

  return (
    <>
      <div className="mb-4 grid gap-3 @4xl:grid-cols-[1fr_320px]">
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="max-w-xl text-[13px] text-muted">
              Leads kommer fra boligmappa-ms: virksomheter med dokumenter i Boligmappa. Kontaktene er fra CRM, kommersielle kilder og Brønnøysundregistrene. Enkeltpersonforetak, slettede foretak og eksisterende kunder blir
              aldri kontaktet.
            </div>
            <Button icon={<Download className="size-4" />} loading={busy === "sync"} onClick={sync}>
              {d.leads.total ? "Oppdater leads" : "Hent leads"}
            </Button>
          </div>
          {progress && <div className="mt-3 text-[13px] text-ink-2">{progress}</div>}
          {d.leads.history > 0 && <div className="mt-3 text-[12.5px] text-muted">{formatNumber(d.leads.history)} tidligere utsendelser fra Boligmappa er tatt med, så ingen får e-post to ganger på 30 dager.</div>}
        </Card>
        {d.leads.segments.length > 0 && (
          <Card padded={false} className="overflow-hidden">
            <SectionTitle>Segmenter</SectionTitle>
            <div className="max-h-44 overflow-y-auto px-4 py-2 text-[13px]">
              {d.leads.segments.map((s) => (
                <div key={s.segment} className="flex justify-between gap-3 py-1">
                  <span className="truncate">{s.segment}</span>
                  <span className="text-muted tabular-nums">
                    {formatNumber(s.with_email)} / {formatNumber(s.leads)}
                  </span>
                </div>
              ))}
            </div>
          </Card>
        )}
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-60 flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted" />
          <Input className="pl-9" placeholder="Søk på navn, org.nr. eller e-post" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select className="w-44" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>
      </div>
      {q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data ? (
        <Loading />
      ) : !q.data.length ? (
        <Card>
          <Muted>Ingen treff.</Muted>
        </Card>
      ) : (
        <Table minWidth={900}>
          <thead className="border-b border-line">
            <tr>
              <Th>Virksomhet</Th>
              <Th className="text-right">Dokumenter</Th>
              <Th>Leverandører</Th>
              <Th>E-post</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((l) => (
              <tr key={l.org_nr} className="border-b border-line last:border-0">
                <Td>
                  <div className="font-medium">{l.name ?? "Ukjent navn"}</div>
                  <div className="text-[12.5px] text-muted">
                    {formatOrgNr(l.org_nr)}
                    {l.org_form && ` · ${l.org_form}`}
                    {l.segment && ` · ${l.segment}`}
                  </div>
                </Td>
                <Td className="text-right tabular-nums">
                  {formatNumber(l.documents)}
                  <div className="text-[12px] text-muted">{l.buildings} bygg</div>
                </Td>
                <Td className="max-w-56 text-[12.5px] text-ink-2">{l.suppliers.join(", ") || <span className="text-muted">–</span>}</Td>
                <Td>
                  {l.emails.length ? (
                    <div className="space-y-0.5">
                      {l.emails.slice(0, 3).map((e) => (
                        <div key={e.email} className="flex items-center gap-1.5 text-[12.5px]">
                          <span className="truncate">{e.email}</span>
                          <span className="shrink-0 text-[11px] text-muted">{e.source}</span>
                        </div>
                      ))}
                      {l.emails.length > 3 && <div className="text-[12px] text-muted">+{l.emails.length - 3} til</div>}
                    </div>
                  ) : (
                    <span className="text-muted">Ingen</span>
                  )}
                </Td>
                <Td>
                  <LeadStatus l={l} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {q.data && q.data.length >= 300 && <div className="mt-2 text-[12.5px] text-muted">Viser de 300 med flest dokumenter. Søk for å finne flere.</div>}
    </>
  );
}

function LeadStatus({ l }: { l: OutreachLead }) {
  if (l.customer_org_id)
    return (
      <Link to={`/admin/orgs/${l.customer_org_id}`}>
        <Badge tone="ok">Kunde</Badge>
      </Link>
    );
  if (l.excluded) return <Badge tone="ok">Kunde fra før: {l.excluded}</Badge>;
  if (l.registered) return <Badge tone="ok">Registrert i Boligmappa</Badge>;
  if (l.org_form === "ENK") return <Badge>Enkeltperson</Badge>;
  if (l.clicked) return <Badge tone="accent">Klikket</Badge>;
  if (l.opened) return <Badge tone="info">Åpnet</Badge>;
  if (l.last_contacted_at)
    return (
      <span className="text-[12.5px] text-muted">
        Kontaktet <Ago at={l.last_contacted_at} />
      </span>
    );
  return <span className="text-muted">–</span>;
}

// ─── Sperreliste ─────────────────────────────────────────────────────────────

/** Kunder fra før, f.eks. hos LAFT. Sperres på org.nr, så alle adressene deres er med. */
function ExcludedOrgs() {
  const q = useQuery({ queryKey: ["admin", "outreach", "excluded-orgs"], queryFn: () => api<OutreachExcludedOrg[]>("/admin/outreach/excluded-orgs") });
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const [nrs, setNrs] = useState("");
  const [reason, setReason] = useState("LAFT-kunde");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(
      "add-orgs",
      () => api<{ added: number; stopped: number; locked: number }>("/admin/outreach/excluded-orgs", { body: { orgNrs: nrs, reason: reason.trim() } }),
      (r) => `La til ${r.added}${r.stopped ? `, stoppet ${r.stopped} i kø` : ""}${r.locked ? `, stengte ${r.locked} ${r.locked === 1 ? "konto" : "kontoer"}` : ""}`,
    );
    if (r) setNrs("");
  };

  const term = search.trim().toLocaleLowerCase("nb");
  const rows = (q.data ?? []).filter((o) => !term || o.org_nr.includes(term.replace(/\s/g, "")) || o.name?.toLocaleLowerCase("nb").includes(term) || o.reason.toLocaleLowerCase("nb").includes(term));

  return (
    <Card padded={false} className="mb-6 overflow-hidden">
      {dialog}
      <SectionTitle
        action={
          q.data?.length ? (
            <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
              {open ? "Skjul listen" : `Vis alle ${q.data.length}`}
            </Button>
          ) : undefined
        }
      >
        Kunder fra før
      </SectionTitle>
      <div className="px-4 pb-4">
        <p className="mb-3 text-[13px] text-muted">
          Virksomheter som allerede er kunder, f.eks. hos LAFT. De får aldri salgs-e-post, uansett adresse, og det som står i kø til dem stoppes med en gang.
          De kommer heller ikke inn i Plank: innloggingen viser dem til LAFT Kommune, godkjente forespørsler avslås, og kontoer som finnes fra før stenges
          (dataene beholdes). Fjerner du en virksomhet fra lista, åpnes kontoen igjen.
        </p>
        <form onSubmit={add} className="grid gap-3 @3xl:grid-cols-[1fr_12rem_auto] @3xl:items-end">
          <Field label="Organisasjonsnumre" hint="Lim inn ett eller mange, f.eks. en kolonne fra et regneark">
            <Textarea value={nrs} onChange={(e) => setNrs(e.target.value)} rows={2} placeholder="944117784, 964949859 …" />
          </Field>
          <Field label="Årsak">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} required />
          </Field>
          <Button type="submit" icon={<Ban className="size-4" />} loading={busy === "add-orgs"} disabled={!nrs.trim() || !reason.trim()}>
            Legg til
          </Button>
        </form>
      </div>
      {q.error ? (
        <ErrorState error={q.error} />
      ) : open && q.data ? (
        <>
          <div className="border-t border-line px-4 py-3">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Søk på navn, org.nr eller årsak" className="max-w-xs" />
          </div>
          <Table minWidth={640}>
            <thead className="border-b border-line">
              <tr>
                <Th>Virksomhet</Th>
                <Th>Årsak</Th>
                <Th>Lagt til</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.org_nr} className="border-b border-line last:border-0">
                  <Td>
                    <div className="font-medium">{o.name ?? <span className="text-muted">Ukjent navn</span>}</div>
                    <div className="text-[12px] text-muted">{formatOrgNr(o.org_nr)}</div>
                  </Td>
                  <Td>
                    <Badge tone="ok">{o.reason}</Badge>
                  </Td>
                  <Td className="text-[12.5px] text-ink-2">
                    <Ago at={o.created_at} />
                    {o.created_by && <div className="text-[12px] text-muted">{o.created_by}</div>}
                  </Td>
                  <Td className="text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busy === o.org_nr}
                      onClick={async () => {
                        const yes = await confirm({ title: `Fjerne ${o.name ?? o.org_nr}?`, message: "Virksomheten kan da få salgs-e-post igjen og logge inn i Plank. En konto som ble stengt fordi den sto på lista, åpnes igjen.", confirm: "Fjern" });
                        if (yes) await run(o.org_nr, () => api(`/admin/outreach/excluded-orgs/${o.org_nr}`, { method: "DELETE" }), "Fjernet");
                      }}
                    >
                      Fjern
                    </Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      ) : null}
    </Card>
  );
}

const REASON: Record<OutreachSuppression["reason"], { label: string; tone: Tone }> = {
  unsubscribed: { label: "Meldt av", tone: "neutral" },
  bounced: { label: "Bounce", tone: "warn" },
  complained: { label: "Spamklage", tone: "bad" },
  manual: { label: "Lagt til", tone: "info" },
};

function Suppressions() {
  const q = useQuery({ queryKey: ["admin", "outreach", "suppressions"], queryFn: () => api<OutreachSuppression[]>("/admin/outreach/suppressions") });
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const [email, setEmail] = useState("");
  const [detail, setDetail] = useState("");

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run("add", () => api("/admin/outreach/suppressions", { body: { email: email.trim(), detail: detail.trim() || null } }), "Lagt til i sperrelisten");
    if (r) {
      setEmail("");
      setDetail("");
    }
  };

  return (
    <>
      {dialog}
      <Card className="mb-4">
        <form onSubmit={add} className="grid gap-3 @3xl:grid-cols-[1fr_1fr_auto] @3xl:items-end">
          <Field label="E-post eller domene" hint="Skriv @firma.no for å sperre hele domenet">
            <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="navn@firma.no" required />
          </Field>
          <Field label="Notat">
            <Input value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="F.eks. ba om å slippe på telefon" />
          </Field>
          <Button type="submit" icon={<Ban className="size-4" />} loading={busy === "add"} disabled={!email.trim()}>
            Sperr
          </Button>
        </form>
      </Card>
      {q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data ? (
        <Loading />
      ) : !q.data.length ? (
        <EmptyState icon={<Mail className="size-5" />} title="Ingen er sperret" description="Avmeldinger, bounce og spamklager havner her automatisk. Disse får aldri flere salgs-e-poster." />
      ) : (
        <Table minWidth={640}>
          <thead className="border-b border-line">
            <tr>
              <Th>E-post</Th>
              <Th>Årsak</Th>
              <Th>Notat</Th>
              <Th>Når</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {q.data.map((s) => (
              <tr key={s.email} className="border-b border-line last:border-0">
                <Td className="font-medium">{s.email}</Td>
                <Td>
                  <Badge tone={REASON[s.reason].tone}>{REASON[s.reason].label}</Badge>
                </Td>
                <Td className="text-[12.5px] text-ink-2">{s.detail ?? <span className="text-muted">–</span>}</Td>
                <Td>
                  <Ago at={s.created_at} />
                </Td>
                <Td className="text-right">
                  {(s.reason === "manual" || s.reason === "bounced") && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busy === s.email}
                      onClick={async () => {
                        const yes = await confirm({
                          title: `Fjerne ${s.email} fra sperrelisten?`,
                          message: s.reason === "bounced" ? "Adressen feilet tidligere. Gjør dette bare hvis du vet at den virker nå – gjentatte bounce skader avsenderens rykte." : "Adressen kan da få salgs-e-post igjen.",
                          confirm: "Fjern",
                        });
                        if (yes) await run(s.email, () => api(`/admin/outreach/suppressions/${encodeURIComponent(s.email)}`, { method: "DELETE" }), "Fjernet fra sperrelisten");
                      }}
                    >
                      Fjern
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
