import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, LoaderCircle, Sparkles } from "lucide-react";
import type { DocumentRow, DocumentTag, TagDocumentSuggestion, TagSuggestion } from "@shared/types";
import { api } from "@/lib/api";
import { useOrg, useOrgApi } from "@/lib/app";
import { Button, Input, Modal, cn, useToast } from "@/components/ui";
import { TagDot } from "./tags";
import { countLabel, tagSoft } from "./model";

function Thinking({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
      <span className="relative flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
        <Sparkles className="size-5 animate-pulse" />
        <LoaderCircle className="absolute inset-0 m-auto size-12 animate-spin text-accent/30" strokeWidth={1} />
      </span>
      <p className="max-w-sm text-[13.5px] text-ink-2">{text}</p>
    </div>
  );
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "AI svarte ikke. Prøv igjen.";
}

interface Draft extends TagSuggestion {
  key: number;
  on: boolean;
  open: boolean;
}

/** AI ser på alle dokumentene og foreslår mapper. Brukeren velger hvilke som skal lages. */
export function SuggestFoldersModal({ open, onClose, rows, onCreated }: { open: boolean; onClose: () => void; rows: DocumentRow[]; onCreated?: (tags: DocumentTag[]) => void }) {
  const { orgId } = useOrg();
  const call = useOrgApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const run = useRef(0);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  const load = () => {
    const mine = ++run.current;
    setDrafts(null);
    setError(null);
    api<TagSuggestion[]>(`/orgs/${orgId}/document-tags/suggest`, { method: "POST" })
      .then((res) => {
        if (run.current === mine) setDrafts(res.map((s, i) => ({ ...s, key: i, on: true, open: false })));
      })
      .catch((err) => {
        if (run.current === mine) setError(errorText(err));
      });
  };

  useEffect(() => {
    if (open) load();
    else run.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const patch = (key: number, p: Partial<Draft>) => setDrafts((cur) => cur?.map((d) => (d.key === key ? { ...d, ...p } : d)) ?? null);
  const chosen = drafts?.filter((d) => d.on && d.name.trim()) ?? [];

  const create = async () => {
    setSaving(true);
    const made: DocumentTag[] = [];
    try {
      for (const d of chosen) {
        const tag = await call<DocumentTag>("/document-tags", { body: { name: d.name.trim(), color: d.color, description: d.description, auto: true } }, false);
        if (d.document_ids.length) await call(`/document-tags/${tag.id}/documents`, { body: { document_ids: d.document_ids } }, false);
        made.push(tag);
      }
      toast(made.length === 1 ? `Mappen «${made[0]!.name}» er laget` : `${made.length} mapper er laget og fylt`, "ok");
      onCreated?.(made);
      onClose();
    } catch (err) {
      toast(errorText(err), "bad");
      if (made.length) onCreated?.(made);
    } finally {
      setSaving(false);
      void qc.invalidateQueries({ queryKey: ["org", orgId] });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={
        <span className="inline-flex items-center gap-2">
          <Sparkles className="size-4 text-accent" />
          Mapper foreslått av AI
        </span>
      }
      footer={
        drafts && drafts.length > 0 ? (
          <>
            <span className="mr-auto self-center text-[12.5px] text-muted">Du kan endre navnene. Mappene sorterer nye dokumenter selv.</span>
            <Button variant="ghost" onClick={onClose}>
              Avbryt
            </Button>
            <Button variant="primary" loading={saving} disabled={chosen.length === 0} onClick={() => void create()}>
              {chosen.length === 1 ? "Lag mappen" : `Lag ${chosen.length} mapper`}
            </Button>
          </>
        ) : undefined
      }
    >
      {!drafts && !error && <Thinking text={`AI leser titlene og sammendragene til ${countLabel(rows.length)} og finner en ryddig inndeling …`} />}
      {error && (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="text-[13.5px] text-bad">{error}</p>
          <Button onClick={load}>Prøv igjen</Button>
        </div>
      )}
      {drafts && drafts.length === 0 && <p className="py-10 text-center text-[13.5px] text-muted">AI fant ingen nye mapper som gir mening nå. Prøv igjen når det er flere dokumenter.</p>}
      {drafts && drafts.length > 0 && (
        <div className="flex flex-col gap-2">
          {drafts.map((d) => (
            <div key={d.key} className={cn("rounded-xl border transition-colors", d.on ? "border-line-strong bg-panel" : "border-line bg-panel-2/40 opacity-60")}>
              <div className="flex items-start gap-3 p-3">
                <input type="checkbox" className="mt-2.5 size-4 accent-[var(--accent)]" checked={d.on} onChange={(e) => patch(d.key, { on: e.target.checked })} aria-label={`Lag ${d.name}`} />
                <span className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-lg" style={tagSoft(d.color, 18)}>
                  <TagDot color={d.color} className="size-2.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <Input value={d.name} onChange={(e) => patch(d.key, { name: e.target.value })} className="h-8 border-transparent bg-transparent px-1 text-[14px] font-semibold hover:border-line focus:bg-panel" />
                  {d.description && <p className="mt-0.5 px-1 text-[12.5px] text-muted">{d.description}</p>}
                  <button type="button" onClick={() => patch(d.key, { open: !d.open })} className="mt-1.5 inline-flex items-center gap-1 px-1 text-[12.5px] font-medium text-ink-2 hover:text-ink">
                    {d.open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                    {countLabel(d.document_ids.length)}
                  </button>
                  {d.open && (
                    <ul className="mt-1 flex flex-col gap-0.5 px-1">
                      {d.document_ids.map((id) => (
                        <li key={id} className="flex items-center gap-2 text-[12.5px]">
                          <input
                            type="checkbox"
                            className="size-3.5 accent-[var(--accent)]"
                            checked
                            onChange={() => patch(d.key, { document_ids: d.document_ids.filter((x) => x !== id) })}
                            aria-label="Ta med"
                          />
                          <span className="truncate text-ink-2">{byId.get(id)?.title ?? id}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

/** AI leter etter dokumenter som hører hjemme i mappen. Brukeren krysser av før noe flyttes. */
export function SuggestDocumentsModal({ open, onClose, tag, rows }: { open: boolean; onClose: () => void; tag: DocumentTag | null; rows: DocumentRow[] }) {
  const { orgId } = useOrg();
  const call = useOrgApi();
  const toast = useToast();
  const [hits, setHits] = useState<TagDocumentSuggestion[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const run = useRef(0);
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const candidates = tag ? rows.filter((r) => !r.tag_ids.includes(tag.id) && r.ai !== "model").length : 0;

  const load = () => {
    if (!tag) return;
    const mine = ++run.current;
    setHits(null);
    setError(null);
    api<TagDocumentSuggestion[]>(`/orgs/${orgId}/document-tags/${tag.id}/suggest`, { method: "POST" })
      .then((res) => {
        if (run.current !== mine) return;
        setHits(res);
        setPicked(new Set(res.map((h) => h.document_id)));
      })
      .catch((err) => {
        if (run.current === mine) setError(errorText(err));
      });
  };

  useEffect(() => {
    if (open && tag) load();
    else run.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tag?.id]);

  const save = async () => {
    if (!tag || picked.size === 0) return;
    setSaving(true);
    try {
      await call(`/document-tags/${tag.id}/documents`, { body: { document_ids: [...picked] } });
      toast(`La ${countLabel(picked.size)} i «${tag.name}»`, "ok");
      onClose();
    } catch (err) {
      toast(errorText(err), "bad");
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <Sparkles className="size-4 shrink-0 text-accent" />
          <span className="truncate">Dokumenter som passer i «{tag?.name}»</span>
        </span>
      }
      footer={
        hits && hits.length > 0 ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Avbryt
            </Button>
            <Button variant="primary" loading={saving} disabled={picked.size === 0} onClick={() => void save()}>
              Legg {picked.size} i mappen
            </Button>
          </>
        ) : hits ? (
          <Button onClick={onClose}>Lukk</Button>
        ) : undefined
      }
    >
      {!hits && !error && <Thinking text={`AI går gjennom ${countLabel(candidates)} og ser hvilke som hører hjemme i «${tag?.name ?? ""}» …`} />}
      {error && (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="text-[13.5px] text-bad">{error}</p>
          <Button onClick={load}>Prøv igjen</Button>
        </div>
      )}
      {hits && hits.length === 0 && (
        <p className="py-10 text-center text-[13.5px] text-muted">
          AI fant ingen flere dokumenter som passer. {tag?.description ? "" : "Gi mappen en beskrivelse, så blir det lettere å finne treff."}
        </p>
      )}
      {hits && hits.length > 0 && (
        <div className="flex flex-col">
          <p className="mb-2 text-[13px] text-muted">Kryss av for dem du vil legge i mappen. Ingenting flyttes – dokumentene blir også liggende der de er.</p>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {hits.map((h) => {
              const row = byId.get(h.document_id);
              return (
                <li key={h.document_id}>
                  <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-panel-2/60">
                    <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={picked.has(h.document_id)} onChange={() => toggle(h.document_id)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium">{row?.title ?? h.document_id}</span>
                      {h.reason && <span className="block text-[12.5px] text-muted">{h.reason}</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Modal>
  );
}
