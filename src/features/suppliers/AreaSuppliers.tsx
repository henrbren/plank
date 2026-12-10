import { useState } from "react";
import { Link } from "react-router";
import { Check, FileText, Mail, Truck, X } from "lucide-react";
import type { AreaSupplier, AreaSuppliers } from "@shared/types";
import { useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { formatDate, formatOrgNr, timeAgo } from "@/lib/format";
import { Badge, Button, EmptyState, Field, Input, Loading, useConfirm, useToast } from "@/components/ui";

const errorText = (err: unknown) => (err instanceof Error ? err.message : "Noe gikk galt");

/** Leverandører som kan legge inn dokumentasjon i organisasjonen */
export function AreaSuppliersPanel() {
  const { orgId, org } = useOrg();
  const data = useOrgQuery<AreaSuppliers>("/supplier-access");
  const call = useOrgApi();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast(ok, "ok");
      return true;
    } catch (err) {
      toast(errorText(err), "bad");
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (data.isLoading) return <Loading />;
  if (data.error || !data.data) return <p className="text-[13.5px] text-bad">{errorText(data.error)}</p>;
  const { suppliers, invites } = data.data;
  const requested = suppliers.filter((s) => s.status === "requested");
  const active = suppliers.filter((s) => s.status === "active");
  const ended = suppliers.filter((s) => s.status === "revoked" || s.status === "rejected");

  const decide = (s: AreaSupplier, decision: "approve" | "reject" | "revoke") =>
    run(
      `${decision}:${s.supplier_id}`,
      () => call(`/supplier-access/${s.supplier_id}/${decision}`, { method: "POST" }),
      decision === "approve" ? `${s.name} kan nå legge inn dokumentasjon` : decision === "reject" ? "Forespørselen er avslått" : `${s.name} har ikke lenger tilgang`,
    );

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-xl border border-line bg-panel p-4">
        <h3 className="text-[14px] font-semibold">Inviter en leverandør</h3>
        <p className="mt-0.5 text-[13px] text-muted">
          Leverandøren legger inn FDV-dokumentasjon rett i arkivet til {org.name}. De ser bare eiendommene og byggene, og bare det de selv har lagt inn.
        </p>
        <form
          className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run("invite", () => call("/supplier-access/invites", { body: { email, company: company.trim() || undefined } }), `Invitasjonen er sendt til ${email.trim()}`);
            if (ok) {
              setEmail("");
              setCompany("");
            }
          }}
        >
          <Field label="E-post">
            <Input type="email" required placeholder="kontakt@leverandor.no" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Firma (valgfritt)">
            <Input placeholder="F.eks. Rørlegger AS" value={company} onChange={(e) => setCompany(e.target.value)} maxLength={120} />
          </Field>
          <Button type="submit" variant="primary" icon={<Mail className="size-4" />} loading={busy === "invite"} disabled={!email.trim()}>
            Send invitasjon
          </Button>
        </form>
      </div>

      {requested.length > 0 && (
        <section>
          <h3 className="mb-2 text-[14px] font-semibold">Ber om tilgang</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-warn/40 bg-panel">
            {requested.map((s) => (
              <li key={s.supplier_id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <SupplierName s={s} />
                <div className="flex gap-2">
                  <Button variant="primary" size="sm" icon={<Check className="size-3.5" />} loading={busy === `approve:${s.supplier_id}`} onClick={() => void decide(s, "approve")}>
                    Godkjenn
                  </Button>
                  <Button size="sm" icon={<X className="size-3.5" />} loading={busy === `reject:${s.supplier_id}`} onClick={() => void decide(s, "reject")}>
                    Avslå
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="mb-2 text-[14px] font-semibold">Leverandører med tilgang</h3>
        {active.length === 0 ? (
          <EmptyState icon={<Truck className="size-5" />} title="Ingen leverandører ennå" description="Inviter rørlegger, elektriker, heisfirma eller entreprenør, så legger de inn dokumentasjonen selv." />
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel">
            {active.map((s) => (
              <li key={s.supplier_id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <SupplierName s={s} />
                <Link to={`/o/${orgId}/documents?vis=leverandor:${s.supplier_id}`} className="flex items-center gap-1.5 text-[13px] text-muted hover:text-ink">
                  <FileText className="size-3.5" />
                  {s.documents} dokument{s.documents === 1 ? "" : "er"}
                  {s.last_upload_at ? ` · sist ${timeAgo(s.last_upload_at)}` : ""}
                </Link>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={busy === `revoke:${s.supplier_id}`}
                  onClick={async () => {
                    const yes = await confirm({
                      title: "Avslutte tilgangen?",
                      message: `${s.name} kan ikke lenger legge inn eller endre dokumenter. Dokumentene de har lagt inn, blir liggende i arkivet.`,
                      confirm: "Avslutt tilgangen",
                      danger: true,
                    });
                    if (yes) await decide(s, "revoke");
                  }}
                >
                  Avslutt
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {invites.length > 0 && (
        <section>
          <h3 className="mb-2 text-[14px] font-semibold">Sendte invitasjoner</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel">
            {invites.map((inv) => (
              <li key={inv.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium">{inv.company ?? inv.email}</div>
                  <div className="truncate text-[12px] text-muted">
                    {inv.company ? `${inv.email} · ` : ""}sendt {formatDate(inv.created_at)}
                    {inv.invited_by_name ? ` av ${inv.invited_by_name}` : ""}
                  </div>
                </div>
                <Badge tone="warn">Venter</Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={busy === `cancel:${inv.id}`}
                  onClick={() => void run(`cancel:${inv.id}`, () => call(`/supplier-access/invites/${inv.id}`, { method: "DELETE" }), "Invitasjonen er trukket tilbake")}
                >
                  Trekk tilbake
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {ended.length > 0 && (
        <section>
          <h3 className="mb-2 text-[14px] font-semibold text-muted">Tidligere</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel">
            {ended.map((s) => (
              <li key={s.supplier_id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <SupplierName s={s} />
                <Badge>{s.status === "revoked" ? "Avsluttet" : "Avslått"}</Badge>
                <Button size="sm" variant="ghost" loading={busy === `approve:${s.supplier_id}`} onClick={() => void decide(s, "approve")}>
                  Gi tilgang igjen
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {dialog}
    </div>
  );
}

function SupplierName({ s }: { s: AreaSupplier }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2 truncate text-[13.5px] font-medium">
        <Truck className="size-3.5 shrink-0 text-muted" />
        {s.name}
      </div>
      <div className="truncate text-[12px] text-muted">
        {s.org_nr ? `Org.nr ${formatOrgNr(s.org_nr)}` : "Uten org.nr"}
        {s.status === "requested" && s.requested_by_email ? ` · ${s.requested_by_email}` : ""}
      </div>
      {s.status === "requested" && s.message && <p className="mt-1 text-[13px] text-ink-2">«{s.message}»</p>}
    </div>
  );
}
