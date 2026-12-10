import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Inbox, Megaphone } from "lucide-react";
import type { AdminAccessRequest } from "@shared/types";
import { BRANDS, type BrandId } from "@shared/brand";
import { Badge, EmptyState, ErrorState, Input, Loading, PageHeader, Select, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatOrgNr } from "@/lib/format";
import { Table, Td, Th } from "./shared";

const STATUS: Record<AdminAccessRequest["status"], { label: string; tone: Tone }> = {
  pending: { label: "Venter", tone: "info" },
  approving: { label: "Godkjennes", tone: "info" },
  approved: { label: "Godkjent", tone: "ok" },
  rejected: { label: "Avslått", tone: "bad" },
};

export function AdminAccessRequests() {
  const data = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => api<{ requests: AdminAccessRequest[] }>("/admin/access-requests") });
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | AdminAccessRequest["status"]>("all");
  const all = useMemo(() => data.data?.requests ?? [], [data.data]);
  const shown = useMemo(() => {
    const term = q.trim().toLocaleLowerCase("nb");
    const digits = term.replace(/\s/g, "");
    return all.filter(
      (r) =>
        (status === "all" || r.status === status) &&
        (!term || [r.org_name, r.email, r.name].some((v) => v?.toLocaleLowerCase("nb").includes(term)) || (digits.length >= 3 && r.org_nr.includes(digits))),
    );
  }, [all, q, status]);

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Inbox className="size-5" />}
        title="Tilgangsforespørsler"
        subtitle="Forespørsler om tilgang til en organisasjon eller kommune. Avgjøres i boligmappa-ms og hentes hit hvert kvarter."
      />
      {all.length === 0 ? (
        <EmptyState title="Ingen forespørsler" description="Forespørsler fra innloggingssiden dukker opp her." />
      ) : (
        <>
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
