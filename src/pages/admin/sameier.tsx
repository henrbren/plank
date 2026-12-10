import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building, Plus } from "lucide-react";
import type { AdminSameie, SameieSetupResult } from "@shared/types";
import { Badge, Button, ButtonLink, EmptyState, Field, Input, Loading, Modal, PageHeader, Stat, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { Ago, errorText } from "./shared";

const IMPORT_LABEL: Record<string, string> = { idle: "venter", syncing: "henter", ready: "ferdig", error: "feil" };

export function AdminSameier() {
  const data = useQuery({
    queryKey: ["admin", "sameier"],
    queryFn: () => api<{ sameier: AdminSameie[] }>("/admin/sameier"),
    refetchInterval: (q) => (q.state.data?.sameier.some((s) => s.importStatus === "syncing") ? 15_000 : false),
  });
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);

  if (data.isLoading) return <Loading />;
  if (data.error) return <div className="p-8 text-[14px] text-bad">{errorText(data.error, "Kunne ikke hente sameiene")}</div>;
  const sameier = data.data?.sameier ?? [];
  const q = search.trim().toLowerCase();
  const shown = q ? sameier.filter((s) => [s.name, s.orgNr].some((v) => v?.toLowerCase().includes(q))) : sameier;
  const claimed = sameier.filter((s) => s.claimed).length;
  const empty = sameier.filter((s) => s.documents === 0).length;
  const waiting = sameier.filter((s) => s.waiting > 0).length;

  return (
    <div className="mx-auto max-w-6xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Building className="size-5" />}
        title="Sameier og borettslag"
        subtitle="Satt opp som i boligmappa-ms: org.nr og bygningsnumrene sameiet eier. Byggene legges inn fra matrikkelen med en gang. Dokumentene hentes når tilgangslistene i boligmappa-ms har Boligmappa-nummeret, og listene sjekkes to ganger i døgnet. Første person med rolle i Brønnøysund som logger inn, blir eier."
        actions={
          <Button variant="accent" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>
            Nytt sameie
          </Button>
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 @xl:grid-cols-4">
        <Stat label="Sameier" value={sameier.length} />
        <Stat label="Har eier" value={claimed} />
        <Stat label="Uten dokumenter" value={empty} tone={empty ? "warn" : undefined} />
        <Stat label="Venter på Boligmappa" value={waiting} hint="Bygg uten Boligmappa-nummer" />
      </div>
      {sameier.length === 0 ? (
        <EmptyState title="Ingen sameier ennå" description="Trykk «Nytt sameie» og legg inn org.nr og bygningsnumrene." />
      ) : (
        <>
          <Input placeholder="Søk på navn eller org.nr" value={search} onChange={(e) => setSearch(e.target.value)} className="mb-3 sm:max-w-xs" />
          <div className="overflow-x-auto rounded-xl border border-line bg-panel">
            <table className="w-full min-w-[820px] border-collapse text-[13.5px]">
              <thead className="border-b border-line bg-panel-2/40">
                <tr>
                  {["Sameie", "Bygg", "Boligmappa", "Dokumenter", "Brukere", "Tilgangslister"].map((h) => (
                    <th key={h} className="px-3 py-2 text-left text-[11.5px] font-semibold tracking-wide text-muted uppercase">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((s) => (
                  <tr key={s.orgId} className="hover:bg-panel-2/50">
                    <td className="px-3 py-2.5">
                      <Link to={`/admin/orgs/${s.orgId}`} className="font-medium hover:underline">
                        {s.name}
                      </Link>
                      <div className="text-[12px] text-muted">
                        {s.orgNr ?? "Uten org.nr"}
                        {s.fromNaeringsmappa ? " · fra Næringsmappa" : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {s.buildings}
                      {s.waiting > 0 && <div className="text-[12px] text-warn">{s.waiting} uten Boligmappa-nummer</div>}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">
                      {s.importStatus ? s.boligmappaBuildings : "–"}
                      <div className="text-[12px] text-muted">{s.importStatus ? (IMPORT_LABEL[s.importStatus] ?? s.importStatus) : "Ikke koblet"}</div>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums">{s.documents}</td>
                    <td className="px-3 py-2.5">
                      {s.claimed ? (
                        <Badge tone="ok">
                          {s.members} {s.members === 1 ? "bruker" : "brukere"}
                        </Badge>
                      ) : (
                        <span className="text-[12.5px] text-muted">Venter på eier</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-[12.5px] text-muted">
                      <Ago at={s.grantsCheckedAt} empty="Ikke sjekket" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <NewSameie open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

/** «19553345», «19553345 ABC123» eller flere på samme linje skilt med komma */
function parseBuildings(raw: string): { buildings: { number: string; bmn?: string }[]; error: string | null } {
  const buildings: { number: string; bmn?: string }[] = [];
  for (const entry of raw.split(/[\n,;]+/)) {
    const [number, bmn, ...rest] = entry.trim().split(/\s+/).filter(Boolean);
    if (!number) continue;
    if (!/^\d{4,12}$/.test(number) || rest.length) return { buildings, error: `Forstod ikke «${entry.trim()}». Skriv bygningsnummeret, og eventuelt Boligmappa-nummeret etter et mellomrom.` };
    buildings.push(bmn ? { number, bmn } : { number });
  }
  return { buildings, error: buildings.length ? null : "Legg inn minst ett bygningsnummer" };
}

const STATUS_LABEL: Record<SameieSetupResult["buildings"][number]["status"], string> = { created: "Lagt inn", existing: "Fantes", skipped: "Hoppet over" };

function NewSameie({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [orgNr, setOrgNr] = useState("");
  const [matrikkel, setMatrikkel] = useState("");
  const [numbers, setNumbers] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SameieSetupResult | null>(null);

  const close = () => {
    onClose();
    setOrgNr("");
    setMatrikkel("");
    setNumbers("");
    setError(null);
    setResult(null);
  };

  const submit = async () => {
    const parsed = parseBuildings(numbers);
    if (parsed.error) return setError(parsed.error);
    setBusy(true);
    setError(null);
    try {
      const res = await api<SameieSetupResult>("/admin/sameier", { body: { orgNr, matrikkel: matrikkel.trim() || undefined, buildings: parsed.buildings } });
      setResult(res);
      await qc.invalidateQueries({ queryKey: ["admin"] });
    } catch (err) {
      setError(errorText(err, "Kunne ikke sette opp sameiet"));
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    const waiting = result.buildings.filter((b) => !b.boligmappaNumber).length;
    return (
      <Modal
        open={open}
        onClose={close}
        title={result.created ? `${result.name} er satt opp` : `${result.name} er oppdatert`}
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              Lukk
            </Button>
            <ButtonLink variant="accent" to={`/admin/orgs/${result.orgId}`}>
              Åpne kunden
            </ButtonLink>
          </>
        }
      >
        <ul className="divide-y divide-line rounded-lg border border-line text-[13.5px]">
          {result.buildings.map((b) => (
            <li key={b.number} className="flex items-start justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="font-medium">{b.address ?? `Bygg ${b.number}`}</div>
                <div className="text-[12px] text-muted">
                  Bygningsnr. {b.number} · {b.boligmappaNumber ? `Boligmappa ${b.boligmappaNumber}` : "uten Boligmappa-nummer"}
                </div>
                {b.note && <div className="text-[12px] text-bad">{b.note}</div>}
              </div>
              <Badge tone={b.status === "skipped" ? "warn" : b.status === "created" ? "ok" : "neutral"}>{STATUS_LABEL[b.status]}</Badge>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[13px] text-ink-2">
          {result.boligmappa === "off"
            ? "Boligmappa er ikke konfigurert på serveren, så ingen dokumenter hentes."
            : waiting > 0
              ? `${waiting === result.buildings.length ? (waiting === 1 ? "Bygget" : "Byggene") : `${waiting} av byggene`} har ikke Boligmappa-nummer ennå. Dokumentene hentes automatisk når Boligmappa har gitt sameiet tilgang og nummeret står i tilgangslistene i boligmappa-ms.`
              : "Dokumentene hentes fra Boligmappa nå."}
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Nytt sameie"
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Avbryt
          </Button>
          <Button variant="accent" loading={busy} disabled={!orgNr.trim() || !numbers.trim()} onClick={() => void submit()}>
            Sett opp
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Org.nr" hint="Navnet hentes fra Brønnøysundregistrene. Finnes sameiet i Plank fra før, legges byggene inn der.">
          <Input value={orgNr} onChange={(e) => setOrgNr(e.target.value)} placeholder="982990254" inputMode="numeric" autoFocus />
        </Field>
        <Field label="Matrikkel" hint="Valgfritt. Gir eiendommen navn og gnr/bnr.">
          <Input value={matrikkel} onChange={(e) => setMatrikkel(e.target.value)} placeholder="1804-138/4405 - Sulitjelmaveien 22-26" />
        </Field>
        <Field label="Bygningsnumre" hint="Ett per linje. Kjenner du Boligmappa-nummeret, skriv det etter bygningsnummeret med et mellomrom.">
          <Textarea value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="19553345" rows={4} />
        </Field>
        {error && <div className="text-[13px] text-bad">{error}</div>}
      </div>
    </Modal>
  );
}
