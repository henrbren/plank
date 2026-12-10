import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { AdminOrg, BillingStatus, Role } from "@shared/types";
import { Badge, cn, useConfirm, useToast, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, timeAgo } from "@/lib/format";

export const BILLING_STATUS: Record<BillingStatus, { label: string; tone: Tone }> = {
  active: { label: "Betaler", tone: "ok" },
  past_due: { label: "Forfalt", tone: "bad" },
  canceled: { label: "Avsluttet", tone: "warn" },
  demo: { label: "Demo", tone: "info" },
  none: { label: "Ikke startet", tone: "neutral" },
};

export const ROLE_LABEL: Record<Role, string> = { owner: "Eier", admin: "Admin", member: "Medlem" };

export function StatusBadge({ status }: { status: BillingStatus }) {
  const s = BILLING_STATUS[status] ?? BILLING_STATUS.none;
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** Omtrent det som legges på fakturaen denne måneden, før Stripe har fått det */
export function toInvoice(o: AdminOrg): number {
  const extra = Math.max(0, o.month_billed_ore - o.included_ore - o.credit_drawn_ore - o.credit_ore);
  return o.spend_limit_ore === null ? extra : Math.min(extra, o.spend_limit_ore);
}

export function errorText(err: unknown, fallback = "Noe gikk galt"): string {
  return err instanceof Error ? err.message : fallback;
}

export function Ago({ at, empty = "–" }: { at: number | null | undefined; empty?: string }) {
  if (!at) return <span className="text-muted">{empty}</span>;
  return <span title={formatDateTime(at)}>{timeAgo(at)}</span>;
}

/** Kjører en admin-handling med toast og oppdaterer alle admin-spørringer etterpå */
export function useAdminAction() {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async <T,>(key: string, fn: () => Promise<T>, ok?: string | ((r: T) => string)): Promise<T | undefined> => {
    setBusy(key);
    try {
      const r = await fn();
      if (ok) toast(typeof ok === "string" ? ok : ok(r), "ok");
      await qc.invalidateQueries({ queryKey: ["admin"] });
      return r;
    } catch (err) {
      toast(errorText(err), "bad");
      return undefined;
    } finally {
      setBusy(null);
    }
  };
  return { run, busy };
}

/** «Logg inn som»: bekreft, start økten og last appen på nytt som brukeren */
export function useImpersonate() {
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const start = async (user: { id: string; email: string }, org?: { id: string; name: string }) => {
    const yes = await confirm({
      title: `Logge inn som ${user.email}?`,
      message: `Du ser og gjør alt som brukeren${org ? ` i ${org.name}` : ""} i opptil to timer. Endringer logges med navnet ditt i tillegg, og innloggingen står i admin-loggen.`,
      confirm: "Logg inn som",
    });
    if (!yes) return;
    setBusy(user.id);
    try {
      const r = await api<{ redirect: string }>(`/admin/users/${user.id}/impersonate`, { body: org ? { orgId: org.id } : {} });
      window.location.href = r.redirect;
    } catch (err) {
      toast(errorText(err), "bad");
      setBusy(null);
    }
  };
  return { start, busy, dialog };
}

export type SortDir = "asc" | "desc";

export function useSort<K extends string>(initial: K, dir: SortDir = "desc") {
  const [sort, setSort] = useState<{ key: K; dir: SortDir }>({ key: initial, dir });
  const toggle = (key: K) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }));
  return { sort, toggle };
}

export function compare(a: string | number | null | undefined, b: string | number | null | undefined, dir: SortDir): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const r = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "nb");
  return dir === "asc" ? r : -r;
}

export function Table({ children, minWidth = 760 }: { children: ReactNode; minWidth?: number }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-panel">
      <table className="w-full border-collapse text-[13.5px]" style={{ minWidth }}>
        {children}
      </table>
    </div>
  );
}

export function Th({ children, className, sortKey, sort, onSort }: { children?: ReactNode; className?: string; sortKey?: string; sort?: { key: string; dir: SortDir }; onSort?: (key: string) => void }) {
  const active = sortKey && sort?.key === sortKey;
  return (
    <th className={cn("px-3 py-2 text-left text-[11.5px] font-semibold tracking-wide whitespace-nowrap text-muted uppercase", className)}>
      {sortKey && onSort ? (
        <button type="button" onClick={() => onSort(sortKey)} className={cn("inline-flex items-center gap-1 uppercase hover:text-ink", active && "text-ink")}>
          {children}
          {active && (sort?.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
        </button>
      ) : (
        children
      )}
    </th>
  );
}

export function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cn("px-3 py-2.5 align-top", className)}>{children}</td>;
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
      <h2 className="text-[13.5px] font-semibold">{children}</h2>
      {action}
    </div>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-[13px] text-muted">{children}</p>;
}
