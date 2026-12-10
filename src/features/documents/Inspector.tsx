import { useState } from "react";
import { Download, Ellipsis, Maximize2, Pencil, RefreshCw, Share2, Trash2, X } from "lucide-react";
import { DOCUMENT_KINDS, type Document, type DocumentRow } from "@shared/types";
import { useAgentPanel, useOrg, useOrgApi, useOrgQuery } from "@/lib/app";
import { Button, IconButton, KeyValues, Menu, MenuItem, cn, useConfirm, useToast } from "@/components/ui";
import { DocumentAiCard } from "./ai";
import { detailItems } from "./DocumentRail";
import { DocumentShareModal } from "@/features/share/DocumentShare";
import { DocumentEditModal } from "./EditModal";
import { DocumentTagEditor } from "./tags";
import { fileTypeOf, previewOf } from "./model";

/** Liten forhåndsvisning: bildet, første side av PDF-en eller starten av teksten */
function Peek({ orgId, row, onOpen }: { orgId: string; row: DocumentRow; onOpen: () => void }) {
  const preview = previewOf(row);
  const url = `/api/orgs/${orgId}/documents/${row.id}/file`;
  const text = useOrgQuery<{ text: string }>(preview !== "image" && preview !== "pdf" && row.text_chars ? `/documents/${row.id}/text?max=900` : null, { staleTime: 5 * 60_000 });
  const type = fileTypeOf(row.filename, row.mime);
  return (
    <button type="button" onClick={onOpen} className="group relative block h-52 w-full overflow-hidden rounded-xl border border-line bg-panel-2 text-left" aria-label="Åpne dokumentet">
      {preview === "image" ? (
        <img src={url} alt="" className="size-full object-contain p-2" />
      ) : preview === "pdf" ? (
        <iframe src={`${url}#toolbar=0&navpanes=0&view=FitH`} title={row.title} tabIndex={-1} className="pointer-events-none h-[160%] w-full origin-top border-0 bg-white" />
      ) : text.data?.text ? (
        <div className="absolute inset-x-4 top-3 bottom-0 overflow-hidden rounded-t-md border border-b-0 border-line bg-panel px-3.5 pt-3 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-ink-2 shadow-[0_1px_0_rgb(0_0_0/0.03)]">
          {text.data.text.slice(0, 900)}
        </div>
      ) : (
        <div className="flex size-full items-center justify-center">
          <span className="rounded-md px-2.5 py-1.5 text-[13px] font-bold tracking-wide text-white" style={{ backgroundColor: type.hex }}>
            {type.label}
          </span>
        </div>
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-panel-2 to-transparent" />
      <span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel/95 px-2 py-1 text-[12px] font-medium opacity-0 shadow-pop transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        <Maximize2 className="size-3.5" />
        Åpne
      </span>
    </button>
  );
}

/** Panelet til høyre i utforskeren: hva dokumentet er, hva AI fant, og mappene det ligger i. */
export function DocumentInspector({ row, onClose, onOpen, className }: { row: DocumentRow; onClose: () => void; onOpen: () => void; className?: string }) {
  const { orgId, canEdit } = useOrg();
  const call = useOrgApi();
  const toast = useToast();
  const panel = useAgentPanel();
  const { confirm, dialog } = useConfirm();
  const [edit, setEdit] = useState(false);
  const [share, setShare] = useState(false);
  const detail = useOrgQuery<Document>(`/documents/${row.id}`, {
    refetchInterval: (q) => {
      const d = q.state.data as Document | undefined;
      return d && (d.status === "processing" || d.ai === "queued" || d.ai === "processing") ? 2500 : false;
    },
  });
  const doc = detail.data?.id === row.id ? detail.data : null;
  const type = fileTypeOf(row.filename, row.mime);
  const fileUrl = `/api/orgs/${orgId}/documents/${row.id}/file`;

  const remove = async () => {
    if (!(await confirm({ title: "Slette dokumentet?", message: `«${row.title}» og teksten AI har hentet ut, slettes for godt.`, confirm: "Slett", danger: true }))) return;
    await call(`/documents/${row.id}`, { method: "DELETE" });
    toast("Dokumentet er slettet");
    onClose();
  };

  return (
    <div className={cn("flex min-h-0 flex-col bg-panel", className)}>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-bold tracking-wide text-white" style={{ backgroundColor: type.hex }}>
          {type.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{DOCUMENT_KINDS[row.kind]}</span>
        <IconButton label="Lukk" onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <Peek orgId={orgId} row={row} onOpen={onOpen} />
        <h2 className="mt-3.5 text-[15.5px] leading-snug font-semibold break-words">{row.title}</h2>
        <p className="mt-0.5 truncate text-[12px] text-muted" title={row.filename}>
          {row.filename}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <Button size="sm" variant="primary" className="flex-1" icon={<Maximize2 className="size-3.5" />} onClick={onOpen}>
            Åpne
          </Button>
          <a href={`${fileUrl}?download=1`} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-panel px-2.5 text-[13px] font-medium hover:bg-panel-2">
            <Download className="size-3.5" />
            Last ned
          </a>
          {doc && (
            <IconButton label={doc.share_mode && doc.share_mode !== "off" ? "Delt" : "Del"} size="sm" active={Boolean(doc.share_mode && doc.share_mode !== "off")} onClick={() => setShare(true)}>
              <Share2 className="size-4" />
            </IconButton>
          )}
          {canEdit && doc && (
            <Menu trigger={() => <IconButton label="Mer" size="sm"><Ellipsis className="size-4" /></IconButton>}>
              {(close) => (
                <>
                  <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setEdit(true))}>
                    Rediger tittel, type og sted
                  </MenuItem>
                  <MenuItem
                    icon={<RefreshCw className="size-4" />}
                    onClick={async () => {
                      close();
                      await call(`/documents/${row.id}/reprocess`, { method: "POST" });
                      toast("Filen leses på nytt fra start");
                    }}
                  >
                    Hent ut teksten på nytt
                  </MenuItem>
                  <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), void remove())}>
                    Slett
                  </MenuItem>
                </>
              )}
            </Menu>
          )}
        </div>

        <div className="mt-5">
          {doc ? (
            <DocumentAiCard
              doc={doc}
              onAsk={(text) => panel.ask(text)}
            />
          ) : (
            <div className="h-24 animate-pulse rounded-xl bg-panel-2" />
          )}
        </div>

        <section className="mt-5">
          <h3 className="mb-1.5 text-[11.5px] font-semibold tracking-wide text-muted uppercase">Mapper</h3>
          <DocumentTagEditor docId={row.id} tagIds={doc?.tag_ids ?? row.tag_ids} />
        </section>

        {doc && (
          <section className="mt-5">
            <h3 className="mb-2 text-[11.5px] font-semibold tracking-wide text-muted uppercase">Detaljer</h3>
            <KeyValues items={[...detailItems(orgId, doc), ...(row.uploaded_by_name ? ([["Av", row.supplier_name ? `${row.uploaded_by_name} (${row.supplier_name})` : row.uploaded_by_name]] as [string, string][]) : [])]} />
          </section>
        )}
      </div>
      {doc && <DocumentEditModal open={edit} onClose={() => setEdit(false)} doc={doc} />}
      {share && doc && <DocumentShareModal doc={doc} onClose={() => setShare(false)} />}
      {dialog}
    </div>
  );
}
