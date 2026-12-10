import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Building2, Hourglass, MailCheck } from "lucide-react";
import type { JoinableOrg } from "@shared/types";
import { Button, Loading, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { useMe } from "@/lib/app";
import { WizardShell } from "@/features/onboarding/Wizard";

function accessLine(o: JoinableOrg) {
  return `${o.can_edit ? "Kan redigere" : "Kun lese"} · ${o.limited ? "utvalgte eiendommer og bygg" : "hele porteføljen"}`;
}

/** Organisasjoner brukeren kan bli med i fordi e-postdomenet er godkjent der */
export function JoinOrgs({ onSkip, skipLabel }: { onSkip?: () => void; skipLabel?: string }) {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  if (me.isLoading) return <Loading />;
  const user = me.data?.user;
  const list = me.data?.joinable ?? [];

  const join = async (o: JoinableOrg) => {
    setBusy(o.org_id);
    try {
      const res = await api<{ status: "joined" | "pending"; orgId: string }>(`/me/join/${o.org_id}`, { method: "POST" });
      await qc.invalidateQueries({ queryKey: ["me"] });
      if (res.status === "joined") navigate(`/o/${res.orgId}`, { replace: true });
      else toast(`Forespørselen er sendt til administratorene i ${o.org_name}`, "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Noe gikk galt", "bad");
    } finally {
      setBusy(null);
    }
  };

  const sendLink = async () => {
    if (!user) return;
    try {
      const res = await api<{ devLink?: string }>("/auth/request", { body: { email: user.email, redirect: "/bli-med" } });
      if (res.devLink) console.info("Innloggingslenke:", res.devLink);
      setSent(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke sende lenken", "bad");
    }
  };

  return (
    <div>
      <p className="text-[12.5px] font-semibold tracking-wide text-accent uppercase">Kolleger venter</p>
      <h1 className="mt-2 text-[30px] leading-[1.15] font-semibold tracking-tight">Bli med i organisasjonen din</h1>

      {me.data?.joinNeedsVerifiedEmail ? (
        <div className="mt-6 rounded-xl border border-line bg-panel p-5">
          <MailCheck className="size-5 text-accent" />
          <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
            Organisasjonen din gir tilgang til alle med e-post på <b>@{user?.email.split("@")[1]}</b>. Først må vi vite at {user?.email} er din: Vi sender en
            innloggingslenke dit.
          </p>
          {sent ? (
            <p className="mt-4 text-[14px] font-medium text-ok">Sjekk innboksen og trykk på lenken.</p>
          ) : (
            <Button className="mt-4" variant="primary" onClick={() => void sendLink()}>
              Send lenke til {user?.email}
            </Button>
          )}
        </div>
      ) : (
        <>
          <p className="mt-3 max-w-md text-[15px] leading-relaxed text-ink-2">
            {list.every((o) => o.mode !== "auto") ? (
              <>
                Med e-post på <b>@{list[0]?.domain}</b> kan du be om å bli med. En administrator godkjenner, og du får beskjed på e-post.
              </>
            ) : (
              <>
                Med e-post på <b>@{list[0]?.domain}</b> kan du bli med uten invitasjon.
              </>
            )}
          </p>
          <ul className="mt-6 flex flex-col gap-3">
            {list.map((o) => (
              <li key={o.org_id} className="flex flex-wrap items-center gap-4 rounded-xl border border-line bg-panel p-4">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                  <Building2 className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold">{o.org_name}</div>
                  <div className="text-[12.5px] text-muted">{accessLine(o)}</div>
                </div>
                {o.pending ? (
                  <span className="inline-flex items-center gap-1.5 text-[13px] text-muted">
                    <Hourglass className="size-4" />
                    Venter på godkjenning
                  </span>
                ) : (
                  <Button variant="primary" loading={busy === o.org_id} onClick={() => void join(o)}>
                    {o.mode === "auto" ? "Bli med" : "Be om tilgang"}
                    <ArrowRight className="size-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {onSkip && (
        <button type="button" onClick={onSkip} className="mt-6 text-[13.5px] font-medium text-ink-2 hover:text-ink hover:underline">
          {skipLabel ?? "Start en egen organisasjon i stedet"}
        </button>
      )}
    </div>
  );
}

/** /bli-med – fra organisasjonsvelgeren eller innloggingslenken */
export function JoinPage() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  if (me.error || !me.data) return <Navigate to="/login?next=/bli-med" replace />;
  if (!me.data.joinable?.length && !me.data.joinNeedsVerifiedEmail) return <Navigate to={me.data.orgs[0] ? `/o/${me.data.orgs[0].id}` : "/onboarding"} replace />;
  const first = me.data.orgs[0]?.id;
  return (
    <WizardShell>
      <JoinOrgs />
      {first && (
        <Link to={`/o/${first}`} className="mt-6 inline-block text-[13.5px] font-medium text-ink-2 hover:text-ink hover:underline">
          Tilbake
        </Link>
      )}
    </WizardShell>
  );
}
