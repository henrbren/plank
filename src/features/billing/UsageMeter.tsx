import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { PLANS, type BillingInfo } from "@shared/types";
import { useOrg, useOrgQuery } from "@/lib/app";
import { formatDate, formatOre } from "@/lib/format";
import { cn } from "@/components/ui";

/** Liten indikator nederst i sidebaren. Prosentbaren vises ved hover eller klikk. */
export function UsageMeter() {
  const { orgId } = useOrg();
  const billing = useOrgQuery<BillingInfo>("/billing");
  const [mode, setMode] = useState<"closed" | "hover" | "pinned">("closed");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const id = useId();
  const usage = billing.data?.usage;
  const open = mode !== "closed";

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setMode("closed");
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      setMode("closed");
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      window.clearTimeout(closeTimer.current);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!usage) return null;

  const b = billing.data!;
  const paying = !b.managed && (b.status === "active" || b.status === "past_due");
  const free = b.free;
  const used = free ? free.ai_used_ore : paying || b.managed ? usage.billedOre : usage.trialOre;
  const total = free ? free.ai_limit_ore : usage.includedOre;
  const pct = total > 0 ? Math.round((used / total) * 100) : 0;
  const over = Math.max(0, used - usage.includedOre);
  const bar = Math.min(100, pct);
  const paused = usage.paused || Boolean(free && used >= total);
  const tone = paused ? "bad" : pct > 100 ? "warn" : "ok";

  return (
    <div
      ref={root}
      className="relative"
      onPointerEnter={(e) => {
        window.clearTimeout(closeTimer.current);
        if (e.pointerType === "mouse") setMode((m) => (m === "closed" ? "hover" : m));
      }}
      onPointerLeave={() => {
        window.clearTimeout(closeTimer.current);
        closeTimer.current = window.setTimeout(() => {
          setMode((m) => (m === "hover" && !root.current?.contains(document.activeElement) ? "closed" : m));
        }, 220);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setMode((m) => (m === "pinned" ? "closed" : "pinned"))}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-nav-ink hover:bg-nav-hover"
      >
        <span className="text-[12px] font-medium text-nav-ink-2">AI-bruk</span>
        {paused ? (
          <span className="ml-auto rounded-full bg-bad-soft px-1.5 text-[11.5px] font-medium text-bad">På pause</span>
        ) : (
          <span className={cn("ml-auto text-[12px] tabular-nums", tone === "warn" ? "text-warn" : "text-nav-muted")}>{pct} %</span>
        )}
      </button>
      {open && (
        <div id={id} className="absolute inset-x-0 bottom-full z-20 pb-1">
          <div className="max-h-[calc(100dvh-11rem)] overflow-y-auto rounded-xl border border-line bg-panel p-3 text-ink shadow-pop">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[12.5px] font-medium">{free ? "Gratis før abonnement" : "Denne måneden"}</span>
              {paying && <span className="text-[11.5px] text-muted">{PLANS[b.plan].name}</span>}
            </div>
            <div className="mt-1 text-[20px] font-semibold tabular-nums tracking-tight">{pct} %</div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-panel-2">
              <div className={cn("h-full rounded-full", tone === "bad" ? "bg-bad" : tone === "warn" ? "bg-warn" : "bg-accent")} style={{ width: `${bar}%` }} />
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-ink-2">
              {free ? `${formatOre(Math.min(used, total))} av ${formatOre(total)} gratis AI-bruk.` : `${formatOre(used)} av ${formatOre(usage.includedOre)} inkludert.`}
            </p>
            {usage.paused && <p className="mt-1 text-[12.5px] text-bad">Grensen for ekstra bruk er nådd. Agentene er satt på pause.</p>}
            {free && used >= total && <p className="mt-1 text-[12.5px] text-bad">Brukt opp. Agentene starter igjen når abonnementet er startet.</p>}
            {free && free.documents_waiting > 0 && <p className="mt-1 text-[12.5px] text-ink-2">{free.documents_waiting} dokumenter venter på abonnement før AI leser dem.</p>}
            {paying && !usage.paused && over > 0 && usage.extraOre > 0 && (
              <p className="mt-1 text-[12.5px] text-ink-2">
                {formatOre(usage.extraOre)} ekstra{usage.limitOre !== null ? ` av grensen på ${formatOre(usage.limitOre)}` : ""}.
              </p>
            )}
            {paying && over > 0 && usage.extraOre === 0 && <p className="mt-1 text-[12.5px] text-ink-2">Det som går over, trekkes fra kredittene.</p>}
            {usage.creditOre > 0 && (
              <p className="mt-1 text-[12.5px] text-ink-2">
                Kreditter: {formatOre(usage.creditOre)} igjen
                {usage.creditExpiresAt ? `, til ${formatDate(usage.creditExpiresAt)}` : ""}.
              </p>
            )}
            {!paying && !b.managed && <p className="mt-1 text-[12.5px] leading-relaxed text-muted">Faktureres ikke. Et abonnement inkluderer AI-bruk hver måned.</p>}
            {b.managed && <p className="mt-1 text-[12.5px] text-muted">AI-bruk på denne kontoen faktureres ikke.</p>}
            <Link to={`/o/${orgId}/abonnement`} onClick={() => setMode("closed")} className="mt-2 inline-block text-[12.5px] text-ink underline">
              {usage.paused ? "Hev grensen" : free ? "Velg plan" : "Abonnement og bruk"}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
