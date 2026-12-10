import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { Artifact, Showcase, ShowcaseIdea } from "@shared/types";
import { useAgentPanel, useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { useToast } from "@/components/ui";

/** Det agentene fant, bruksområdet og forslagene. Ikke for dem med tilgang til bare en del av porteføljen. */
export function useShowcase(enabled = true) {
  const { limited } = useOrg();
  return useOrgQuery<Showcase>(enabled && !limited ? "/showcase" : null, { staleTime: 60_000 });
}

const CUSTOM_RULES =
  "Lag det som en side med levende data fra plank.query, så den holder seg oppdatert. Ikke finn på navn, datoer eller tall. Følg stilen under «Sider». Legg siden i sidemenyen.";

/** Starter et bygg fra studioet. Sider bygges i agentpanelet, så brukeren ser det skje. */
export function useBuild() {
  const { orgId } = useOrg();
  const call = useOrgApi();
  const panel = useAgentPanel();
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const build = useCallback(
    async (idea: ShowcaseIdea | null, custom?: string) => {
      const key = idea?.key ?? "egen";
      if (busy) return;
      setBusy(key);
      try {
        if (idea?.kind === "instant") {
          if (idea.key === "leverandorer") {
            const a = await call<Artifact>("/artifacts/suppliers", { method: "POST" });
            navigate(`/o/${orgId}/artifacts/${a.id}`);
          } else if (idea.key === "utleie") {
            await call("/showcase/utleie", { method: "POST" });
            await qc.invalidateQueries();
            toast("Utleie er slått på", "ok");
            navigate(`/o/${orgId}/pult`);
          } else {
            navigate(`/o/${orgId}/pult`);
          }
          return;
        }
        if (idea?.kind === "agent") {
          const res = await call<{ agentId: string; name: string }>("/showcase/agent", { method: "POST" });
          toast(`«${res.name}» jobber nå av seg selv og sender deg rapporten på e-post`, "ok");
          return;
        }
        const text = idea?.prompt ?? `${(custom ?? "").trim().replace(/[.!]?$/, ".")} ${CUSTOM_RULES}`;
        const res = await call<{ conversationId: string; agentId: string; gift: boolean }>("/showcase/build", { body: { key: idea?.key ?? null, text } });
        panel.ask(text, { agentId: res.agentId, conversationId: res.conversationId });
        if (res.gift) toast("Denne er gratis. Følg med i panelet mens agenten bygger.", "ok");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Kunne ikke starte", "bad");
      } finally {
        setBusy(null);
      }
    },
    [busy, call, navigate, orgId, panel, qc, toast],
  );

  return { build, busy };
}
