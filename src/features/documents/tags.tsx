import { useEffect, useMemo, useRef, useState } from "react";
import { Check, FolderPlus, Minus, Plus, Sparkles, Trash2, X } from "lucide-react";
import { TAG_COLORS, type DocumentTag, type TagColor } from "@shared/types";
import { Button, Checkbox, Field, Input, Menu, MenuItem, Modal, Textarea, cn, useConfirm, useToast } from "@/components/ui";
import { useOrg, useOrgApi } from "@/lib/app";
import { tagHex, tagSoft, useDocumentTags } from "./model";

export function TagDot({ color, className }: { color: TagColor | string; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", className)} style={{ backgroundColor: tagHex(color) }} />;
}

export function TagChip({ tag, onRemove, onClick, size = "md", className }: { tag: Pick<DocumentTag, "name" | "color">; onRemove?: () => void; onClick?: () => void; size?: "sm" | "md"; className?: string }) {
  const Comp = onClick ? "button" : "span";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      style={tagSoft(tag.color, 13)}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full font-medium text-ink-2",
        size === "sm" ? "h-5 px-1.5 text-[11.5px]" : "h-6 px-2 text-[12.5px]",
        onClick && "hover:text-ink",
        className,
      )}
    >
      <TagDot color={tag.color} className={size === "sm" ? "size-1.5" : undefined} />
      <span className="truncate">{tag.name}</span>
      {onRemove && (
        <span
          role="button"
          tabIndex={0}
          aria-label={`Ta ut av ${tag.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onRemove();
            }
          }}
          className="-mr-0.5 rounded-full p-0.5 text-muted hover:bg-black/10 hover:text-ink"
        >
          <X className="size-3" />
        </span>
      )}
    </Comp>
  );
}

/** Mapper som er valgt for ett eller flere dokumenter */
export type TagState = "on" | "off" | "some";

/**
 * Liste med mapper å krysse av, med søk og «Lag mappen …».
 * Brukes i inspektøren, i massehandlinger og ved opplasting.
 */
export function TagPicker({
  tags,
  stateOf,
  onToggle,
  onCreate,
  autoFocus = true,
  emptyHint,
}: {
  tags: DocumentTag[];
  stateOf: (tagId: string) => TagState;
  onToggle: (tag: DocumentTag, on: boolean) => void | Promise<void>;
  onCreate?: (name: string) => void | Promise<void>;
  autoFocus?: boolean;
  emptyHint?: string;
}) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const needle = q.trim().toLocaleLowerCase("nb");
  const shown = needle ? tags.filter((t) => t.name.toLocaleLowerCase("nb").includes(needle)) : tags;
  const exact = tags.some((t) => t.name.toLocaleLowerCase("nb") === needle);
  const create = async () => {
    if (!onCreate || !q.trim() || exact) return;
    setBusy(true);
    try {
      await onCreate(q.trim());
      setQ("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="w-64">
      <div className="p-1">
        <Input
          ref={ref}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (shown.length === 1 && needle) void onToggle(shown[0]!, stateOf(shown[0]!.id) !== "on");
              else void create();
            }
          }}
          placeholder={onCreate ? "Søk eller lag ny mappe" : "Søk i mappene"}
          className="h-8 text-[13px]"
        />
      </div>
      <div className="max-h-64 overflow-y-auto">
        {shown.map((tag) => {
          const state = stateOf(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              onClick={() => void onToggle(tag, state !== "on")}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] hover:bg-panel-2"
            >
              <span className={cn("flex size-4 shrink-0 items-center justify-center rounded border", state === "off" ? "border-line-strong" : "border-transparent bg-accent text-accent-ink")}>
                {state === "on" && <Check className="size-3" />}
                {state === "some" && <Minus className="size-3" />}
              </span>
              <TagDot color={tag.color} />
              <span className="min-w-0 flex-1 truncate">{tag.name}</span>
            </button>
          );
        })}
        {shown.length === 0 && !q.trim() && <p className="px-2.5 py-2 text-[12.5px] text-muted">{emptyHint ?? "Ingen mapper ennå. Skriv et navn for å lage den første."}</p>}
        {onCreate && q.trim() && !exact && (
          <button type="button" disabled={busy} onClick={() => void create()} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] text-accent hover:bg-panel-2 disabled:opacity-50">
            <Plus className="size-4" />
            <span className="min-w-0 flex-1 truncate">Lag mappen «{q.trim()}»</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function ColorSwatches({ value, onChange }: { value: TagColor; onChange: (c: TagColor) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Farge">
      {(Object.keys(TAG_COLORS) as TagColor[]).map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={TAG_COLORS[c].label}
          title={TAG_COLORS[c].label}
          onClick={() => onChange(c)}
          className={cn("flex size-7 items-center justify-center rounded-full border-2 transition-transform hover:scale-110", value === c ? "border-ink" : "border-transparent")}
        >
          <span className="size-4.5 rounded-full" style={{ backgroundColor: tagHex(c) }} />
        </button>
      ))}
    </div>
  );
}

/** Ny mappe eller endre en mappe. Etter at en ny mappe er laget, kan AI finne dokumentene som hører hjemme der. */
export function TagFormModal({
  open,
  onClose,
  tag,
  onSaved,
  onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  tag?: DocumentTag | null;
  onSaved?: (tag: DocumentTag, created: boolean) => void;
  onDeleted?: () => void;
}) {
  const call = useOrgApi();
  const toast = useToast();
  const { limited } = useOrg();
  const { confirm, dialog } = useConfirm();
  const [name, setName] = useState("");
  const [color, setColor] = useState<TagColor>("blue");
  const [description, setDescription] = useState("");
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(tag?.name ?? "");
    setColor(tag?.color ?? (["blue", "green", "orange", "violet", "teal", "pink", "red", "amber"][Math.floor(Math.random() * 8)] as TagColor));
    setDescription(tag?.description ?? "");
    setAuto(tag ? tag.auto : true);
    setError(null);
  }, [open, tag]);

  const save = async () => {
    if (!name.trim()) {
      setError("Gi mappen et navn");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = { name: name.trim(), color, description, auto };
      const saved = tag
        ? await call<DocumentTag>(`/document-tags/${tag.id}`, { method: "PATCH", body })
        : await call<DocumentTag>(`/document-tags`, { body });
      onSaved?.(saved, !tag);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kunne ikke lagre mappen");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!tag) return;
    const ok = await confirm({
      title: `Slette mappen «${tag.name}»?`,
      message: "Dokumentene blir liggende. Bare mappen og sorteringen forsvinner.",
      confirm: "Slett mappen",
      danger: true,
    });
    if (!ok) return;
    await call(`/document-tags/${tag.id}`, { method: "DELETE" });
    toast(`Mappen «${tag.name}» er slettet`);
    onDeleted?.();
    onClose();
  };

  const suggestions = useMemo(() => ["Brannsikkerhet", "Ventilasjon", "Garantier og avtaler", "Tegninger", "Heis", "Elektro"], []);

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={tag ? "Endre mappe" : "Ny mappe"}
        footer={
          <>
            {tag && !limited && (
              <Button variant="ghost" className="mr-auto text-bad" icon={<Trash2 className="size-4" />} onClick={() => void remove()}>
                Slett
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Avbryt
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void save()}>
              {tag ? "Lagre" : "Lag mappen"}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="Navn" error={error}>
            <div className="flex items-center gap-2">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg" style={tagSoft(color, 18)}>
                <TagDot color={color} className="size-3" />
              </span>
              <Input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="F.eks. Brannsikkerhet" />
            </div>
          </Field>
          {!tag && !name && (
            <div className="-mt-2 flex flex-wrap gap-1.5">
              {suggestions.map((s) => (
                <button key={s} type="button" onClick={() => setName(s)} className="rounded-full border border-line px-2.5 py-0.5 text-[12.5px] text-ink-2 hover:border-line-strong hover:bg-panel-2">
                  {s}
                </button>
              ))}
            </div>
          )}
          <Field label="Farge">
            <ColorSwatches value={color} onChange={setColor} />
          </Field>
          <Field label="Hva hører hjemme her?" hint="AI bruker beskrivelsen når den sorterer dokumenter. Jo mer konkret, jo bedre.">
            <Textarea rows={2} value={description} maxLength={600} onChange={(e) => setDescription(e.target.value)} placeholder="F.eks. Brannalarm, sprinkler, nødlys, branntegninger og kontroller av brannteknisk utstyr" />
          </Field>
          <div className="rounded-xl border border-line bg-panel-2/50">
            <Checkbox
              checked={auto}
              onChange={setAuto}
              label={
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="size-3.5 text-accent" />
                  La AI sortere nye dokumenter hit
                </span>
              }
              description="Når AI leser et nytt dokument som passer beskrivelsen, havner det i mappen automatisk. Du kan alltid ta det ut igjen."
            />
          </div>
        </form>
      </Modal>
      {dialog}
    </>
  );
}

/** Mappene ett dokument ligger i, med «Legg i mappe». */
export function DocumentTagEditor({ docId, tagIds, className }: { docId: string; tagIds: string[]; className?: string }) {
  const { canEdit } = useOrg();
  const call = useOrgApi();
  const toast = useToast();
  const tags = useDocumentTags();
  const [local, setLocal] = useState(tagIds);
  const [newTag, setNewTag] = useState(false);
  const key = tagIds.join(",");
  useEffect(() => setLocal(key ? key.split(",") : []), [key, docId]);
  const all = tags.data ?? [];
  const byId = new Map(all.map((t) => [t.id, t]));
  const mine = local.map((id) => byId.get(id)).filter((t): t is DocumentTag => Boolean(t));

  const setOn = async (tag: DocumentTag, on: boolean) => {
    setLocal((cur) => (on ? [...new Set([...cur, tag.id])] : cur.filter((id) => id !== tag.id)));
    try {
      await call(`/document-tags/${tag.id}/documents`, { body: { document_ids: [docId], remove: !on } });
    } catch (err) {
      setLocal(tagIds);
      toast(err instanceof Error ? err.message : "Kunne ikke endre mappen", "bad");
    }
  };

  const create = async (name: string) => {
    try {
      const tag = await call<DocumentTag>("/document-tags", { body: { name } }, false);
      await setOn(tag, true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke lage mappen", "bad");
    }
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {mine.map((tag) => (
        <TagChip key={tag.id} tag={tag} onRemove={canEdit ? () => void setOn(tag, false) : undefined} />
      ))}
      {mine.length === 0 && !canEdit && <span className="text-[13px] text-muted">Ikke i noen mappe.</span>}
      {canEdit && (
        <Menu
          align="start"
          trigger={() => (
            <button type="button" className="inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-line-strong px-2 text-[12.5px] text-muted hover:border-accent hover:text-ink">
              <Plus className="size-3" />
              {mine.length ? "Mappe" : "Legg i mappe"}
            </button>
          )}
        >
          {() => (
            <>
              <TagPicker tags={all} stateOf={(id) => (local.includes(id) ? "on" : "off")} onToggle={setOn} onCreate={create} />
              <div className="mt-1 border-t border-line pt-1">
                <MenuItem icon={<FolderPlus className="size-4" />} onClick={() => setNewTag(true)}>
                  Ny mappe med beskrivelse …
                </MenuItem>
              </div>
            </>
          )}
        </Menu>
      )}
      <TagFormModal open={newTag} onClose={() => setNewTag(false)} onSaved={(tag) => void setOn(tag, true)} />
    </div>
  );
}
