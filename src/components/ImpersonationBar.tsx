import { useState } from "react";
import { useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { LogIn } from "lucide-react";
import type { Me } from "@shared/types";
import { api } from "@/lib/api";

/** Avslutter «logg inn som» og går tilbake til brukeren i superadmin */
export async function stopImpersonation(userId: string): Promise<void> {
  try {
    await api("/auth/impersonate/stop", { method: "POST" });
  } finally {
    window.location.href = `/admin/brukere/${userId}`;
  }
}

/** Sider uten innlogging. Der spør vi ikke etter brukeren. */
const PUBLIC = /^\/(s|d|m|q)\//;

/**
 * «Logg inn som» utenfor arbeidsflaten, f.eks. onboarding for en bruker uten organisasjon.
 * Arbeidsflaten har sitt eget banner.
 */
export function ImpersonationBar() {
  const { pathname } = useLocation();
  const outside = !pathname.startsWith("/o/") && !PUBLIC.test(pathname);
  const me = useQuery<Me>({ queryKey: ["me"], queryFn: () => api<Me>("/me"), retry: false, staleTime: 60_000, enabled: outside });
  const [busy, setBusy] = useState(false);
  const user = me.data;
  if (!outside || !user?.impersonator) return null;
  return (
    <div className="fixed inset-x-0 bottom-4 z-[70] flex justify-center px-4">
      <div className="flex max-w-xl items-center gap-3 rounded-full border border-bad/30 bg-bad-soft py-2 pr-2 pl-4 text-[13px] text-bad shadow-pop">
        <LogIn className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          Logget inn som <strong className="font-semibold">{user.user.email}</strong>
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void stopImpersonation(user.user.id);
          }}
          className="shrink-0 rounded-full bg-bad px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-60"
        >
          {busy ? "Avslutter …" : "Avslutt"}
        </button>
      </div>
    </div>
  );
}
