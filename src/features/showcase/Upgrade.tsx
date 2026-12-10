import { Link, useNavigate } from "react-router";
import { ArrowRight, Check, Gift, Lock } from "lucide-react";
import { PLANS, YEAR_SAVING_PCT } from "@shared/types";
import { useOrg } from "@/lib/app";
import { Button } from "@/components/ui";
import { useShowcase } from "./useShowcase";

const nb = (n: number) => n.toLocaleString("nb-NO");
const kr = (n: number) => `${nb(n)} kr`;

/** Når gratis AI-bruk er brukt opp: det de har fått, det som venter, og veien videre */
export function UpgradeCard() {
  const { orgId, isAdmin } = useOrg();
  const navigate = useNavigate();
  const { data } = useShowcase();
  if (!data?.trial) return null;
  const f = data.findings;

  const got: string[] = [`${nb(f.read)} dokumenter lest og sortert`];
  if (f.components > 0) got.push(`${nb(f.components)} komponenter funnet`);
  if (f.supplierCount > 0) got.push(`${nb(f.supplierCount)} leverandører funnet`);
  if (data.pages > 0) got.push(data.pages === 1 ? "1 side bygget" : `${nb(data.pages)} sider bygget`);

  return (
    <div className="rise-in mt-4 rounded-xl border border-line bg-panel-2 p-4">
      <div className="text-[14px] font-semibold">Gratis AI-bruk er brukt opp</div>
      <p className="mt-1 text-[13px] text-ink-2">Alt dere har lagt inn og bygget, blir liggende. Med abonnement fortsetter agentene der de slapp.</p>
      <ul className="mt-3 flex flex-col gap-1 text-[13px]">
        {got.map((line) => (
          <li key={line} className="flex items-center gap-2">
            <Check className="size-3.5 shrink-0 text-ok" />
            {line}
          </li>
        ))}
        {f.waiting > 0 && (
          <li className="flex items-center gap-2 text-muted">
            <Lock className="size-3.5 shrink-0" />
            {nb(f.waiting)} dokumenter venter på å bli lest
            {f.projection ? `, med rundt ${nb(f.projection.components)} komponenter` : ""}
          </li>
        )}
      </ul>
      <p className="mt-3 text-[12px] text-muted">
        Basis {kr(PLANS.basis.priceNok)}/mnd med {kr(PLANS.basis.includedAiNok)} AI-bruk. Standard {kr(PLANS.standard.priceNok)}/mnd med {kr(PLANS.standard.includedAiNok)}. Inkl. mva. Spar {YEAR_SAVING_PCT} % med årlig betaling.
      </p>
      {isAdmin ? (
        <Button variant="primary" size="sm" className="mt-3" onClick={() => navigate(`/o/${orgId}/abonnement#planer`)}>
          Velg plan
          <ArrowRight className="size-3.5" />
        </Button>
      ) : (
        <p className="mt-3 text-[12.5px] text-ink-2">Be en administrator starte abonnementet.</p>
      )}
      {data.gift.available && (
        <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-ink-2">
          <Gift className="size-3.5 shrink-0 text-accent" />
          Du har fortsatt ett gratis bygg.{" "}
          <Link to={`/o/${orgId}#studio`} className="underline decoration-line underline-offset-2">
            Bygg en side
          </Link>
        </p>
      )}
    </div>
  );
}
