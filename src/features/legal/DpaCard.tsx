import { useState } from "react";
import { Link } from "react-router";
import { FileSignature } from "lucide-react";
import type { DpaStatus } from "@shared/types";
import { useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { formatDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, Checkbox, Field, Input, useToast } from "@/components/ui";

/** Databehandleravtalen under Innstillinger: status, og godkjenning for eiere og administratorer. */
export function DpaCard() {
  const { org, orgId, me, isAdmin } = useOrg();
  const status = useOrgQuery<DpaStatus>("/dpa");
  const call = useOrgApi();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(me.user.name ?? "");
  const [title, setTitle] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const s = status.data;
  if (!s) return null;
  const accepted = s.current;
  const support = !!me.impersonator;

  const accept = async () => {
    setBusy(true);
    try {
      await call("/dpa", { method: "POST", body: { signer_name: name, signer_title: title || undefined, confirm } });
      toast("Databehandleravtalen er godtatt", "ok");
      setOpen(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke godta avtalen", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5">
      <CardHeader title="Databehandleravtale" icon={<FileSignature className="size-4" />} action={accepted ? <Badge tone="ok">Godtatt</Badge> : <Badge tone="warn">Ikke godtatt</Badge>} />
      <p className="text-[13.5px] text-ink-2">
        {accepted ? (
          <>
            Godtatt av <b>{accepted.signer_name}</b>
            {accepted.signer_title ? `, ${accepted.signer_title}` : ""} {formatDate(accepted.created_at)}. Versjon {accepted.version}.
          </>
        ) : s.previous ? (
          <>
            Avtalen er oppdatert siden {s.previous.signer_name} godtok versjon {s.previous.version}. Den nye versjonen må godtas på nytt.
          </>
        ) : (
          <>Avtalen sier hvordan vi behandler personopplysninger på vegne av {org.name}, slik personvernreglene krever. Mange virksomheter må ha den på plass før de tar i bruk tjenesten.</>
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link to={`/databehandleravtale?org=${orgId}`} target="_blank" className="text-[13.5px] font-medium text-accent hover:underline">
          Les avtalen{accepted ? " og skriv ut" : ""}
        </Link>
      </div>

      {!accepted && isAdmin && !support && !open && (
        <div className="mt-4">
          <Button onClick={() => setOpen(true)}>Godta avtalen</Button>
        </div>
      )}
      {!accepted && !isAdmin && <p className="mt-3 text-[12.5px] text-muted">En eier eller administrator må godta avtalen.</p>}

      {open && (
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-line p-4">
          <div className="flex flex-col gap-3 @xl:flex-row">
            <Field label="Navn" className="flex-1">
              <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </Field>
            <Field label="Stilling (valgfritt)" className="flex-1">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="F.eks. daglig leder" autoComplete="organization-title" />
            </Field>
          </div>
          <Checkbox
            checked={confirm}
            onChange={setConfirm}
            label={`Jeg har lest databehandleravtalen og kan godta den på vegne av ${org.name}`}
            description="Navnet ditt, e-postadressen, tidspunktet og versjonen av avtalen lagres som dokumentasjon."
          />
          <div className="flex gap-2">
            <Button loading={busy} disabled={!confirm || name.trim().length < 2} onClick={accept}>
              Godta på vegne av {org.name}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Avbryt
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
