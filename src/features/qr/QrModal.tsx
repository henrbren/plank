import { useEffect, useState } from "react";
import { Check, Download, ExternalLink, Link2, Printer } from "lucide-react";
import type { Artifact, QrCode, QrTargetType, ShareMode } from "@shared/types";
import { Button, ButtonLink, Checkbox, cn, Field, Loading, Modal, Select, useConfirm, useToast } from "@/components/ui";
import { useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { formatDateTime } from "@/lib/format";
import { QrImage, qrSvgFile, qrUrl } from "./QrImage";

export const QR_SHARE_CHOICES: { id: ShareMode; title: string; body: string }[] = [
  { id: "off", title: "Bare dere", body: "Medlemmer ser alt når de skanner. Andre ser bare navnet på stedet." },
  { id: "login", title: "Innloggede", body: "Alle med konto ser dokumentasjonen." },
  { id: "link", title: "Alle som skanner", body: "Dokumentasjonen vises uten innlogging. Avtaler vises aldri." },
];

const SHARE_RANK: Record<ShareMode, number> = { off: 0, login: 1, link: 2 };
const FROM: Record<QrTargetType, [string, string]> = {
  property: ["Eiendommen", "eiendommen"],
  building: ["Bygget", "bygget"],
  part: ["Seksjonen", "seksjonen"],
  floor: ["Etasjen", "etasjen"],
  room: ["Rommet", "rommet"],
  component: ["Komponenten", "komponenten"],
};

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const BULK_TYPES: { id: QrTargetType; label: string; description: string }[] = [
  { id: "room", label: "Rom", description: "Ved døra: dokumentasjon og komponenter i rommet." },
  { id: "component", label: "Komponenter", description: "På anlegget: service, bruksanvisning og historikk." },
  { id: "floor", label: "Etasjer", description: "F.eks. ved trappa eller heisen." },
  { id: "part", label: "Seksjoner og enheter", description: "Ved inngangen til seksjonen." },
  { id: "building", label: "Bygget", description: "Ett merke ved hovedinngangen eller i teknisk rom." },
];

/** Lager merker for et helt bygg og åpner utskriften */
export function QrBulkModal({ buildingId, buildingName, onClose }: { buildingId: string; buildingName: string; onClose: () => void }) {
  const { orgId } = useOrg();
  const call = useOrgApi();
  const toast = useToast();
  const [types, setTypes] = useState<QrTargetType[]>(["room", "component"]);
  const [mode, setMode] = useState<ShareMode>("off");
  const [reports, setReports] = useState(true);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    // Fanen åpnes før kallet, ellers stopper nettleseren den som en sprettopp
    const tab = window.open("", "_blank");
    setBusy(true);
    try {
      const codes = await call<QrCode[]>("/qr/bulk", { body: { building_id: buildingId, types, share_mode: mode, allow_reports: reports } });
      if (!codes.length) {
        tab?.close();
        toast("Fant ingenting å lage merker for i bygget", "bad");
        return;
      }
      const url = `/o/${orgId}/qr-merker?bygg=${buildingId}&typer=${types.join(",")}`;
      if (tab) tab.location.href = url;
      else window.location.href = url;
      onClose();
    } catch (err) {
      tab?.close();
      toast(err instanceof Error ? err.message : "Klarte ikke å lage merkene", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`QR-merker for ${buildingName}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" icon={<Printer className="size-4" />} loading={busy} disabled={!types.length} onClick={() => void run()}>
            Lag og skriv ut
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div>
          <div className="mb-1 text-[13px] font-semibold">Hva skal ha merke</div>
          {BULK_TYPES.map((t) => (
            <Checkbox
              key={t.id}
              checked={types.includes(t.id)}
              onChange={(v) => setTypes((cur) => (v ? [...cur, t.id] : cur.filter((x) => x !== t.id)))}
              label={t.label}
              description={t.description}
            />
          ))}
        </div>
        <Field label="Hvem ser dokumentasjonen" hint="Gjelder nye merker. Er merket på bygget delt mer åpent, gjelder det også merkene i bygget.">
          <Select value={mode} onChange={(e) => setMode(e.target.value as ShareMode)}>
            {QR_SHARE_CHOICES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}: {c.body}
              </option>
            ))}
          </Select>
        </Field>
        <Checkbox checked={reports} onChange={setReports} label="Alle som skanner kan melde fra om feil" description="Meldingen blir et avvik, og administratorene får e-post." />
      </div>
    </Modal>
  );
}

/** QR-merket for et sted eller en komponent. Koden lages første gang modalen åpnes. */
export function QrModal({ type, id, onClose }: { type: QrTargetType; id: string; onClose: () => void }) {
  const { orgId } = useOrg();
  const call = useOrgApi();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [qr, setQr] = useState<QrCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pages = useOrgQuery<Artifact[]>("/artifacts");

  useEffect(() => {
    let live = true;
    call<QrCode>("/qr", { body: { target_type: type, target_id: id } }, false).then(
      (q) => live && setQr(q),
      (err) => live && setError(err instanceof Error ? err.message : "Klarte ikke å hente QR-koden"),
    );
    return () => {
      live = false;
    };
  }, [call, type, id]);

  const save = async (patch: Partial<{ share_mode: ShareMode; allow_reports: boolean; artifact_id: string | null; rotate: boolean }>) => {
    if (!qr) return false;
    setBusy(true);
    try {
      setQr(await call<QrCode>(`/qr/${qr.id}`, { method: "PATCH", body: patch }));
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke lagre", "bad");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const url = qr ? qrUrl(qr.code) : "";
  const inherited = qr?.inherited ?? null;
  const shown = inherited?.mode ?? qr?.share_mode;
  return (
    <Modal
      open
      onClose={onClose}
      title="QR-merke"
      footer={
        <Button variant="ghost" onClick={onClose}>
          Lukk
        </Button>
      }
    >
      {error ? (
        <p className="text-[13.5px] text-bad">{error}</p>
      ) : !qr ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <QrImage value={url} title={`QR-kode for ${qr.name}`} className="size-40 shrink-0 self-center rounded-lg border border-line sm:self-start" />
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold">{qr.name}</div>
              {qr.place && <div className="text-[13px] text-muted">{qr.place}</div>}
              <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
                Heng merket på stedet. Den som skanner med mobilkameraet, får opp dokumentasjonen, åpne oppgaver og kan melde fra om feil.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <ButtonLink size="sm" newTab to={`/o/${orgId}/qr-merker?ids=${qr.id}`} icon={<Printer className="size-3.5" />}>
                  Skriv ut
                </ButtonLink>
                <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} onClick={() => downloadBlob(qrSvgFile(url), `QR ${qr.name}.svg`)}>
                  Last ned
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Link2 className="size-3.5" />}
                  onClick={() =>
                    void navigator.clipboard.writeText(url).then(
                      () => toast("Lenken er kopiert", "ok"),
                      () => toast("Klarte ikke å kopiere", "bad"),
                    )
                  }
                >
                  Kopier lenke
                </Button>
                <ButtonLink size="sm" variant="ghost" newTab to={`/q/${qr.code}`} icon={<ExternalLink className="size-3.5" />}>
                  Åpne
                </ButtonLink>
              </div>
            </div>
          </div>

          <div>
            <div className="mb-2 text-[13px] font-semibold">Hvem ser dokumentasjonen</div>
            <div className="grid gap-2 sm:grid-cols-3">
              {QR_SHARE_CHOICES.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  disabled={busy || (inherited != null && SHARE_RANK[choice.id] < SHARE_RANK[inherited.mode])}
                  onClick={() => choice.id !== shown && void save({ share_mode: choice.id })}
                  className={cn(
                    "relative rounded-xl border p-3 pr-8 text-left transition-colors disabled:opacity-60",
                    shown === choice.id ? "border-accent bg-accent-soft/50 ring-2 ring-accent/15" : "border-line bg-panel hover:border-line-strong",
                  )}
                >
                  <span className="block text-[13.5px] font-semibold">{choice.title}</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-ink-2">{choice.body}</span>
                  {shown === choice.id && <Check className="absolute top-3 right-2.5 size-4 text-accent" />}
                </button>
              ))}
            </div>
            {inherited && (
              <p className="mt-2 text-[12.5px] text-ink-2">
                {FROM[inherited.from][0]} er delt med «{QR_SHARE_CHOICES.find((c) => c.id === inherited.mode)?.title}», og det gjelder også dette merket. Vil du stramme inn, endrer du merket på{" "}
                {FROM[inherited.from][1]}.
              </p>
            )}
          </div>

          <Checkbox
            checked={qr.allow_reports}
            disabled={busy}
            onChange={(v) => void save({ allow_reports: v })}
            label="Alle som skanner kan melde fra om feil"
            description="For leietakere, renholdere og besøkende. Meldingen blir et avvik under Oppgaver, og administratorene får e-post."
          />

          <Field label="Vis en side" hint="Siden deles på samme måte som merket.">
            <Select value={qr.artifact_id ?? ""} disabled={busy || pages.isLoading} onChange={(e) => void save({ artifact_id: e.target.value || null })}>
              <option value="">Ingen side</option>
              {pages.data?.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </Select>
          </Field>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-[12.5px] text-muted">
            <span>{qr.scans ? `Skannet ${qr.scans} ${qr.scans === 1 ? "gang" : "ganger"}, sist ${formatDateTime(qr.last_scanned_at)}` : "Ikke skannet ennå"}</span>
            <button
              type="button"
              className="font-medium text-ink-2 hover:underline disabled:opacity-60"
              disabled={busy}
              onClick={() =>
                void (async () => {
                  const ok = await confirm({ title: "Lage ny kode?", message: "Merker som allerede henger ute, slutter å virke og må byttes.", confirm: "Lag ny kode", danger: true });
                  if (ok && (await save({ rotate: true }))) toast("Ny kode er klar. Skriv ut et nytt merke.", "ok");
                })()
              }
            >
              Ny kode
            </button>
          </div>
        </div>
      )}
      {dialog}
    </Modal>
  );
}
