import { useState } from "react";
import { Check, Download, FileText } from "lucide-react";
import { partLabel, type BuildingPart, type DocumentKind, type ShareMode } from "@shared/types";
import { useOrgApi, useOrgQuery } from "@/lib/app";
import { formatDate } from "@/lib/format";
import { Button, cn, Modal, useToast } from "@/components/ui";
import { SHARE_CHOICES, ShareModal, shareUrl } from "./ShareModal";

type Shared = { id: string; share_mode: ShareMode; share_token: string | null };

export function DocumentShareModal({ doc, onClose }: { doc: Shared; onClose: () => void }) {
  const call = useOrgApi();
  return (
    <ShareModal
      title="Del dokumentet"
      mode={doc.share_mode ?? "off"}
      url={shareUrl("d", doc.share_token)}
      onClose={onClose}
      save={async (input) => {
        await call(`/documents/${doc.id}/share`, { body: input });
      }}
      note="De som åpner lenken kan se og laste ned dette dokumentet. Ikke andre dokumenter, og ingenting kan endres."
    />
  );
}

type FolderDoc = { id: string; title: string; kind: DocumentKind; created_at: number; group: "section" | "common"; place: string | null };

function FolderList({ title, docs, empty }: { title: string; docs: FolderDoc[]; empty: string }) {
  return (
    <div>
      <div className="mb-1 text-[12px] font-semibold text-ink-2">
        {title} <span className="font-normal text-muted">({docs.length})</span>
      </div>
      {docs.length ? (
        <ul className="max-h-36 overflow-y-auto rounded-lg border border-line">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-2 border-b border-line px-2.5 py-1.5 text-[12.5px] last:border-b-0">
              <FileText className="size-3.5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate">{d.title}</span>
              <span className="shrink-0 text-[11.5px] text-muted">{d.place ?? formatDate(d.created_at)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-muted">{empty}</p>
      )}
    </div>
  );
}

/** Mappen til en seksjon: dokumentene på seksjonen og byggets fellesdokumenter */
export function PartShareModal({ part, label, onClose }: { part: Shared; label: string; onClose: () => void }) {
  const call = useOrgApi();
  const folder = useOrgQuery<FolderDoc[]>(`/portfolio/parts/${part.id}/folder`);
  const docs = folder.data ?? [];
  const own = docs.filter((d) => d.group === "section");
  const common = docs.filter((d) => d.group === "common");
  return (
    <ShareModal
      title={`Del mappen til ${label}`}
      mode={part.share_mode ?? "off"}
      url={shareUrl("m", part.share_token)}
      onClose={onClose}
      save={async (input) => {
        await call(`/portfolio/parts/${part.id}/share`, { body: input });
      }}
      note="De som åpner lenken ser dokumentene under og kan laste dem ned. Nye dokumenter kommer med automatisk. Ingenting kan endres."
    >
      {folder.isLoading ? (
        <p className="mt-3 text-[12.5px] text-muted">Henter mappen …</p>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <FolderList title="Seksjonens dokumenter" docs={own} empty="Ingen dokumenter er knyttet til seksjonen ennå." />
          <FolderList title="Felles for bygget" docs={common} empty="Ingen fellesdokumenter." />
          {common.length > 0 && (
            <p className="rounded-lg bg-warn-soft px-3 py-2 text-[12.5px] leading-snug text-warn">
              Alle seksjonene ser fellesdokumentene. Gjelder et dokument bare én seksjon, knytt det til den seksjonen først.
            </p>
          )}
          <p className="text-[12px] text-muted">Avtaler og kontrakter på bygget er ikke med. Knytt en avtale til seksjonen hvis den skal vises.</p>
        </div>
      )}
    </ShareModal>
  );
}

const csvCell = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function downloadLinks(buildingName: string, parts: BuildingPart[]) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const access = { off: "Ikke delt", login: "Innloggede", link: "Alle med lenken" };
  const rows = [
    ["Nummer", "Navn", "Type", "Del av", "Tilgang", "Lenke"],
    ...parts.map((p) => {
      const parent = p.parent_id ? byId.get(p.parent_id) : undefined;
      return [p.number ?? "", p.name, p.kind, parent ? partLabel(parent) : "", access[p.share_mode ?? "off"], shareUrl("m", p.share_token)];
    }),
  ];
  const csv = "\ufeff" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `Delingslenker ${buildingName}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Deler mappene til alle seksjonene i et bygg og laster ned lenkene som CSV */
export function PartsShareAllModal({ building, count, onClose }: { building: { id: string; name: string }; count: number; onClose: () => void }) {
  const call = useOrgApi();
  const toast = useToast();
  const [mode, setMode] = useState<"login" | "link">("link");
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      const parts = await call<BuildingPart[]>(`/portfolio/buildings/${building.id}/share-parts`, { body: { mode } });
      downloadLinks(building.name, parts);
      toast(`${parts.length} mapper er delt. Lenkene er lastet ned.`, "ok");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke dele mappene", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Del mappene til alle seksjonene"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" icon={<Download className="size-4" />} disabled={busy} onClick={() => void run()}>
            Del og last ned lenkene
          </Button>
        </>
      }
    >
      <p className="mb-3 text-[13.5px] text-ink-2">
        Alle {count} seksjoner og enheter i {building.name} får hver sin lenke til mappen sin. Du får en CSV-fil med lenkene som kan sendes ut. Seksjoner som
        allerede er delt, beholder lenken sin.
      </p>
      <div className="flex flex-col gap-2">
        {SHARE_CHOICES.filter((c) => c.id !== "off").map((choice) => (
          <button
            key={choice.id}
            type="button"
            onClick={() => setMode(choice.id as "login" | "link")}
            className={cn(
              "relative rounded-xl border p-3 pr-9 text-left transition-colors",
              mode === choice.id ? "border-accent bg-accent-soft/50 ring-2 ring-accent/15" : "border-line bg-panel hover:border-line-strong",
            )}
          >
            <span className="block text-[13.5px] font-semibold">{choice.title}</span>
            <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-2">{choice.body}</span>
            {mode === choice.id && <Check className="absolute top-3 right-3 size-4 text-accent" />}
          </button>
        ))}
      </div>
      <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-[12.5px] leading-snug text-warn">
        Hver mappe viser seksjonens egne dokumenter og alle dokumentene på bygget som ikke er knyttet til en seksjon, unntatt avtaler. Sjekk at dokumenter som
        bare gjelder én seksjon, er knyttet til den.
      </p>
    </Modal>
  );
}
