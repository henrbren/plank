import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox, Mail, Megaphone } from "lucide-react";
import type { AdminAccessRequest } from "@shared/types";
import { BRANDS, type BrandId } from "@shared/brand";
import { Badge, Button, EmptyState, ErrorState, Input, Loading, PageHeader, Select, useConfirm, useToast, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatOrgNr } from "@/lib/format";
import { Table, Td, Th } from "./shared";

const EMAIL_KIND: Record<AdminAccessRequest["email_kind"], { label: string; tone: Tone; title: string }> = {
  privat: { label: "Privat e-post", tone: "warn", title: "Gmail, Hotmail, Online o.l. Hvem som helst kan lage en slik adresse." },
  virksomhet: { label: "Eget domene", tone: "ok", title: "E-posten er på domenet til kommunen eller virksomheten" },
  annet: { label: "Annet domene", tone: "neutral", title: "Firmadomene som ikke er kommunens, f.eks. et kommunalt foretak eller en konsulent" },
};

/** Kan be om e-post fra kommunen: kommuneforespørsel som venter, uten adresse på kommunens domene. LAFT-kunder avslås uansett. */
const canAsk = (r: AdminAccessRequest) => r.kind === "kommune" && r.status === "pending" && r.email_kind !== "virksomhet" && !r.laft_customer;

const STATUS: Record<AdminAccessRequest["status"], { label: string; tone: Tone }> = {
  pending: { label: "Venter", tone: "info" },
  approving: { label: "Godkjennes", tone: "info" },
  approved: { label: "Godkjent", tone: "ok" },
  rejected: { label: "Avslått", tone: "bad" },
};

export function AdminAccessRequests() {
  const data = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => api<{ requests: AdminAccessRequest[] }>("/admin/access-requests") });
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | AdminAccessRequest["status"]>("all");
  const [emailKind, setEmailKind] = useState<"all" | AdminAccessRequest["email_kind"]>("all");
  const all = useMemo(() => data.data?.requests ?? [], [data.data]);
  const shown = useMemo(() => {
    const term = q.trim().toLocaleLowerCase("nb");
    const digits = term.replace(/\s/g, "");
    return all.filter(
      (r) =>
        (status === "all" || r.status === status) &&
        (emailKind === "all" || r.email_kind === emailKind) &&
        (!term || [r.org_name, r.email, r.name].some((v) => v?.toLocaleLowerCase("nb").includes(term)) || (digits.length >= 3 && r.org_nr.includes(digits))),
    );
  }, [all, q, status, emailKind]);
  const unasked = all.filter((r) => canAsk(r) && r.email_kind === "privat" && !r.work_email_asked_at);

  const ask = async (key: string, ids: string[]) => {
    setBusy(key);
    try {
      const res = await api<{ sent: number; failed: number }>("/admin/access-requests/ask-work-email", { body: { ids } });
      toast(
        res.failed
          ? `Sendt til ${res.sent}, ${res.failed} feilet`
          : res.sent === 1
            ? "E-posten er sendt"
            : `Sendt til ${res.sent}`,
        res.failed ? "bad" : "ok",
      );
      await qc.invalidateQueries({ queryKey: ["admin", "access-requests"] });
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke sende", "bad");
    } finally {
      setBusy(null);
    }
  };

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Inbox className="size-5" />}
        title="Tilgangsforespørsler"
        subtitle="Forespørsler om tilgang til en organisasjon eller kommune. Avgjøres i boligmappa-ms og hentes hit hvert kvarter."
      />
      {dialog}
      {all.length === 0 ? (
        <EmptyState title="Ingen forespørsler" description="Forespørsler fra innloggingssiden dukker opp her." />
      ) : (
        <>
          {unasked.length > 0 && (
            <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-warn bg-warn-soft px-4 py-3 text-[13.5px] sm:flex-row sm:items-center">
              <p className="flex-1 leading-relaxed">
                <b>{unasked.length}</b> {unasked.length === 1 ? "kommuneforespørsel venter" : "kommuneforespørsler venter"} med privat e-post. Be dem logge inn med
                e-posten i kommunen, så kommer de rett inn uten godkjenning. De som ikke har det, kan svare med stilling og hvem vi kan bekrefte med.
              </p>
              <Button
                size="sm"
                variant="primary"
                loading={busy === "all"}
                onClick={async () => {
                  const ok = await confirm({
                    title: `Sende e-post til ${unasked.length}?`,
                    message: `«Bruk e-postadressen din i kommunen» går til ${unasked.map((r) => r.email).join(", ")}. Svar går til leverandørens kontaktadresse.`,
                    confirm: "Send e-post",
                  });
                  if (ok) void ask("all", unasked.map((r) => r.id));
                }}
              >
                <Mail className="size-3.5" />
                Be alle bruke e-post fra kommunen
              </Button>
            </div>
          )}
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input placeholder="Søk på organisasjon, navn, e-post eller org.nr" value={q} onChange={(e) => setQ(e.target.value)} className="sm:max-w-sm" />
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="sm:w-48">
              <option value="all">Alle ({all.length})</option>
              {(Object.keys(STATUS) as AdminAccessRequest["status"][]).map((s) => (
                <option key={s} value={s}>
                  {STATUS[s].label} ({all.filter((r) => r.status === s).length})
                </option>
              ))}
            </Select>
            <Select value={emailKind} onChange={(e) => setEmailKind(e.target.value as typeof emailKind)} className="sm:w-48">
              <option value="all">All e-post</option>
              {(Object.keys(EMAIL_KIND) as AdminAccessRequest["email_kind"][]).map((k) => (
                <option key={k} value={k}>
                  {EMAIL_KIND[k].label} ({all.filter((r) => r.email_kind === k).length})
                </option>
              ))}
            </Select>
          </div>
          <Table minWidth={900}>
            <thead className="border-b border-line bg-panel-2/40">
              <tr>
                <Th>Organisasjon</Th>
                <Th>Person</Th>
                <Th>Status</Th>
                <Th>Sendt</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((r) => (
                <tr key={r.id} className="hover:bg-panel-2/50">
                  <Td>
                    {r.org_id ? (
                      <Link to={`/admin/orgs/${r.org_id}`} className="font-medium hover:underline">
                        {r.org_name || r.org_nr}
                      </Link>
                    ) : (
                      <span className="font-medium">{r.org_name || r.org_nr}</span>
                    )}
                    <div className="text-[12px] text-muted">
                      {formatOrgNr(r.org_nr)}
                      {r.kind === "kommune" ? " · kommune" : ""} · {BRANDS[r.brand as BrandId]?.name ?? r.brand}
                    </div>
                    {r.campaign_id && (
                      <Link to={`/admin/utsendelser/${r.campaign_id}`} className="mt-1 inline-flex hover:opacity-80" title={r.campaign_clicked ? "Klikket på lenken i e-posten" : "Fikk e-post før forespørselen"}>
                        <Badge tone={r.campaign_clicked ? "accent" : "neutral"}>
                          <Megaphone className="size-3" />
                          {r.campaign_name || "Utsendelse"}
                        </Badge>
                      </Link>
                    )}
                    {(r.laft_customer || r.org_members > 0) && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {r.laft_customer && (
                          <span title="Står på «Kunder fra før» under Utsendelser. Godkjennes den i boligmappa-ms, avslår vi og viser til LAFT Kommune.">
                            <Badge tone="accent">LAFT-kunde</Badge>
                          </span>
                        )}
                        {r.org_members > 0 && (
                          <span title="Brukere i organisasjonen med dette org.nr-et hos oss nå">
                            <Badge tone="neutral">{r.org_members === 1 ? "1 bruker her" : `${r.org_members} brukere her`}</Badge>
                          </span>
                        )}
                      </div>
                    )}
                  </Td>
                  <Td>
                    {r.user_id ? (
                      <Link to={`/admin/brukere/${r.user_id}`} className="hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      r.name
                    )}
                    <div className="text-[12px] text-muted">
                      {r.email}
                      {r.ip ? ` · ${r.ip}` : ""}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <span title={EMAIL_KIND[r.email_kind].title}>
                        <Badge tone={EMAIL_KIND[r.email_kind].tone}>{EMAIL_KIND[r.email_kind].label}</Badge>
                      </span>
                      {r.crm && (
                        <span title={r.crm.match === "email" ? "E-posten finnes blant salgskontaktene" : `Navnet står blant salgskontaktene for org.nr-et (${r.crm.name ?? ""})`}>
                          <Badge tone="ok">
                            {r.crm.match === "email" ? "E-post" : "Navn"} i {r.crm.source}
                          </Badge>
                        </span>
                      )}
                    </div>
                    {r.work_email_asked_at ? (
                      <div className="mt-1 text-[12px] text-muted">Bedt om e-post fra kommunen {formatDateTime(r.work_email_asked_at)}</div>
                    ) : (
                      canAsk(r) && (
                        <Button size="sm" variant="ghost" className="mt-1 -ml-2" loading={busy === r.id} onClick={() => void ask(r.id, [r.id])}>
                          <Mail className="size-3.5" />
                          Be om e-post fra kommunen
                        </Button>
                      )
                    )}
                  </Td>
                  <Td>
                    <Badge tone={STATUS[r.status]?.tone ?? "neutral"}>{STATUS[r.status]?.label ?? r.status}</Badge>
                    {r.decided_by && (
                      <div className="mt-0.5 text-[12px] text-muted">
                        {r.decided_by}
                        {r.decided_at ? `, ${formatDateTime(r.decided_at)}` : ""}
                      </div>
                    )}
                    {r.decision_note && <div className="text-[12px] text-ink-2">{r.decision_note}</div>}
                    {r.ms_error && <div className="text-[12px] text-bad">{r.ms_error}</div>}
                  </Td>
                  <Td className="whitespace-nowrap text-muted">{formatDateTime(r.created_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {shown.length === 0 && <p className="py-6 text-center text-[13px] text-muted">Ingen forespørsler passer søket.</p>}
        </>
      )}
    </div>
  );
}
