import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AtSign, Building2, Check, Copy, Eye, Globe2, Hourglass, PencilLine, Power, ShieldCheck, Trash2, UserCheck, X, Zap } from "lucide-react";
import type { DomainJoinMode, DomainJoinRequest, OrgDomain, TreeProperty } from "@shared/types";
import { useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { formatDate } from "@/lib/format";
import { Badge, Button, cn, EmptyState, IconButton, Input, Loading, Modal, useConfirm, useToast } from "@/components/ui";
import { Choice, PlacePicker, scopeSummary, Section } from "./pickers";

const MODE: Record<DomainJoinMode, { label: string; short: string }> = {
  request: { label: "Etter godkjenning", short: "ber om tilgang, en administrator godkjenner" },
  auto: { label: "Rett inn", short: "kommer rett inn" },
  off: { label: "Av", short: "kommer ikke inn via domenet" },
};

function accessText(d: Pick<OrgDomain, "can_edit" | "scope" | "places">) {
  const where =
    d.scope === "all"
      ? "hele porteføljen"
      : scopeSummary(d.places.filter((p) => p.type === "property").length, d.places.filter((p) => p.type === "building").length);
  return `${d.can_edit ? "kan redigere" : "kun lese"}, ${where}`;
}

/** Fanen «Domene» på Brukere og tilganger */
export function DomainPanel() {
  const domains = useOrgQuery<OrgDomain[]>("/domains");
  const call = useOrgApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const { orgId } = useOrg();
  const [domain, setDomain] = useState("");
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [editing, setEditing] = useState<OrgDomain | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["org", orgId, "/domains"] });

  const add = async () => {
    setAdding(true);
    try {
      await call<OrgDomain>("/domains", { body: { domain } });
      setDomain("");
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke legge til domenet", "bad");
    } finally {
      setAdding(false);
    }
  };

  const verify = async (d: OrgDomain) => {
    setChecking(d.id);
    try {
      const res = await call<{ verified: boolean; found: string[] }>(`/domains/${d.id}/verify`, { method: "POST" });
      if (res.verified) {
        toast(`${d.domain} er bekreftet`, "ok");
        await refresh();
        setEditing({ ...d, verified: true });
      } else {
        toast(
          res.found.length
            ? "Fant en verifiseringspost, men med en annen verdi. Sjekk at hele verdien er kopiert."
            : "Fant ikke TXT-posten ennå. Endringer i DNS kan ta opptil en time.",
          "bad",
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke sjekke domenet", "bad");
    } finally {
      setChecking(null);
    }
  };

  const remove = async (d: OrgDomain) => {
    const ok = await confirm({
      title: `Fjerne ${d.domain}?`,
      message: (
        <>
          Nye med e-post på <b>{d.domain}</b> kommer ikke lenger inn av seg selv. De som allerede er med, beholder tilgangen. Ubehandlede forespørsler forsvinner.
        </>
      ),
      confirm: "Fjern domenet",
      danger: true,
    });
    if (!ok) return;
    try {
      await call(`/domains/${d.id}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke fjerne domenet", "bad");
    }
  };

  const list = domains.data ?? [];

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-xl border border-line bg-panel p-5">
        <h2 className="text-[15px] font-semibold">Tilgang med e-post på eget domene</h2>
        <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-ink-2">
          Alle med e-post på domenet kan komme inn uten invitasjon, f.eks. alle med @drammen.kommune.no. Domenet må bekreftes i DNS først, adressen må være bekreftet med en
          innloggingslenke, og de får bare tilgangen du velger. Administratorer blir aldri gitt på denne måten.
        </p>
        <form
          className="mt-4 flex max-w-lg gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (domain.trim()) void add();
          }}
        >
          <div className="relative flex-1">
            <AtSign className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="drammen.kommune.no" className="pl-9" autoComplete="off" />
          </div>
          <Button type="submit" variant="primary" loading={adding} disabled={!domain.trim()}>
            Legg til
          </Button>
        </form>
      </div>

      {domains.isLoading ? (
        <Loading />
      ) : list.length === 0 ? (
        <EmptyState icon={<Globe2 className="size-5" />} title="Ingen domener ennå" description="Legg til domenet dere bruker i e-postadressene." />
      ) : (
        <ul className="flex flex-col gap-3">
          {list.map((d) => (
            <li key={d.id} className="rounded-xl border border-line bg-panel p-4">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">@{d.domain}</span>
                    {d.verified ? (
                      <Badge tone="ok">
                        <ShieldCheck className="size-3" />
                        Bekreftet{d.verified_via === "plattform" ? " av Plank" : ""}
                      </Badge>
                    ) : (
                      <Badge tone="warn">
                        <Hourglass className="size-3" />
                        Venter på DNS
                      </Badge>
                    )}
                    {d.verified && <Badge tone={d.join_mode === "off" ? "neutral" : "accent"}>{MODE[d.join_mode].label}</Badge>}
                  </div>
                  {d.verified && (
                    <p className="mt-1.5 text-[13px] text-ink-2">
                      {d.join_mode === "off" ? (
                        "Domenet gir ikke tilgang nå."
                      ) : (
                        <>
                          Nye med @{d.domain} {MODE[d.join_mode].short}, og får <b>{accessText(d)}</b>.
                        </>
                      )}
                      <span className="text-muted">
                        {" "}
                        {d.members} har kommet inn via domenet{d.pending ? ` · ${d.pending} venter` : ""}.
                      </span>
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {d.verified && (
                    <Button size="sm" variant="secondary" onClick={() => setEditing(d)}>
                      Innstillinger
                    </Button>
                  )}
                  <IconButton label="Fjern domenet" onClick={() => void remove(d)}>
                    <Trash2 className="size-4" />
                  </IconButton>
                </div>
              </div>
              {!d.verified && <DnsSteps domain={d} checking={checking === d.id} onCheck={() => void verify(d)} />}
            </li>
          ))}
        </ul>
      )}

      {editing && <DomainSettingsModal domain={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      {dialog}
    </div>
  );
}

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="group flex w-full min-w-0 items-center gap-2 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-left font-mono text-[12.5px] hover:border-line-strong"
    >
      <span className="min-w-0 flex-1 truncate">{value}</span>
      {copied ? <Check className="size-3.5 shrink-0 text-ok" /> : <Copy className="size-3.5 shrink-0 text-muted group-hover:text-ink" />}
    </button>
  );
}

function DnsSteps({ domain: d, checking, onCheck }: { domain: OrgDomain; checking: boolean; onCheck: () => void }) {
  return (
    <div className="mt-3 rounded-lg border border-line bg-panel-2/50 p-3.5">
      <p className="text-[13px] leading-relaxed text-ink-2">
        Be den som styrer domenet (ofte IT-avdelingen) legge inn denne TXT-posten. Den beviser at dere eier domenet, og påvirker ikke e-post eller nettsider.
      </p>
      <div className="mt-3 grid gap-2 text-[12.5px] sm:grid-cols-[90px_1fr] sm:items-center">
        <span className="text-muted">Type</span>
        <span className="font-mono">TXT</span>
        <span className="text-muted">Navn / vert</span>
        <CopyValue value={d.domain} />
        <span className="text-muted">Verdi</span>
        <CopyValue value={d.txt_value} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button size="sm" variant="primary" loading={checking} onClick={onCheck}>
          Sjekk nå
        </Button>
        <span className="text-[12px] text-muted">Noen DNS-leverandører vil ha «@» som navn. Det kan ta litt tid før posten er synlig.</span>
      </div>
    </div>
  );
}

function DomainSettingsModal({ domain: d, onClose, onSaved }: { domain: OrgDomain; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const call = useOrgApi();
  const toast = useToast();
  const tree = useOrgQuery<TreeProperty[]>("/portfolio/tree");
  const [mode, setMode] = useState<DomainJoinMode>(d.join_mode);
  const [canEdit, setCanEdit] = useState(d.can_edit);
  const [scope, setScope] = useState(d.scope);
  const [props, setProps] = useState(() => new Set(d.places.filter((p) => p.type === "property").map((p) => p.id)));
  const [blds, setBlds] = useState(() => new Set(d.places.filter((p) => p.type === "building").map((p) => p.id)));
  const [busy, setBusy] = useState(false);
  const validScope = scope === "all" || props.size + blds.size > 0;

  const save = async () => {
    setBusy(true);
    try {
      await call(`/domains/${d.id}`, {
        method: "PATCH",
        body: { join_mode: mode, can_edit: canEdit, scope, property_ids: [...props], building_ids: [...blds] },
      });
      await onSaved();
      toast("Lagret", "ok");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke lagre", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={`Tilgang for @${d.domain}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" loading={busy} disabled={!validScope} icon={<Check className="size-4" />} onClick={() => void save()}>
            Lagre
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <Section title="Hvordan kommer de inn?">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Choice
              active={mode === "request"}
              onClick={() => setMode("request")}
              icon={<UserCheck className="size-4" />}
              title="Etter godkjenning"
              body="De ber om tilgang. Administratorene får e-post og godkjenner."
            />
            <Choice active={mode === "auto"} onClick={() => setMode("auto")} icon={<Zap className="size-4" />} title="Rett inn" body="Med ett klikk, uten å vente. Passer når alle ansatte skal ha tilgang." />
            <Choice active={mode === "off"} onClick={() => setMode("off")} icon={<Power className="size-4" />} title="Av" body="Domenet er bekreftet, men gir ikke tilgang nå." />
          </div>
        </Section>

        {mode !== "off" && (
          <>
            <Section title="Hva kan de gjøre?" hint="Gjelder alle som kommer inn via domenet. Du kan gi enkeltpersoner mer eller mindre tilgang etterpå.">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Choice active={!canEdit} onClick={() => setCanEdit(false)} icon={<Eye className="size-4" />} title="Kun lese" body="Se alt og spørre agentene, uten å endre noe." />
                <Choice
                  active={canEdit}
                  onClick={() => setCanEdit(true)}
                  icon={<PencilLine className="size-4" />}
                  title="Kan redigere"
                  body="Opprette og endre oppgaver, dokumenter, komponenter og bygg."
                />
              </div>
            </Section>

            <Section title="Hvilke eiendommer og bygg?">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Choice active={scope === "all"} onClick={() => setScope("all")} icon={<Globe2 className="size-4" />} title="Hele porteføljen" body="Alle eiendommer og bygg, også nye." />
                <Choice active={scope === "limited"} onClick={() => setScope("limited")} icon={<Building2 className="size-4" />} title="Utvalgte" body="Bare eiendommene og byggene du krysser av." />
              </div>
              {scope === "limited" &&
                (tree.data ? (
                  <>
                    <PlacePicker
                      tree={tree.data}
                      props={props}
                      blds={blds}
                      onChange={(p, b) => {
                        setProps(p);
                        setBlds(b);
                      }}
                    />
                    <p className={cn("text-[12.5px]", validScope ? "text-muted" : "text-warn")}>
                      {validScope ? `Valgt: ${scopeSummary(props.size, blds.size)}` : "Velg minst én eiendom eller ett bygg."}
                    </p>
                  </>
                ) : (
                  <Loading />
                ))}
            </Section>
          </>
        )}

        <div className="rounded-xl border border-line bg-panel-2/60 px-4 py-3 text-[13px] leading-relaxed text-ink-2">
          Bare adresser som er bekreftet med en innloggingslenke, og som slutter nøyaktig på @{d.domain}, slipper inn. Endringer gjelder nye personer – de som
          allerede er med, beholder tilgangen de har.
        </div>
      </div>
    </Modal>
  );
}

/** Forespørsler som venter, øverst på Brukere-fanen */
export function JoinRequests() {
  const requests = useOrgQuery<DomainJoinRequest[]>("/domains/requests");
  const call = useOrgApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { orgId } = useOrg();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);

  const decide = async (r: DomainJoinRequest, approve: boolean) => {
    if (!approve) {
      const ok = await confirm({
        title: "Avslå forespørselen?",
        message: (
          <>
            <b>{r.name ?? r.email}</b> kan ikke be om tilgang via domenet igjen. Du kan fortsatt invitere personen senere.
          </>
        ),
        confirm: "Avslå",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(r.user_id);
    try {
      await call(`/domains/requests/${r.user_id}`, { body: { approve } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["org", orgId, "/domains/requests"] }),
        qc.invalidateQueries({ queryKey: ["org", orgId, "/members"] }),
        qc.invalidateQueries({ queryKey: ["org", orgId, "/domains"] }),
      ]);
      toast(approve ? `${r.name ?? r.email} har fått tilgang` : "Forespørselen er avslått", "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Noe gikk galt", "bad");
    } finally {
      setBusy(null);
    }
  };

  if (!requests.data?.length) return null;
  return (
    <div className="mb-5 overflow-hidden rounded-xl border border-accent/30 bg-accent-soft/30">
      <div className="border-b border-accent/20 px-4 py-2.5 text-[13px] font-semibold">Kolleger som venter på tilgang ({requests.data.length})</div>
      <ul className="divide-y divide-accent/15">
        {requests.data.map((r) => (
          <li key={r.user_id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium">{r.name ?? r.email}</div>
              <div className="truncate text-[12.5px] text-muted">
                {r.name ? `${r.email} · ` : ""}via @{r.domain} · {formatDate(r.created_at)}
              </div>
            </div>
            <Button size="sm" variant="ghost" icon={<X className="size-4" />} disabled={busy === r.user_id} onClick={() => void decide(r, false)}>
              Avslå
            </Button>
            <Button size="sm" variant="primary" icon={<Check className="size-4" />} loading={busy === r.user_id} onClick={() => void decide(r, true)}>
              Godkjenn
            </Button>
          </li>
        ))}
      </ul>
      {dialog}
    </div>
  );
}
