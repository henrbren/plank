import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import type { AdminOps } from "@shared/types";
import { Badge, Card, ErrorState, Loading, PageHeader, Stat } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatNumber, formatOre, timeAgo } from "@/lib/format";
import { Ago, Muted, SectionTitle, Table, Td, Th } from "./shared";

const MIN = 60_000;
const BM_STATUS: Record<string, string> = { idle: "Venter", syncing: "Henter", ready: "Ferdig", error: "Feil" };
const LEGACY: Record<string, string> = { new: "Ikke flyttet", queued: "I kø", creating: "Opprettes", created: "Opprettet", existing: "Fantes", skipped: "Hoppet over", error: "Feil" };

function OrgLink({ id, name }: { id: string; name: string }) {
  return (
    <Link to={`/admin/orgs/${id}`} className="font-medium hover:underline">
      {name}
    </Link>
  );
}

export function AdminOpsPage() {
  const data = useQuery({ queryKey: ["admin", "ops"], queryFn: () => api<AdminOps>("/admin/ops"), refetchInterval: 30_000 });
  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;
  if (!data.data) return null;
  const o = data.data;
  const cronLate = !o.pulses.cron || Date.now() - o.pulses.cron > 20 * MIN;
  const legacyTotal = Object.values(o.legacy).reduce((a, b) => a + b, 0);

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader icon={<Activity className="size-5" />} title="Drift" subtitle="Bakgrunnsjobber, dokumentbehandling, henting fra Boligmappa, agenter og fakturering. Oppdateres hvert 30. sekund." />
      <div className="mb-6 grid grid-cols-2 gap-3 @xl:grid-cols-3 @4xl:grid-cols-6">
        <Stat label="Cron (hvert 15. min)" value={o.pulses.cron ? timeAgo(o.pulses.cron) : "Aldri"} hint={cronLate ? "Har ikke kjørt på over 20 min" : "Kjører som normalt"} tone={cronLate ? "bad" : undefined} />
        <Stat label="Boligmappa-køen" value={o.pulses.queue ? timeAgo(o.pulses.queue) : "Aldri"} hint="Siste melding behandlet" />
        <Stat
          label="Dokumenter i behandling"
          value={formatNumber(o.documents.processing)}
          hint={o.documents.oldest_processing_at ? `Eldste ${timeAgo(o.documents.oldest_processing_at)}` : "Ingen i kø"}
          tone={o.documents.stuck ? "warn" : undefined}
        />
        <Stat label="Hengende dokumenter" value={o.documents.stuck} hint="Over 2 timer i behandling" tone={o.documents.stuck ? "warn" : undefined} />
        <Stat label="Dokumentfeil" value={formatNumber(o.documents.errors)} hint={`${o.documents.errors_week} siste 7 dager`} tone={o.documents.errors_week ? "warn" : undefined} />
        <Stat
          label="Agentkjøringer 24 t"
          value={formatNumber(o.agents.done + o.agents.error)}
          hint={`${o.agents.error} feilet${o.agents.running ? `, ${o.agents.running} pågår` : ""}${o.agents.stuck ? `, ${o.agents.stuck} henger` : ""}`}
          tone={o.agents.error || o.agents.stuck ? "warn" : undefined}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card padded={false} className="overflow-hidden lg:col-span-2">
          <SectionTitle>Henting fra Boligmappa: pågår, feilet eller automatisk</SectionTitle>
          {o.imports.length === 0 ? (
            <Muted>Ingen hentinger pågår.</Muted>
          ) : (
            <Table minWidth={720}>
              <thead className="border-b border-line bg-panel-2/40">
                <tr>
                  <Th>Kunde</Th>
                  <Th>Status</Th>
                  <Th>Forsøk</Th>
                  <Th>Feil</Th>
                  <Th>Oppdatert</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {o.imports.map((r) => (
                  <tr key={r.org_id}>
                    <Td>
                      <OrgLink id={r.org_id} name={r.org_name} />
                      {r.auto_import && <div className="text-[12px] text-muted">Automatisk henting</div>}
                    </Td>
                    <Td>
                      <Badge tone={r.status === "error" ? "bad" : r.status === "syncing" ? "info" : "neutral"}>{BM_STATUS[r.status] ?? r.status}</Badge>
                      {r.phase && <div className="mt-0.5 text-[12px] text-muted">{r.phase}</div>}
                    </Td>
                    <Td className="tabular-nums">{r.fail_count || "–"}</Td>
                    <Td className="max-w-80 text-[12.5px] text-bad">{r.error ?? ""}</Td>
                    <Td className="whitespace-nowrap">
                      <Ago at={r.updated_at} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Dokumentbehandling per kunde</SectionTitle>
          {o.processing_by_org.length === 0 ? (
            <Muted>Ingen dokumenter venter.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {o.processing_by_org.map((r) => (
                <li key={r.org_id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <OrgLink id={r.org_id} name={r.org_name} />
                  <span className="text-muted tabular-nums">
                    {formatNumber(r.n)} · eldste {timeAgo(r.oldest)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Nedlastingsfeil fra Boligmappa</SectionTitle>
          {o.download_errors.length === 0 ? (
            <Muted>Ingen nedlastingsfeil.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {o.download_errors.map((r) => (
                <li key={r.error} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <span className="min-w-0 break-words text-ink-2">{r.error}</span>
                  <span className="shrink-0 text-muted tabular-nums">{formatNumber(r.n)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Siste dokumentfeil</SectionTitle>
          {o.document_errors.length === 0 ? (
            <Muted>Ingen dokumentfeil.</Muted>
          ) : (
            <ul className="max-h-96 divide-y divide-line overflow-y-auto">
              {o.document_errors.map((r) => (
                <li key={r.id} className="px-4 py-2.5 text-[13px]">
                  <div className="truncate font-medium">{r.title}</div>
                  <div className="text-[12px] text-bad">{r.error ?? "Ukjent feil"}</div>
                  <div className="text-[12px] text-muted">
                    <Link to={`/admin/orgs/${r.org_id}`} className="hover:underline">
                      {r.org_name}
                    </Link>{" "}
                    · {formatDateTime(r.updated_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Agentfeil siste 7 dager</SectionTitle>
          {o.agent_errors.length === 0 ? (
            <Muted>Ingen agentfeil.</Muted>
          ) : (
            <ul className="max-h-96 divide-y divide-line overflow-y-auto">
              {o.agent_errors.map((r) => (
                <li key={r.id} className="px-4 py-2.5 text-[13px]">
                  <div className="font-medium">{r.agent_name}</div>
                  <div className="text-[12px] text-bad">{r.error ?? "Ukjent feil"}</div>
                  <div className="text-[12px] text-muted">
                    <Link to={`/admin/orgs/${r.org_id}`} className="hover:underline">
                      {r.org_name}
                    </Link>{" "}
                    · {formatDateTime(r.started_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Fakturering av AI-bruk</SectionTitle>
          {o.invoice_errors.length === 0 ? (
            <Muted>Ingen feilede fakturalinjer.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {o.invoice_errors.map((r) => (
                <li key={r.id} className="px-4 py-2.5 text-[13px]">
                  <div className="flex items-center justify-between gap-3">
                    <OrgLink id={r.org_id} name={r.org_name} />
                    <span className="tabular-nums">{formatOre(r.billed_ore)}</span>
                  </div>
                  <div className="text-[12px] text-bad">{r.error ?? r.status}</div>
                  <div className="text-[12px] text-muted">{formatDateTime(r.created_at)}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[13.5px] font-semibold">Flytting fra Næringsmappa</h3>
            <Link to="/admin/flytting" className="text-[13px] text-accent hover:underline">
              Åpne
            </Link>
          </div>
          {legacyTotal === 0 ? (
            <p className="text-[13px] text-muted">Kundelisten er ikke hentet.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {Object.entries(o.legacy).map(([status, n]) => (
                <Badge key={status} tone={status === "error" ? "bad" : status === "queued" || status === "creating" ? "info" : status === "created" || status === "existing" ? "ok" : "neutral"}>
                  {LEGACY[status] ?? status}: {n}
                </Badge>
              ))}
            </div>
          )}
          {o.file_purges > 0 && <p className="mt-4 text-[13px] text-muted">{o.file_purges} mapper med filer fra slettede kunder ryddes i bakgrunnen.</p>}
        </Card>
      </div>
    </div>
  );
}
