import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, RefreshCw } from "lucide-react";
import type { LegacyCustomer, LegacyStatus } from "@shared/types";
import { Badge, Button, EmptyState, Input, Loading, PageHeader, Select, Stat, type Tone } from "@/components/ui";
import { api } from "@/lib/api";

const LEGACY_STATUS: Record<LegacyStatus, { label: string; tone: Tone }> = {
  new: { label: "Ikke flyttet", tone: "neutral" },
  queued: { label: "I kø", tone: "info" },
  creating: { label: "Opprettes", tone: "info" },
  created: { label: "Opprettet", tone: "ok" },
  existing: { label: "Fantes i Plank", tone: "ok" },
  skipped: { label: "Hoppet over", tone: "warn" },
  error: { label: "Feil", tone: "bad" },
};

const IMPORT_LABEL: Record<string, string> = { idle: "venter", syncing: "henter", ready: "ferdig", error: "feil" };

export function AdminMigration() {
  const qc = useQueryClient();
  const data = useQuery({
    queryKey: ["admin", "migration"],
    queryFn: () => api<{ customers: LegacyCustomer[] }>("/admin/migration"),
    refetchInterval: (q) => (q.state.data?.customers.some((c) => c.status === "queued" || c.status === "creating" || c.importStatus === "syncing") ? 15_000 : false),
  });
  const [filter, setFilter] = useState<"all" | LegacyStatus | "unclaimed">("all");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const run = async (key: string, path: string, body: object, done: (r: Record<string, number>) => string) => {
    setBusy(key);
    setMessage(null);
    try {
      const r = await api<Record<string, number>>(path, { body });
      setMessage({ tone: "ok", text: done(r) });
      await qc.invalidateQueries({ queryKey: ["admin", "migration"] });
    } catch (err) {
      setMessage({ tone: "bad", text: err instanceof Error ? err.message : "Noe gikk galt" });
    } finally {
      setBusy(null);
    }
  };

  if (data.isLoading) return <Loading />;
  if (data.error) return <div className="p-8 text-[14px] text-bad">{data.error instanceof Error ? data.error.message : "Kunne ikke hente flyttelisten"}</div>;
  const customers = data.data?.customers ?? [];
  const count = (pred: (c: LegacyCustomer) => boolean) => customers.filter(pred).length;
  const inPlank = count((c) => c.status === "created" || c.status === "existing");
  const claimed = count((c) => c.claimed);
  const waiting = count((c) => c.status === "queued" || c.status === "creating");
  const failed = count((c) => c.status === "error");
  const notMoved = count((c) => c.status === "new" || c.status === "error");
  const q = search.trim().toLowerCase();
  const shown = customers.filter((c) => {
    if (filter === "unclaimed" ? !(c.orgId && !c.claimed) : filter !== "all" && c.status !== filter) return false;
    if (!q) return true;
    return [c.name, c.orgNr, c.contactEmail, c.contactName].some((v) => v?.toLowerCase().includes(q));
  });

  return (
    <div className="mx-auto max-w-6xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<ArrowRightLeft className="size-5" />}
        title="Flytting fra Næringsmappa"
        subtitle="Kundene på lite.laft.io, slik boligmappa-ms kjenner dem. Hver kunde blir en organisasjon uten eier, og dokumentene hentes fra Boligmappa. Første person med rolle i Brønnøysund som logger inn, blir eier. Brukerne fra Næringsmappa-området blir medlemmer når eieren logger inn med Vipps."
        actions={
          <>
            <Button variant="secondary" icon={<RefreshCw className="size-3.5" />} loading={busy === "sync"} onClick={() => run("sync", "/admin/migration/sync", {}, (r) => `Hentet ${r.total} kunder. ${r.existing} finnes allerede i Plank.`)}>
              Hent kundelisten
            </Button>
            {waiting > 0 ? (
              <Button variant="secondary" loading={busy === "unqueue"} onClick={() => run("unqueue", "/admin/migration/unqueue", {}, (r) => `Tok ${r.unqueued} ut av køen.`)}>
                Stopp køen
              </Button>
            ) : (
              <Button
                variant="accent"
                disabled={notMoved === 0}
                loading={busy === "all"}
                onClick={() => {
                  if (!window.confirm(`Opprette ${notMoved} organisasjoner og hente dokumentene fra Boligmappa? Det går noen få om gangen.`)) return;
                  void run("all", "/admin/migration/queue", {}, (r) => `${r.queued} kunder ligger i kø. Det går noen få om gangen.`);
                }}
              >
                Flytt alle ({notMoved})
              </Button>
            )}
          </>
        }
      />
      {message && <div className={`mb-4 rounded-lg border px-3 py-2 text-[13px] ${message.tone === "bad" ? "border-bad/30 text-bad" : "border-line text-ink-2"}`}>{message.text}</div>}
      <div className="mb-6 grid grid-cols-2 gap-3 @xl:grid-cols-5">
        <Stat label="Kunder" value={customers.length} />
        <Stat label="I Plank" value={inPlank} />
        <Stat label="Har eier" value={claimed} hint={inPlank ? `${Math.round((claimed / inPlank) * 100)} % av de flyttede` : undefined} />
        <Stat label="I kø" value={waiting} />
        <Stat label="Feil" value={failed} tone={failed ? "bad" : undefined} />
      </div>
      {customers.length === 0 ? (
        <EmptyState title="Ingen kunder hentet ennå" description="Trykk «Hent kundelisten». Listen kommer fra boligmappa-ms (koblede bygg på lite.laft.io)." />
      ) : (
        <>
          <div className="mb-3 flex flex-col gap-2 sm:flex-row">
            <Input placeholder="Søk på navn, org.nr eller kontakt" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-xs" />
            <Select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} className="sm:w-52">
              <option value="all">Alle ({customers.length})</option>
              <option value="unclaimed">Flyttet, uten eier</option>
              {(Object.keys(LEGACY_STATUS) as LegacyStatus[]).map((s) => (
                <option key={s} value={s}>
                  {LEGACY_STATUS[s].label} ({count((c) => c.status === s)})
                </option>
              ))}
            </Select>
          </div>
          <div className="overflow-x-auto rounded-xl border border-line bg-panel">
            <table className="w-full min-w-[820px] border-collapse text-[13.5px]">
              <thead className="border-b border-line bg-panel-2/40">
                <tr>
                  {["Kunde", "Status", "Bygg", "Dokumenter", "Brukere", ""].map((h, i) => (
                    <th key={i} className="px-3 py-2 text-left text-[11.5px] font-semibold tracking-wide text-muted uppercase">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((c) => (
                  <tr key={c.orgNr} className="hover:bg-panel-2/50">
                    <td className="px-3 py-2.5">
                      {c.orgId ? (
                        <Link to={`/admin/orgs/${c.orgId}`} className="font-medium hover:underline">
                          {c.name ?? c.orgNr}
                        </Link>
                      ) : (
                        <span className="font-medium">{c.name ?? c.orgNr}</span>
                      )}
                      <div className="text-[12px] text-muted">
                        {c.orgNr}
                        {c.orgForm ? ` · ${c.orgForm}` : ""}
                        {c.contactEmail ? ` · ${c.contactEmail}` : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone={LEGACY_STATUS[c.status]?.tone ?? "neutral"}>{LEGACY_STATUS[c.status]?.label ?? c.status}</Badge>
                      {c.error && <div className="mt-1 max-w-64 text-[12px] text-bad">{c.error}</div>}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {c.orgId ? c.buildings : "–"}
                      <span className="text-muted"> av {c.linkedBuildings} koblet</span>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {c.orgId ? c.documents : "–"}
                      <div className="text-[12px] text-muted">
                        {c.importStatus ? `Boligmappa: ${IMPORT_LABEL[c.importStatus] ?? c.importStatus}` : `${c.laftDocuments} i LAFT`}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {c.orgId ? (
                        c.claimed ? (
                          <Badge tone="ok">
                            {c.members} {c.members === 1 ? "bruker" : "brukere"}
                          </Badge>
                        ) : (
                          <span className="text-[12.5px] text-muted">Venter på eier</span>
                        )
                      ) : (
                        <span className="text-muted">–</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {(c.status === "new" || c.status === "error") && (
                        <Button size="sm" variant="secondary" loading={busy === c.orgNr} onClick={() => run(c.orgNr, "/admin/migration/queue", { orgNrs: [c.orgNr] }, () => `${c.name ?? c.orgNr} ligger i kø.`)}>
                          Flytt
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
