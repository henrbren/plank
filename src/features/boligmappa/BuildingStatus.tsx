import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Clock, Inbox, RefreshCw, TriangleAlert } from "lucide-react";
import type { BmBuildingStatus } from "@shared/types";
import { Button, cn, Spinner, useToast } from "@/components/ui";
import { useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { timeAgo } from "@/lib/format";

const LIVE: BmBuildingStatus["state"][] = ["listing", "copying", "waiting"];

function antall(n: number, en: string, flere: string): string {
  return `${n.toLocaleString("nb-NO")} ${n === 1 ? en : flere}`;
}

function retryText(ms: number | null): string {
  if (ms == null) return "";
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return ` om ${minutes === 1 ? "ett minutt" : `${minutes} minutter`}`;
}

/**
 * Hva som skjer med dokumentene fra Boligmappa for bygget. Serveren gjør jobben, kortet bare viser den.
 * fallback vises når det ikke finnes noen Boligmappa-status (f.eks. koblet fra), after under kortet.
 */
export function BoligmappaBuildingStatus({ buildingId, fallback, after }: { buildingId: string; fallback?: ReactNode; after?: ReactNode }) {
  const { orgId, canEdit } = useOrg();
  const qc = useQueryClient();
  const call = useOrgApi();
  const toast = useToast();
  const path = `/boligmappa/buildings/${buildingId}`;
  const q = useOrgQuery<BmBuildingStatus>(path, {
    retry: false,
    refetchInterval: (query) => {
      const state = (query.state.data as BmBuildingStatus | undefined)?.state;
      return state && LIVE.includes(state) ? 3_000 : false;
    },
  });
  const [busy, setBusy] = useState(false);
  const seen = useRef<number | null>(null);
  const imported = q.data?.imported;

  useEffect(() => {
    if (imported == null) return;
    if (seen.current != null && imported > seen.current) {
      void qc.invalidateQueries({
        predicate: (item) => {
          if (item.queryKey[0] !== "org" || item.queryKey[1] !== orgId) return false;
          const key = String(item.queryKey[2] ?? "");
          return key.startsWith("/documents") || key.startsWith("/portfolio");
        },
      });
    }
    seen.current = imported;
  }, [imported, orgId, qc]);

  const s = q.data;
  if (q.isLoading) return null;
  if (!s || !s.linked || s.state === "off") return <>{fallback}</>;

  const check = async () => {
    setBusy(true);
    try {
      const next = await call<BmBuildingStatus>(`${path}/check`, { method: "POST" }, false);
      qc.setQueryData(["org", orgId, path], next);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke spørre Boligmappa", "bad");
    } finally {
      setBusy(false);
    }
  };

  const view = describe(s);
  const meta = [
    s.bmn && `Boligmappa-nr. ${s.bmn}`,
    s.checkedAt && `sist sjekket ${timeAgo(s.checkedAt)}`,
    s.nextCheckAt && !LIVE.includes(s.state) && `neste sjekk ${timeAgo(s.nextCheckAt)}`,
  ].filter(Boolean);
  const total = Math.max(s.listed, s.imported + s.pending);
  const progress = total > 0 ? s.imported / total : 0;

  return (
    <>
      <section
        className={cn(
          "mb-5 rounded-2xl border px-4 py-3.5",
          view.tone === "warn" ? "border-warn/40 bg-warn-soft" : view.tone === "live" ? "border-line-strong bg-panel" : "border-line bg-panel",
        )}
      >
        <div className="flex items-start gap-3">
          <span
            className={cn(
              "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg",
              view.tone === "warn" ? "bg-panel text-warn" : view.tone === "ok" ? "bg-accent/10 text-accent" : "bg-panel-2 text-ink-2",
            )}
          >
            {view.icon}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[14.5px] font-semibold">{view.title}</div>
            <p className="mt-0.5 text-[13.5px] leading-relaxed text-ink-2">{view.body}</p>
            {s.state === "copying" && (
              <div className="mt-2.5 h-1.5 max-w-md overflow-hidden rounded-full bg-panel-3">
                <div className="h-full rounded-full bg-accent transition-[width] duration-700" style={{ width: `${Math.max(4, Math.round(progress * 100))}%` }} />
              </div>
            )}
            {s.state === "listing" && (
              <div className="mt-2.5 h-1.5 max-w-md animate-pulse overflow-hidden rounded-full bg-panel-3">
                <div className="h-full w-1/6 rounded-full bg-accent/60" />
              </div>
            )}
            {s.failed > 0 && s.state !== "waiting" && (
              <p className="mt-2 text-[13px] text-warn">
                {antall(s.failed, "fil", "filer")} lot seg ikke laste ned fra Boligmappa.{canEdit ? " Trykk Sjekk nå, så prøver vi dem igjen." : ""}
              </p>
            )}
            {s.problem && s.problem !== view.title && (s.state === "waiting" || s.state === "missing") && <p className="mt-2 text-[12.5px] text-muted">Svar fra Boligmappa: {s.problem}</p>}
            {meta.length > 0 && <p className="mt-2 text-[12px] text-muted">{meta.join(" · ")}</p>}
          </div>
          {canEdit && (
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy} disabled={s.state === "listing" || s.state === "copying"} onClick={() => void check()}>
              Sjekk nå
            </Button>
          )}
        </div>
      </section>
      {after}
    </>
  );
}

function describe(s: BmBuildingStatus): { tone: "live" | "ok" | "warn" | "plain"; icon: ReactNode; title: string; body: string } {
  switch (s.state) {
    case "listing":
      return {
        tone: "live",
        icon: <Spinner className="size-4" />,
        title: "Spør Boligmappa etter dokumentene",
        body: "Bygget er koblet til Boligmappa. Boligmappa bruker ofte litt tid på å svare, men dokumentene dukker opp her av seg selv. Du kan gå fra siden imens.",
      };
    case "copying":
      return {
        tone: "live",
        icon: <Spinner className="size-4" />,
        title: "Henter dokumenter fra Boligmappa",
        body: `${s.imported.toLocaleString("nb-NO")} av ${antall(Math.max(s.listed, s.imported + s.pending), "dokument", "dokumenter")} er inne. Boligmappa sender én fil om gangen, så resten kommer av seg selv.`,
      };
    case "waiting":
      return {
        tone: "warn",
        icon: <Clock className="size-4" />,
        title: "Venter på Boligmappa",
        body:
          s.retryInMs != null
            ? `Boligmappa svarer tregt eller ikke i det hele tatt akkurat nå. Det er ikke noe galt hos dere. Vi prøver igjen automatisk${retryText(s.retryInMs)}.`
            : "Boligmappa har sluttet å svare. Det er ikke noe galt hos dere. Vi prøver igjen ved neste daglige sjekk, eller du kan trykke Sjekk nå.",
      };
    case "missing":
      return s.problem?.includes("finner ikke")
        ? {
            tone: "warn",
            icon: <TriangleAlert className="size-4" />,
            title: "Boligmappa finner ikke bygget",
            body: `Boligmappa kjenner ikke igjen nummeret ${s.bmn ?? ""}. Det må rettes hos Boligmappa før vi kan hente dokumentene. Vi sjekker igjen hver dag.`,
          }
        : {
            tone: "warn",
            icon: <TriangleAlert className="size-4" />,
            title: "Boligmappa ga feil på dette bygget",
            body: "Boligmappa svarte med en feil da vi spurte etter dokumentene. Vi prøver igjen ved neste daglige sjekk, eller du kan trykke Sjekk nå.",
          };
    case "empty":
      return {
        tone: "plain",
        icon: <Inbox className="size-4" />,
        title: "Boligmappa har ingen dokumenter på bygget ennå",
        body: "Bygget er koblet til Boligmappa, men Boligmappa viser oss ingen dokumenter på det. Ligger det dokumenter der, har ikke Boligmappa gitt oss tilgang til dem ennå. Vi sjekker hver dag og henter dem inn så snart de kommer.",
      };
    default:
      return {
        tone: "ok",
        icon: <CircleCheck className="size-4" />,
        title: `${antall(s.imported, "dokument", "dokumenter")} hentet fra Boligmappa`,
        body: "Vi sjekker Boligmappa hver dag og legger inn nye dokumenter automatisk.",
      };
  }
}
