import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowRight, Check, ChevronDown, Lock, Sparkles } from "lucide-react";
import { FOCUS_LABEL, FOCUS_PITCH, FOCUSES, type Focus } from "@shared/focus";
import { DOCUMENT_KINDS, type Agent, type Findings, type Showcase } from "@shared/types";
import { useAgentPanel, useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { useBrand } from "@/lib/brand";
import { Button, cn, Modal, useToast } from "@/components/ui";

const nb = (n: number) => n.toLocaleString("nb-NO");
const count = (n: number, one: string, many: string) => `${nb(n)} ${n === 1 ? one : many}`;
const list = (parts: string[]) => (parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} og ${parts[parts.length - 1]}`);

/** NS 3451 hovedgruppene vi forventer dokumentasjon for */
const SYSTEMS: [string, string][] = [
  ["2", "Bygning"],
  ["3", "VVS"],
  ["4", "Elkraft"],
  ["5", "Tele og automatisering"],
  ["6", "Andre installasjoner"],
];

function controls(f: Findings): number {
  return f.kinds.filter((k) => k.kind === "kontroll" || k.kind === "sertifikat").reduce((s, k) => s + k.documents, 0);
}

function headline(focus: Focus, f: Findings): string {
  const found: string[] = [];
  if (focus === "compliance" && controls(f) > 0) found.push(count(controls(f), "kontroll eller sertifikat", "kontroller og sertifikater"));
  if (f.components > 0) found.push(count(f.components, "komponent", "komponenter"));
  if (f.supplierCount > 0) found.push(count(f.supplierCount, "leverandør", "leverandører"));
  if (focus !== "compliance" && f.warranties.active > 0) found.push(count(f.warranties.active, "garanti som gjelder", "garantier som gjelder"));
  return found.length ? `De fant ${list(found.slice(0, 3))}.` : "Her er det de har funnet så langt.";
}

interface Tile {
  label: string;
  value: number;
  hint?: string;
  tone?: "warn";
}

function tiles(focus: Focus, f: Findings): Tile[] {
  const service = f.serviceOverdue + f.serviceSoon;
  const covered = SYSTEMS.filter(([code]) => f.systems.some((s) => s.code === code)).length;
  if (focus === "compliance") {
    return [
      { label: "Kontroller og sertifikater", value: controls(f) },
      { label: "Anlegg med dokumentasjon", value: covered, hint: `av ${SYSTEMS.length} hovedgrupper` },
      { label: "Anlegg som mangler", value: f.missing.length, tone: f.missing.length ? "warn" : undefined, hint: f.missing.length ? f.missing.slice(0, 2).join(", ") : "ingen hull" },
      { label: "Åpne oppgaver", value: f.openTasks },
    ];
  }
  if (focus === "utleie") {
    return [
      { label: "Bygg", value: f.buildings },
      { label: "Dokumenter", value: f.documents },
      { label: "Leverandører", value: f.supplierCount },
      { label: "Service innen 60 dager", value: service, tone: f.serviceOverdue ? "warn" : undefined, hint: f.serviceOverdue ? `${nb(f.serviceOverdue)} på overtid` : undefined },
    ];
  }
  if (focus === "styre") {
    return [
      { label: "Komponenter", value: f.components },
      { label: "Leverandører", value: f.supplierCount },
      { label: "Service innen 60 dager", value: service, tone: f.serviceOverdue ? "warn" : undefined, hint: f.serviceOverdue ? `${nb(f.serviceOverdue)} på overtid` : undefined },
      { label: "Garantier som gjelder", value: f.warranties.active, hint: f.warranties.expiring ? `${nb(f.warranties.expiring)} løper ut innen ett år` : undefined },
    ];
  }
  return [
    { label: "Komponenter", value: f.components },
    { label: "Leverandører", value: f.supplierCount },
    { label: "Garantier som gjelder", value: f.warranties.active, hint: f.warranties.expiring ? `${nb(f.warranties.expiring)} løper ut innen ett år` : undefined },
    { label: "Med serviceintervall", value: f.serviceIntervals, hint: "dokumenter" },
  ];
}

/** «Hva agentene fant»: det AI-en har lest, gjort om til noe man ser verdien av med en gang */
export function Reveal({ data }: { data: Showcase }) {
  const { orgId, isAdmin } = useOrg();
  const call = useOrgApi();
  const panel = useAgentPanel();
  const navigate = useNavigate();
  const agents = useOrgQuery<Agent[]>("/agents");
  const logged = useRef(false);
  const f = data.findings;
  const assistant = agents.data?.find((a) => a.template === "fdv-assistent")?.id;
  const total = f.read + f.waiting;
  const maxSystem = Math.max(1, ...f.systems.map((s) => s.documents));

  useEffect(() => {
    if (logged.current) return;
    logged.current = true;
    void call("/showcase/events", { body: { step: "reveal_seen", detail: data.focus } }, false).catch(() => undefined);
  }, [call, data.focus]);

  return (
    <section className="rise-in mb-6 overflow-hidden rounded-2xl border border-line bg-panel">
      <div className="px-5 pt-5 pb-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-accent">
            <Sparkles className="size-3.5" />
            Hva agentene fant
          </span>
          <FocusChip data={data} editable={isAdmin} />
        </div>
        <h2 className="mt-2 text-[22px] leading-tight font-semibold tracking-tight">Agentene har lest {count(f.read, "dokument", "dokumenter")}</h2>
        <p className="mt-1 max-w-2xl text-[14.5px] text-ink-2">{headline(data.focus, f)}</p>

        <div className="mt-5 grid grid-cols-2 gap-2 @3xl:grid-cols-4">
          {tiles(data.focus, f).map((t, i) => (
            <div key={t.label} className="rise-in rounded-xl border border-line bg-bg px-3.5 py-3" style={{ animationDelay: `${80 + i * 60}ms` }}>
              <div className="text-[12px] text-muted">{t.label}</div>
              <div className={cn("mt-1 text-[24px] leading-none font-semibold tracking-tight tabular-nums", t.tone === "warn" && t.value > 0 && "text-warn")}>{nb(t.value)}</div>
              {t.hint && <div className="mt-1.5 text-[11.5px] text-muted">{t.hint}</div>}
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-5 border-t border-line px-5 py-5 sm:px-6 @4xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="mb-2 text-[12.5px] font-medium text-muted">Fra dokumentene</div>
          {f.highlights.length === 0 ? (
            <p className="text-[13px] text-muted">Sammendragene dukker opp her når dokumentene er lest.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {f.highlights.map((h) => (
                <li key={h.document_id}>
                  <Link to={`/o/${orgId}/documents/${h.document_id}`} className="block rounded-xl border border-line px-3.5 py-3 hover:border-line-strong hover:bg-panel-2">
                    <div className="flex items-center gap-2 text-[11.5px] text-muted">
                      <span className="font-medium text-ink-2">{DOCUMENT_KINDS[h.kind] ?? h.kind}</span>
                      {h.building_name && <span className="truncate">· {h.building_name}</span>}
                    </div>
                    <div className="mt-0.5 truncate text-[13.5px] font-medium">{h.title}</div>
                    <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-ink-2">{h.summary}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="min-w-0">
          {f.read >= 5 && (
            <>
              <div className="mb-2 text-[12.5px] font-medium text-muted">Dokumentasjon per NS 3451</div>
              <ul className="flex flex-col gap-1.5">
                {SYSTEMS.map(([code, label]) => {
                  const docs = f.systems.find((s) => s.code === code)?.documents ?? 0;
                  return (
                    <li key={code} className="flex items-center gap-3 text-[12.5px]">
                      <span className="w-40 shrink-0 truncate text-ink-2">
                        {code} {label}
                      </span>
                      <span className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-panel-2">
                        {docs > 0 && <span className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${Math.max(4, (docs / maxSystem) * 100)}%` }} />}
                      </span>
                      <span className={cn("w-16 shrink-0 text-right tabular-nums", docs ? "text-muted" : "text-warn")}>{docs ? nb(docs) : "mangler"}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {f.suppliers.length > 0 && (
            <>
              <div className={cn("mb-2 text-[12.5px] font-medium text-muted", f.read >= 5 && "mt-5")}>Leverandører i dokumentene</div>
              <div className="flex flex-wrap gap-1.5">
                {f.suppliers.map((s) => (
                  <span key={s.name} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg px-2.5 py-1 text-[12px]">
                    {s.name}
                    <span className="text-muted tabular-nums">{s.documents}</span>
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {data.trial && f.waiting > 0 && (
        <div className="flex flex-col gap-3 border-t border-line bg-panel-2 px-5 py-4 sm:px-6 @2xl:flex-row @2xl:items-center">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-bg text-muted">
            <Lock className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-3 text-[13.5px] font-medium">
              <span>
                {nb(f.read)} av {nb(total)} dokumenter er lest
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-bg">
              <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(2, (f.read / Math.max(1, total)) * 100)}%` }} />
            </div>
            <p className="mt-1.5 text-[12.5px] text-muted">
              {f.projection
                ? `Når resten er lest, regner vi med rundt ${nb(f.projection.components)} komponenter og ${nb(f.projection.suppliers)} leverandører.`
                : `${count(f.waiting, "dokument venter", "dokumenter venter")} på å bli lest.`}{" "}
              Med abonnement leser agentene resten med en gang.
            </p>
          </div>
          {isAdmin ? (
            <Button variant="primary" className="shrink-0" onClick={() => navigate(`/o/${orgId}/abonnement#planer`)}>
              Les resten
              <ArrowRight className="size-4" />
            </Button>
          ) : (
            <span className="shrink-0 text-[12.5px] text-muted">En administrator kan starte abonnementet.</span>
          )}
        </div>
      )}

      {data.prompts.length > 0 && (
        <div className="border-t border-line px-5 py-4 sm:px-6">
          <div className="mb-2 text-[12.5px] font-medium text-muted">Spør om det de fant</div>
          <div className="flex flex-wrap gap-2">
            {data.prompts.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => panel.ask(p, { agentId: assistant, newConversation: true })}
                className="group inline-flex max-w-full items-center gap-2 rounded-xl border border-line bg-bg px-3 py-2 text-left text-[13px] text-ink-2 hover:border-line-strong hover:text-ink"
              >
                <Sparkles className="size-3.5 shrink-0 text-muted group-hover:text-accent" />
                <span className="min-w-0">{p}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** Viser hva verktøyet er tilpasset, og lar en administrator rette det med ett klikk */
function FocusChip({ data, editable }: { data: Showcase; editable: boolean }) {
  const [open, setOpen] = useState(false);
  const label = `Tilpasset ${FOCUS_LABEL[data.focus].toLowerCase()}`;
  if (!editable) return <span className="text-[12px] text-muted">{label}</span>;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12px] text-ink-2 hover:border-line-strong hover:text-ink"
      >
        {label}
        <ChevronDown className="size-3.5 text-muted" />
      </button>
      <FocusModal data={data} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function FocusModal({ data, open, onClose }: { data: Showcase; open: boolean; onClose: () => void }) {
  const call = useOrgApi();
  const toast = useToast();
  const brand = useBrand();
  const [saving, setSaving] = useState<Focus | null>(null);

  const choose = async (focus: Focus) => {
    if (focus === data.focus && data.chosen) return onClose();
    setSaving(focus);
    try {
      await call("/showcase/focus", { method: "PATCH", body: { focus } });
      toast(`${brand.name} er tilpasset ${FOCUS_LABEL[focus].toLowerCase()}`, "ok");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke lagre", "bad");
    } finally {
      setSaving(null);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={`Hva bruker dere ${brand.name} til?`}>
      <p className="mb-3 text-[13px] text-ink-2">Forslagene, spørsmålene og ukesbrevet tilpasses det du velger. Du kan endre det når som helst.</p>
      {!data.chosen && data.reasons.length > 0 && (
        <div className="mb-3 rounded-xl bg-panel-2 px-3.5 py-2.5 text-[12.5px] text-ink-2">
          <div className="font-medium text-ink">Vi foreslo {FOCUS_LABEL[data.auto].toLowerCase()} fordi</div>
          <ul className="mt-1 list-disc pl-4">
            {data.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-2">
        {FOCUSES.map((focus) => {
          const active = focus === data.focus;
          return (
            <button
              key={focus}
              type="button"
              disabled={saving != null}
              onClick={() => void choose(focus)}
              className={cn(
                "flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors disabled:opacity-60",
                active ? "border-accent bg-accent-soft/40" : "border-line hover:border-line-strong hover:bg-panel-2",
              )}
            >
              <span className={cn("mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border", active ? "border-accent bg-accent text-accent-ink" : "border-line-strong")}>
                {active && <Check className="size-3" />}
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-2 text-[13.5px] font-medium">
                  {FOCUS_LABEL[focus]}
                  {focus === data.auto && !data.chosen && <span className="text-[11.5px] font-normal text-muted">Foreslått</span>}
                  {saving === focus && <span className="text-[11.5px] font-normal text-muted">Lagrer …</span>}
                </span>
                <span className="mt-0.5 block text-[12.5px] text-muted">{FOCUS_PITCH[focus]}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
