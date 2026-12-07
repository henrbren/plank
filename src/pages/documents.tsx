import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Download, Ellipsis, FileText, Pencil, RefreshCw, Trash2 } from "lucide-react";
import type { Document } from "@shared/types";
import { useOrg, useOrgApi, useOrgQuery, useSetFocus } from "@/lib/app";
import { formatBytes } from "@/lib/format";
import { DocKindBadge } from "@/components/domain";
import { ErrorState, IconButton, KeyValues, Loading, Menu, MenuItem, PageHeader, cn, useConfirm, useToast } from "@/components/ui";
import { AiStateBadge, DocumentAiCard } from "@/features/documents/ai";
import { DocumentChat, detailItems } from "@/features/documents/DocumentRail";
import { DocumentEditModal } from "@/features/documents/EditModal";
import { DocumentExplorer } from "@/features/documents/Explorer";
import { DocumentTagEditor } from "@/features/documents/tags";
import { HeldPreview, TextPane } from "@/features/documents/Viewer";
import { previewOf } from "@/features/documents/model";

/** Dokumentarkivet: mapper, steder og typer til venstre, filene i midten og detaljer til høyre. */
export function DocumentsPage() {
  return <DocumentExplorer />;
}

/** Ett dokument på egen side, med forhåndsvisning, det AI fant og en egen samtale om dokumentet. */
export function DocumentPage() {
  const { id } = useParams();
  const { orgId, canEdit } = useOrg();
  const navigate = useNavigate();
  const call = useOrgApi();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const doc = useOrgQuery<Document>(`/documents/${id}`, {
    refetchInterval: (q) => {
      const d = q.state.data as Document | undefined;
      return d && (d.status === "processing" || d.ai === "queued" || d.ai === "processing") ? 2500 : false;
    },
  });
  useSetFocus("document", id, doc.data?.title);
  const [mode, setMode] = useState<"original" | "text" | null>(null);
  const [edit, setEdit] = useState(false);
  const [ask, setAsk] = useState<{ text: string; nonce: number } | null>(null);

  useEffect(() => {
    if (doc.data?.kind === "ifc") navigate(`/o/${orgId}/models/${id}`, { replace: true });
  }, [doc.data?.kind, id, orgId, navigate]);

  if (doc.isLoading) return <Loading />;
  if (doc.error) return <ErrorState error={doc.error} />;
  const d = doc.data!;
  const fileUrl = `/api/orgs/${orgId}/documents/${d.id}/file`;
  const preview = previewOf(d);
  const hasText = Boolean(d.text_chars) || d.status === "ready";
  const preferred = mode ?? (preview === "text" && hasText ? "text" : "original");
  const effective = preferred === "text" && hasText ? "text" : preview ? "original" : "text";
  const ai = d.ai ?? "done";

  const remove = async () => {
    if (!(await confirm({ title: "Slette dokumentet?", message: `«${d.title}» og teksten AI har hentet ut, slettes for godt.`, confirm: "Slett", danger: true }))) return;
    await call(`/documents/${d.id}`, { method: "DELETE" });
    toast("Dokumentet er slettet");
    navigate(`/o/${orgId}/documents`);
  };

  return (
    <div className="mx-auto max-w-7xl px-5 py-7 sm:px-8">
      <PageHeader
        crumbs={[
          { label: "Dokumenter", to: `/o/${orgId}/documents` },
          ...(d.building_id ? [{ label: d.building_name ?? "Bygg", to: `/o/${orgId}/documents?vis=building:${d.building_id}` }] : d.property_id ? [{ label: d.property_name ?? "Eiendom", to: `/o/${orgId}/documents?vis=property:${d.property_id}` }] : []),
        ]}
        icon={<FileText className="size-5" />}
        title={d.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <DocKindBadge kind={d.kind} />
            <AiStateBadge state={ai} />
            <span>
              {d.filename} · {formatBytes(d.size)}
            </span>
          </span>
        }
        actions={
          <>
            <a href={`${fileUrl}?download=1`} className="inline-flex h-8.5 items-center gap-2 rounded-lg border border-line-strong bg-panel px-3 text-[13.5px] font-medium hover:bg-panel-2">
              <Download className="size-4" />
              Last ned
            </a>
            {canEdit && (
              <Menu trigger={() => <IconButton label="Mer"><Ellipsis className="size-4" /></IconButton>}>
                {(close) => (
                  <>
                    <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setEdit(true))}>
                      Rediger tittel, type og sted
                    </MenuItem>
                    <MenuItem
                      icon={<RefreshCw className="size-4" />}
                      onClick={async () => {
                        close();
                        await call(`/documents/${d.id}/reprocess`, { method: "POST" });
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
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 @4xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {preview && hasText && (
            <div className="mb-3 inline-flex rounded-lg border border-line bg-panel-2 p-0.5" role="tablist" aria-label="Visning">
              {(["original", "text"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={effective === m}
                  onClick={() => setMode(m)}
                  className={cn("h-7 rounded-md px-3 text-[12.5px] font-medium", effective === m ? "bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-muted hover:text-ink")}
                >
                  {m === "original" ? "Original" : "Tekst"}
                </button>
              ))}
            </div>
          )}
          <div className="relative h-[75vh] min-h-[420px] overflow-hidden rounded-xl border border-line bg-panel-2">
            {effective === "original" && preview === "image" ? (
              <HeldPreview key="image" url={fileUrl} title={d.title} mode="image" />
            ) : effective === "original" && preview ? (
              <HeldPreview key="frame" url={fileUrl} title={d.title} mode="frame" />
            ) : hasText ? (
              <TextPane orgId={orgId} doc={{ id: d.id, status: d.status, ai, text_chars: d.text_chars }} />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-8 text-center text-[13.5px] text-muted">
                <FileText className="size-8 text-line-strong" />
                <span>Filen kan ikke vises her.</span>
                <a href={`${fileUrl}?download=1`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-panel px-3 text-[13px] font-medium text-ink hover:bg-panel-2">
                  <Download className="size-3.5" />
                  Last ned
                </a>
              </div>
            )}
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <DocumentAiCard doc={d} onAsk={(text) => setAsk({ text, nonce: Date.now() })} />
          <section>
            <h3 className="mb-1.5 text-[11.5px] font-semibold tracking-wide text-muted uppercase">Mapper</h3>
            <DocumentTagEditor docId={d.id} tagIds={d.tag_ids ?? []} />
          </section>
          <section>
            <h3 className="mb-2 text-[11.5px] font-semibold tracking-wide text-muted uppercase">Detaljer</h3>
            <KeyValues items={detailItems(orgId, d)} />
          </section>
          <DocumentChat orgId={orgId} docId={d.id} title={d.title} ask={ask} className="overflow-hidden rounded-xl border" />
        </div>
      </div>
      <DocumentEditModal open={edit} onClose={() => setEdit(false)} doc={d} />
      {dialog}
    </div>
  );
}
