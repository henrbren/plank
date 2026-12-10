import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { CircleAlert, FolderPlus, LoaderCircle, RefreshCw, Sparkles } from "lucide-react";
import { DOCUMENT_KINDS, type Document, type DocumentAiState, type DocumentAiStatus, type DocumentRow } from "@shared/types";
import { api } from "@/lib/api";
import { useOrg, useOrgApi } from "@/lib/app";
import { formatDate, formatOrgNr } from "@/lib/format";
import { Button, KeyValues, cn, useToast } from "@/components/ui";
import { AI_LABEL, aiBusy, countLabel, fileTypeOf, needsAi } from "./model";

// ─── Små merker ──────────────────────────────────────────────────────────────

export function AiStateIcon({ state, className }: { state: DocumentAiState; className?: string }) {
  if (state === "processing" || state === "queued") return <LoaderCircle className={cn("size-3.5 animate-spin text-accent", className)} aria-label={AI_LABEL[state]} />;
  if (state === "done") return <Sparkles className={cn("size-3.5 text-accent", className)} aria-label={AI_LABEL[state]} />;
  if (state === "error") return <CircleAlert className={cn("size-3.5 text-bad", className)} aria-label={AI_LABEL[state]} />;
  if (state === "todo") return <span aria-label={AI_LABEL[state]} className={cn("inline-block size-2 rounded-full border-[1.5px] border-dashed border-accent", className)} />;
  return null;
}

export function AiStateBadge({ state, className }: { state: DocumentAiState; className?: string }) {
  if (state === "model" || state === "unreadable") return null;
  const tone =
    state === "done"
      ? "bg-accent-soft text-accent"
      : state === "error"
        ? "bg-bad-soft text-bad"
        : state === "held"
          ? "bg-panel-2 text-muted"
          : state === "todo"
            ? "border border-dashed border-accent/50 text-accent"
            : "bg-accent-soft text-accent";
  return (
    <span className={cn("inline-flex h-5.5 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium whitespace-nowrap", tone, className)}>
      <AiStateIcon state={state} className="size-3" />
      {AI_LABEL[state]}
    </span>
  );
}

// ─── Handlinger ──────────────────────────────────────────────────────────────

/** Be AI lese dokumenter. Uten liste: alle som ikke er lest. */
export function useAiActions() {
  const call = useOrgApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const process = useCallback(
    async (ids?: string[], opts: { quiet?: boolean } = {}) => {
      setBusy(true);
      try {
        const res = await call<{ queued: number; skipped: number }>("/documents/ai", { body: { document_ids: ids } });
        if (!opts.quiet) {
          if (res.queued === 0) toast("Det er ingen dokumenter AI kan lese her");
          else toast(res.queued === 1 ? "AI leser dokumentet nå" : `AI leser ${res.queued} dokumenter – du kan jobbe videre imens`, "ok");
        }
        return res.queued;
      } catch (err) {
        toast(err instanceof Error ? err.message : "Kunne ikke starte AI", "bad");
        return 0;
      } finally {
        setBusy(false);
      }
    },
    [call, toast],
  );
  const cancel = useCallback(async () => {
    const res = await call<{ cancelled: number }>("/documents/ai", { method: "DELETE" });
    toast(res.cancelled ? `Stoppet. ${countLabel(res.cancelled)} ble tatt ut av køen.` : "Køen er tom");
  }, [call, toast]);
  return { process, cancel, busy };
}

/**
 * Uten kø-binding stopper lesingen når forespørselen er ferdig. Mens noe står i kø og fanen er åpen,
 * ber nettleseren serveren fortsette. Serveren starter bare en ny runde når ingenting skjer.
 */
export function useAiNudge(active: boolean) {
  const { orgId } = useOrg();
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void api(`/orgs/${orgId}/documents/ai/continue`, { method: "POST" }).catch(() => undefined);
    }, 20_000);
    return () => window.clearInterval(t);
  }, [active, orgId]);
}

// ─── Dekning øverst i utforskeren ────────────────────────────────────────────

function Meter({ value, busy }: { value: number; busy?: boolean }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel-3">
      <div className={cn("h-full rounded-full bg-accent transition-[width] duration-700", busy && "animate-pulse")} style={{ width: `${Math.max(2, Math.min(100, value))}%` }} />
    </div>
  );
}

/**
 * Viser hvor mye av arkivet AI har lest, og gjør det lett å la AI lese resten.
 * Det er her verdien av AI blir synlig: sammendrag, søk, leverandører, garantier og mapper.
 */
export function AiCoverage({
  rows,
  status,
  hasTags,
  canEdit,
  scoped,
  onShowUnread,
  onSuggestFolders,
}: {
  rows: DocumentRow[];
  status: DocumentAiStatus | undefined;
  hasTags: boolean;
  canEdit: boolean;
  /** Bare dokumentene i utvalget skal leses (ellers alle som ikke er lest) */
  scoped?: boolean;
  onShowUnread: () => void;
  onSuggestFolders: () => void;
}) {
  const { orgId } = useOrg();
  const { process, cancel, busy } = useAiActions();
  const startRef = useRef<number | null>(null);
  const eligible = rows.filter((r) => r.ai !== "model" && r.ai !== "unreadable");
  const done = eligible.filter((r) => r.ai === "done").length;
  const todo = eligible.filter((r) => needsAi(r.ai)).length;
  const working = eligible.filter((r) => aiBusy(r.ai)).length;
  const held = eligible.filter((r) => r.ai === "held").length;
  const pct = eligible.length ? Math.round((done / eligible.length) * 100) : 0;
  useAiNudge(working > 0);
  useEffect(() => {
    if (working > 0 && startRef.current == null) startRef.current = done;
    if (working === 0) startRef.current = null;
  }, [working, done]);

  if (eligible.length === 0 || (status && !status.configured)) return null;

  if (status?.paused && (todo > 0 || working > 0)) {
    return (
      <Banner tone="warn" icon={<CircleAlert className="size-4.5" />}>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold">AI er på pause – {countLabel(todo)} venter</div>
          <p className="mt-0.5 text-[13px] text-ink-2">{status.paused}</p>
        </div>
        <Link to={`/o/${orgId}/abonnement`} className="shrink-0 text-[13px] font-medium text-ink underline underline-offset-2">
          Abonnement
        </Link>
      </Banner>
    );
  }

  if (working > 0) {
    const sinceStart = startRef.current != null ? Math.max(0, done - startRef.current) : 0;
    return (
      <Banner tone="accent" icon={<Sparkles className="size-4.5 animate-pulse" />}>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-[13.5px] font-semibold">
            AI leser dokumentene
            <span className="text-[12.5px] font-normal text-ink-2">
              {working === 1 ? "1 igjen" : `${working.toLocaleString("nb-NO")} igjen`}
              {sinceStart > 0 ? ` · ${sinceStart.toLocaleString("nb-NO")} ferdig` : ""}
            </span>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <Meter value={pct} busy />
            <span className="shrink-0 text-[12px] text-muted tabular-nums">{pct} %</span>
          </div>
          <p className="mt-1.5 text-[12.5px] text-muted">Du kan jobbe videre. Sammendrag, fakta og mapper dukker opp etter hvert.</p>
        </div>
        {canEdit && (
          <Button size="sm" variant="ghost" onClick={() => void cancel()}>
            Stopp
          </Button>
        )}
      </Banner>
    );
  }

  if (todo > 0) {
    return (
      <Banner tone="accent" icon={<Sparkles className="size-4.5" />}>
        <div className="min-w-0 flex-1 basis-[19rem]">
          <div className="text-[14px] font-semibold">
            {todo === 1 ? "Ett dokument er ikke lest av AI ennå" : `${todo.toLocaleString("nb-NO")} dokumenter er ikke lest av AI ennå`}
          </div>
          <p className="mt-0.5 max-w-2xl text-[13px] leading-relaxed text-ink-2">
            Når AI har lest dem, får du sammendrag og riktig type, søk i hele teksten, leverandører, garantier og serviceintervaller rett i FDV-registeret – og dokumentene sorteres i mappene dine.
          </p>
          <div className="mt-2.5 flex max-w-md items-center gap-3">
            <Meter value={pct} />
            <span className="shrink-0 text-[12px] text-muted tabular-nums">{pct} % lest</span>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2 self-center">
          <Button size="sm" variant="ghost" onClick={onShowUnread}>
            Vis dem
          </Button>
          {canEdit && (
            <Button size="sm" variant="accent" loading={busy} icon={<Sparkles className="size-3.5" />} onClick={() => void process(scoped ? eligible.filter((r) => needsAi(r.ai)).map((r) => r.id).slice(0, 2000) : undefined)}>
              {todo === 1 ? "Les med AI" : `Les ${todo.toLocaleString("nb-NO")} med AI`}
            </Button>
          )}
        </div>
      </Banner>
    );
  }

  const suppliers = new Set(rows.map((r) => r.supplier).filter(Boolean)).size;
  const warranties = rows.filter((r) => r.warranty_until).length;
  const equipment = new Set(rows.map((r) => r.component).filter(Boolean)).size;
  const found = [
    equipment ? `${equipment} anlegg` : null,
    suppliers ? `${suppliers} ${suppliers === 1 ? "leverandør" : "leverandører"}` : null,
    warranties ? `${warranties} ${warranties === 1 ? "garanti" : "garantier"}` : null,
  ].filter(Boolean);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-panel px-3.5 py-2.5 text-[13px]">
      <Sparkles className="size-4 shrink-0 text-accent" />
      <span className="min-w-0 flex-1 text-ink-2">
        {held > 0 ? (
          <span className="font-medium text-ink">
            {done.toLocaleString("nb-NO")} lest av AI. {held.toLocaleString("nb-NO")} venter på abonnement.{" "}
            <Link to={`/o/${orgId}/abonnement`} className="font-normal underline decoration-line underline-offset-2">
              Velg plan
            </Link>
          </span>
        ) : (
          <span className="font-medium text-ink">{eligible.length === 1 ? "Dokumentet er lest av AI." : `Alle ${eligible.length.toLocaleString("nb-NO")} dokumentene er lest av AI.`}</span>
        )}
        {found.length > 0 && <span> Fant {found.join(", ")}.</span>}
      </span>
      {!hasTags && canEdit && eligible.length >= 2 && (
        <Button size="sm" icon={<FolderPlus className="size-3.5" />} onClick={onSuggestFolders}>
          La AI foreslå mapper
        </Button>
      )}
    </div>
  );
}

function Banner({ tone, icon, children }: { tone: "accent" | "warn"; icon: ReactNode; children: ReactNode }) {
  return (
    <div
      className={cn(
        "mb-4 flex flex-wrap items-start gap-3 rounded-xl border p-3.5",
        tone === "accent" ? "border-accent/25 bg-accent-soft/60" : "border-warn/30 bg-warn-soft",
      )}
    >
      <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg", tone === "accent" ? "bg-accent text-accent-ink" : "bg-warn text-white")}>{icon}</span>
      {children}
    </div>
  );
}

// ─── Kort for ett dokument ───────────────────────────────────────────────────

const BENEFITS = ["Sammendrag, tittel og riktig dokumenttype", "Søk i hele teksten", "Leverandør, garanti og service inn i FDV-registeret", "Sortert i mappene dine"];

/** Hva AI har gjort med dokumentet – og hva den kan gjøre. Brukes i inspektøren og ved siden av forhåndsvisningen. */
export function DocumentAiCard({ doc, onAsk, compact }: { doc: Document; onAsk?: (text: string) => void; compact?: boolean }) {
  const { orgId, canEdit } = useOrg();
  const { process, busy } = useAiActions();
  const state = doc.ai ?? "done";
  const x = doc.extracted;

  if (state === "model") return null;

  if (state === "held") {
    return (
      <div className="rounded-xl border border-line bg-panel-2/60 p-3 text-[13px] text-muted">
        Dokumentet er lagret og søkbart på filnavn. AI leser det når abonnementet er startet.{" "}
        <Link to={`/o/${orgId}/abonnement`} className="text-ink underline decoration-line underline-offset-2">
          Velg plan
        </Link>
      </div>
    );
  }

  if (state === "unreadable") {
    const type = fileTypeOf(doc.filename, doc.mime);
    return (
      <div className="rounded-xl border border-line bg-panel-2/60 p-3 text-[13px] text-muted">
        AI kan ikke lese {type.label}-filer. Last opp en PDF-versjon hvis du vil ha sammendrag, søk og fakta fra dokumentet.
      </div>
    );
  }

  if (state === "queued" || state === "processing") {
    return (
      <div className="relative overflow-hidden rounded-xl border border-accent/25 bg-accent-soft/50 p-3">
        <div className="flex items-center gap-2 text-[13.5px] font-semibold">
          <LoaderCircle className="size-4 animate-spin text-accent" />
          {state === "queued" ? "Står i kø hos AI" : "AI leser dokumentet …"}
        </div>
        <p className="mt-1 text-[12.5px] text-ink-2">Sammendrag, type og fakta kommer om et øyeblikk. Du kan lukke dette imens.</p>
        <div className="absolute inset-x-0 bottom-0 h-0.5 animate-pulse bg-accent" />
      </div>
    );
  }

  if (state === "todo" || state === "error") {
    return (
      <div className={cn("rounded-xl border p-3.5", state === "error" ? "border-bad/30 bg-bad-soft/50" : "border-accent/25 bg-accent-soft/50")}>
        <div className="flex items-center gap-2 text-[14px] font-semibold">
          {state === "error" ? <CircleAlert className="size-4 text-bad" /> : <Sparkles className="size-4 text-accent" />}
          {state === "error" ? "AI klarte ikke å lese filen" : "La AI lese dokumentet"}
        </div>
        {state === "error" ? (
          <p className="mt-1 text-[12.5px] break-words text-ink-2">{doc.error || "Ukjent feil."} Prøv igjen – ofte går det bra andre gang.</p>
        ) : (
          !compact && (
            <ul className="mt-2 flex flex-col gap-1 text-[12.5px] text-ink-2">
              {BENEFITS.map((b) => (
                <li key={b} className="flex items-start gap-2">
                  <span className="mt-[7px] size-1 shrink-0 rounded-full bg-accent" />
                  {b}
                </li>
              ))}
            </ul>
          )
        )}
        {canEdit && (
          <Button size="sm" variant="accent" className="mt-3" loading={busy} icon={state === "error" ? <RefreshCw className="size-3.5" /> : <Sparkles className="size-3.5" />} onClick={() => void process([doc.id])}>
            {state === "error" ? "Prøv igjen" : "Les med AI"}
          </Button>
        )}
      </div>
    );
  }

  // Lest av AI
  const facts: [string, ReactNode][] = [];
  if (x?.component)
    facts.push([
      "Anlegg",
      doc.component_id ? (
        <Link className="hover:underline" to={`/o/${orgId}/components/${doc.component_id}`}>
          {x.component}
        </Link>
      ) : (
        x.component
      ),
    ]);
  if (x?.supplier) facts.push(["Leverandør", x.supplier_org_nr ? `${x.supplier} · ${formatOrgNr(x.supplier_org_nr)}` : x.supplier]);
  if (x?.manufacturer) facts.push(["Produsent", x.model ? `${x.manufacturer} ${x.model}` : x.manufacturer]);
  else if (x?.model) facts.push(["Modell", x.model]);
  if (x?.serial_number) facts.push(["Serienr.", x.serial_number]);
  if (x?.tfm) facts.push(["TFM", x.tfm]);
  if (x?.installed_at) facts.push(["Installert", formatDate(x.installed_at)]);
  if (x?.warranty_until) facts.push(["Garanti til", formatDate(x.warranty_until)]);
  if (x?.last_service_at) facts.push(["Siste service", formatDate(x.last_service_at)]);
  if (x?.service_interval_months) facts.push(["Intervall", `Hver ${x.service_interval_months}. måned`]);
  const named = new Set([x?.supplier, x?.manufacturer].filter(Boolean));
  const others = (x?.parties ?? []).filter((p) => p.name && !named.has(p.name));
  if (others.length) facts.push(["Andre", others.map((p) => `${p.name} (${p.role})`).join(", ")]);

  const ask = (text: string) => onAsk?.(text);
  const prompts = [
    { label: "Lag vedlikeholdsoppgaver", text: `Lag vedlikeholdsoppgaver fra «${doc.title}» (plank://document/${doc.id}) der dokumentet sier hva som skal gjøres og hvor ofte.` },
    { label: "Hva må gjøres?", text: `Hva sier «${doc.title}» (plank://document/${doc.id}) om drift, vedlikehold og kontroller? Gi en kort sjekkliste med intervaller.` },
    ...(doc.kind === "avtale" ? [{ label: "Vilkår og frister", text: `Hvilke vilkår, frister og oppsigelsestider står i «${doc.title}» (plank://document/${doc.id})?` }] : []),
  ];

  return (
    <div className="flex flex-col gap-3">
      <section>
        <h3 className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold tracking-wide text-muted uppercase">
          <Sparkles className="size-3 text-accent" />
          Sammendrag
        </h3>
        {doc.summary ? <p className="text-[13.5px] leading-relaxed break-words text-ink-2">{doc.summary}</p> : <p className="text-[13px] text-muted">AI fant ikke noe å oppsummere.</p>}
        <p className="mt-1 text-[12px] text-muted">
          {DOCUMENT_KINDS[doc.kind]}
          {doc.ns3451 ? ` · NS 3451 ${doc.ns3451}` : ""}
        </p>
      </section>
      {facts.length > 0 && (
        <section>
          <h3 className="mb-1.5 text-[11.5px] font-semibold tracking-wide text-muted uppercase">AI fant</h3>
          <KeyValues items={facts} />
        </section>
      )}
      {onAsk && !compact && (
        <div className="flex flex-wrap gap-1.5">
          {prompts.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => ask(p.text)}
              className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12.5px] text-ink-2 hover:border-accent/50 hover:bg-accent-soft/50 hover:text-ink"
            >
              <Sparkles className="size-3 text-accent" />
              {p.label}
            </button>
          ))}
        </div>
      )}
      {canEdit && !compact && (
        <button type="button" disabled={busy} onClick={() => void process([doc.id])} className="self-start text-[12px] text-muted hover:text-ink disabled:opacity-50">
          Les på nytt med AI
        </button>
      )}
    </div>
  );
}
