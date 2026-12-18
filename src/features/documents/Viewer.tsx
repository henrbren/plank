import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { ChevronLeft, ChevronRight, Crosshair, Download, FileText, FolderOpen, Info, PanelLeft, Share2, Sparkles, X } from "lucide-react";
import type { Document, DocumentPoint, DocumentRow } from "@shared/types";
import { useOrgQuery, useSetFocus } from "@/lib/app";
import { formatDate } from "@/lib/format";
import { Button, ButtonLink, IconButton, cn } from "@/components/ui";
import { AiWorking, Markdown } from "@/features/chat/transcript";
import { DocumentShareModal } from "@/features/share/DocumentShare";
import { DocumentRail } from "./DocumentRail";
import { AiStateIcon } from "./ai";
import { aiBusy, fileTypeOf, previewOf } from "./model";
import { findQuoteRange, onPoint, plainQuote, takePendingPoint } from "./point";

/** Holder forrige fil synlig til den neste er lastet, så byttet ikke blinker hvitt. */
export function HeldPreview({ url, title, mode }: { url: string; title: string; mode: "frame" | "image" }) {
  const urlRef = useRef(url);
  urlRef.current = url;
  const loaded = useRef(new Set<string>());
  const [slotA, setSlotA] = useState(url);
  const [slotB, setSlotB] = useState<string | null>(null);
  const [showB, setShowB] = useState(false);
  const [painted, setPainted] = useState(false);
  const visible = showB && slotB ? slotB : slotA;

  useEffect(() => {
    if (url === visible) return;
    const ready = loaded.current.has(url);
    if (!showB && slotB === url && ready) {
      setShowB(true);
      setPainted(true);
      return;
    }
    if (showB && slotA === url && ready) {
      setShowB(false);
      setPainted(true);
      return;
    }
    if (!showB && slotB !== url) setSlotB(url);
    else if (showB && slotA !== url) setSlotA(url);
  }, [url, visible, showB, slotA, slotB]);

  useEffect(() => {
    if (url === visible) return;
    const t = window.setTimeout(() => {
      if (urlRef.current !== url) return;
      if (slotB === url) setShowB(true);
      else if (slotA === url) setShowB(false);
      setPainted(true);
    }, 2500);
    return () => window.clearTimeout(t);
  }, [url, visible, slotA, slotB]);

  const reveal = (event: SyntheticEvent<HTMLIFrameElement | HTMLImageElement>) => {
    const got = event.currentTarget.dataset.url;
    if (got) loaded.current.add(got);
    if (!got || got !== urlRef.current) return;
    setShowB(event.currentTarget.dataset.slot === "b");
    setPainted(true);
  };

  const hidden = "pointer-events-none opacity-0";
  const frame = "absolute inset-0 h-full w-full border-0 bg-white";
  return (
    <>
      {!painted && <div className="absolute inset-0 z-10 flex items-center justify-center text-[13.5px] text-muted">Åpner dokumentet …</div>}
      {url !== visible && <div className="absolute inset-x-0 top-0 z-20 h-0.5 animate-pulse bg-accent" />}
      {mode === "image" ? (
        <>
          <img src={slotA} alt="" data-slot="a" data-url={slotA} onLoad={reveal} className={`absolute inset-0 m-auto max-h-full max-w-full p-4 ${showB ? hidden : ""}`} />
          {slotB && <img src={slotB} alt={title} data-slot="b" data-url={slotB} onLoad={reveal} className={`absolute inset-0 m-auto max-h-full max-w-full p-4 ${showB ? "" : hidden}`} />}
        </>
      ) : (
        <>
          <iframe src={slotA} title={title} data-slot="a" data-url={slotA} onLoad={reveal} className={`${frame} ${showB ? hidden : ""}`} />
          {slotB && <iframe src={slotB} title={title} data-slot="b" data-url={slotB} onLoad={reveal} className={`${frame} ${showB ? "" : hidden}`} />}
        </>
      )}
    </>
  );
}

/** Teksten AI har hentet ut, som lesbar side. Gjør Word, Excel og markdown lesbare uten nedlasting. */
export function TextPane({
  orgId,
  doc,
  mark,
}: {
  orgId: string;
  doc: Pick<DocumentRow, "id" | "status" | "ai" | "text_chars">;
  /** Utdraget agenten peker på. Markeres og rulles fram. */
  mark?: { quote: string; nonce: number } | null;
}) {
  const text = useOrgQuery<{ text: string; total_chars: number; has_more: boolean }>(doc.status === "ready" || doc.text_chars ? `/documents/${doc.id}/text` : null, { staleTime: 60_000 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const loaded = Boolean(text.data?.text);

  useEffect(() => {
    const highlights = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
    const Highlight = (globalThis as unknown as { Highlight?: new (r: Range) => unknown }).Highlight;
    highlights?.delete("plank-point");
    if (!mark || !loaded || !articleRef.current || !scrollRef.current) return;
    const range = findQuoteRange(articleRef.current, mark.quote);
    if (!range) return;
    if (highlights && Highlight) highlights.set("plank-point", new Highlight(range));
    else {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    const el = scrollRef.current;
    const target = () => el.scrollTop + range.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 3;
    // Myk rulling kan bli avbrutt av at svaret i panelet endrer layouten. Da hopper vi direkte.
    const frame = requestAnimationFrame(() => el.scrollTo({ top: target(), behavior: "smooth" }));
    const settle = window.setTimeout(() => {
      if (Math.abs(target() - el.scrollTop) > 40) el.scrollTo({ top: target() });
    }, 700);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      highlights?.delete("plank-point");
    };
  }, [mark?.nonce, mark?.quote, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={scrollRef} className="absolute inset-0 overflow-auto bg-panel-2">
      <article ref={articleRef} className="mx-3 my-4 max-w-3xl rounded-xl border border-line bg-panel px-5 py-5 shadow-[0_1px_0_rgb(0_0_0/0.02)] sm:mx-auto sm:my-6 sm:px-10 sm:py-9">
        {aiBusy(doc.ai) ? (
          <>
            <AiWorking label="AI leser dokumentet" />
            <p className="mt-1 text-[13px] text-muted">Teksten vises her når den er klar.</p>
          </>
        ) : text.isLoading ? (
          <p className="text-[13.5px] text-muted">Henter teksten …</p>
        ) : text.data?.text ? (
          <>
            <Markdown text={text.data.text} orgId={orgId} />
            {text.data.has_more && <p className="mt-6 border-t border-line pt-3 text-[12.5px] text-muted">Teksten er lang og vises ikke i sin helhet. Last ned filen for resten.</p>}
          </>
        ) : (
          <p className="text-[13.5px] text-muted">Det er ikke hentet ut tekst fra denne filen.</p>
        )}
      </article>
    </div>
  );
}

type Mode = "original" | "text";

/**
 * Fullskjerm-visning av dokumentene i gjeldende utvalg: liste, forhåndsvisning og «Om dokumentet».
 * Piltastene blar, Esc lukker.
 */
export function DocumentViewer({
  orgId,
  rows,
  activeId,
  onActive,
  onClose,
  title,
  archiveHref,
}: {
  orgId: string;
  rows: DocumentRow[];
  activeId: string;
  onActive: (id: string) => void;
  onClose: () => void;
  title: string;
  /** Vises når visningen er åpnet utenfor arkivet */
  archiveHref?: string;
}) {
  const [about, setAbout] = useState(false);
  const [share, setShare] = useState(false);
  const [list, setList] = useState(() => (typeof window !== "undefined" ? window.innerWidth >= 1024 : true));
  const [mode, setMode] = useState<Mode | null>(null);
  const [point, setPoint] = useState<(DocumentPoint & { nonce: number }) | null>(null);
  const [page, setPage] = useState<{ doc: string; n: number; nonce: number } | null>(null);
  const [askFocus, setAskFocus] = useState(0);
  const pointNonce = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const previewArmed = useRef(false);
  const idx = rows.findIndex((r) => r.id === activeId);
  const active = idx >= 0 ? rows[idx]! : null;

  const detail = useOrgQuery<Document>(`/documents/${activeId}`, {
    refetchInterval: (q) => {
      const d = q.state.data as Document | undefined;
      return d && (d.status === "processing" || d.ai === "queued" || d.ai === "processing") ? 2500 : false;
    },
  });
  const doc = detail.data?.id === activeId ? detail.data : null;
  const base = active ?? doc;
  // Visningen kan ligge over arkivet, et sted eller BIM. Bare filen som er åpen har fokus.
  useSetFocus("document", activeId, base?.title);
  const preview = base ? previewOf(base) : null;
  const hasText = Boolean(base?.text_chars) || base?.status === "ready";
  // Ren tekst leses best som formatert tekst; originalen er et klikk unna
  const preferred: Mode = mode ?? (preview === "text" && hasText ? "text" : "original");
  const effective: Mode = preferred === "text" && hasText ? "text" : preview ? "original" : "text";

  const pointHere = point?.document_id === activeId ? point : null;
  const pageHere = page?.doc === activeId ? page : null;

  const applyPoint = (p: DocumentPoint) => {
    const nonce = ++pointNonce.current;
    setPoint({ ...p, nonce });
    if (p.page) setPage({ doc: p.document_id, n: p.page, nonce });
  };

  useEffect(() => {
    setMode(null);
    const waiting = takePendingPoint(activeId);
    if (waiting) applyPoint(waiting);
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // PDF med side blar i originalen. Ellers markeres utdraget i teksten.
  useEffect(() => {
    if (!pointHere) return;
    if (preview === "pdf" && pointHere.page) setMode("original");
    else if (hasText) setMode("text");
  }, [pointHere?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() =>
    onPoint((p) => {
      if (p.document_id !== activeId && !rows.some((r) => r.id === p.document_id)) return false;
      if (p.document_id !== activeId) onActive(p.document_id);
      applyPoint(p);
      if (window.innerWidth < 768) setAbout(false);
      return true;
    }),
  );

  useEffect(() => {
    sectionRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    const listEl = listRef.current;
    const el = listEl?.querySelector(`[data-doc="${activeId}"]`);
    if (!(listEl && el instanceof HTMLElement)) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < listEl.scrollTop) listEl.scrollTop = top;
    else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = bottom - listEl.clientHeight;
  }, [activeId, list]);

  const go = (delta: number) => {
    const next = rows[idx + delta];
    if (next) onActive(next.id);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]:not([data-viewer])')) return;
      if (event.key === "Escape") {
        if (about && !window.matchMedia("(min-width: 1280px)").matches) setAbout(false);
        else onClose();
      } else if (event.key === "ArrowDown" || event.key === "ArrowRight" || event.key === "j") {
        event.preventDefault();
        go(1);
      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft" || event.key === "k") {
        event.preventDefault();
        go(-1);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const fileUrl = `/api/orgs/${orgId}/documents/${activeId}/file`;
  const frameUrl = pageHere ? `${fileUrl}#page=${pageHere.n}` : fileUrl;
  const modelUrl = `/o/${orgId}/models/${activeId}`;
  const type = base ? fileTypeOf(base.filename, base.mime) : null;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      data-viewer
      className="fixed inset-0 z-[45] flex flex-col bg-bg text-ink outline-none"
      role="dialog"
      aria-modal="true"
      aria-label={base?.title ?? title}
      onFocusCapture={(event) => {
        if (!previewArmed.current && event.target instanceof HTMLIFrameElement) sectionRef.current?.focus();
      }}
    >
      <header className="flex items-center gap-2 border-b border-line bg-panel px-2.5 py-2">
        <IconButton label="Lukk (Esc)" onClick={onClose}>
          <X className="size-4.5" />
        </IconButton>
        <IconButton label={list ? "Skjul listen" : "Vis listen"} active={list} className="hidden md:inline-flex" onClick={() => setList((v) => !v)}>
          <PanelLeft className="size-4" />
        </IconButton>
        <div className="flex items-center">
          <IconButton label="Forrige" disabled={idx <= 0} onClick={() => go(-1)}>
            <ChevronLeft className="size-4.5" />
          </IconButton>
          <span className="min-w-14 text-center text-[12px] text-muted tabular-nums">{idx >= 0 ? `${idx + 1} av ${rows.length}` : ""}</span>
          <IconButton label="Neste" disabled={idx < 0 || idx >= rows.length - 1} onClick={() => go(1)}>
            <ChevronRight className="size-4.5" />
          </IconButton>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
          {type && (
            <span className="hidden shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-bold tracking-wide text-white sm:inline" style={{ backgroundColor: type.hex }}>
              {type.label}
            </span>
          )}
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold">{base?.title ?? "Dokument"}</div>
            <div className="truncate text-[11.5px] text-muted">{title}</div>
          </div>
        </div>
        {preview && hasText && (
          <div className="hidden rounded-lg border border-line bg-panel-2 p-0.5 sm:flex" role="tablist" aria-label="Visning">
            {(["original", "text"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={effective === m}
                onClick={() => setMode(m)}
                className={cn("h-7 rounded-md px-2.5 text-[12.5px] font-medium", effective === m ? "bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-muted hover:text-ink")}
              >
                {m === "original" ? "Original" : "Tekst"}
              </button>
            ))}
          </div>
        )}
        <a href={`${fileUrl}?download=1`} className="hidden h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-panel px-2.5 text-[13px] font-medium hover:bg-panel-2 sm:inline-flex">
          <Download className="size-3.5" />
          Last ned
        </a>
        {doc && doc.kind !== "ifc" && (
          <Button size="sm" icon={<Share2 className="size-3.5" />} className="hidden sm:inline-flex" onClick={() => setShare(true)}>
            {doc.share_mode && doc.share_mode !== "off" ? "Delt" : "Del"}
          </Button>
        )}
        {archiveHref && (
          <ButtonLink to={archiveHref} size="sm" variant="ghost" icon={<FolderOpen className="size-3.5" />}>
            <span className="sm:hidden">Arkiv</span>
            <span className="hidden sm:inline">Åpne i arkivet</span>
          </ButtonLink>
        )}
        <Button
          size="sm"
          icon={<Sparkles className="size-3.5 text-accent" />}
          onClick={() => {
            setAbout(true);
            setAskFocus((n) => n + 1);
          }}
        >
          Spør
        </Button>
        <IconButton label="Om dokumentet" active={about} className="xl:hidden" onClick={() => setAbout((v) => !v)}>
          <Info className="size-4.5" />
        </IconButton>
      </header>
      <div className="relative flex min-h-0 flex-1">
        {list && (
          <div ref={listRef} className="hidden w-72 shrink-0 overflow-y-auto overscroll-contain border-r border-line bg-panel md:block">
            {rows.map((r) => {
              const t = fileTypeOf(r.filename, r.mime);
              return (
                <button
                  key={r.id}
                  type="button"
                  data-doc={r.id}
                  onClick={() => onActive(r.id)}
                  className={cn("flex w-full items-start gap-2.5 border-b border-line px-3 py-2.5 text-left", r.id === activeId ? "bg-panel-2" : "hover:bg-panel-2/60")}
                >
                  <span className="mt-0.5 w-8 shrink-0 rounded px-1 py-0.5 text-center text-[9.5px] font-bold text-white" style={{ backgroundColor: t.hex }}>
                    {t.label}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-[13px] leading-snug font-medium">{r.title}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-muted">
                      <AiStateIcon state={r.ai} className="size-3" />
                      <span className="truncate">{[r.building_name ?? r.property_name, formatDate(r.created_at)].filter(Boolean).join(" · ")}</span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="relative min-h-0 min-w-0 flex-1 bg-panel-2" onMouseDown={() => (previewArmed.current = true)}>
          {base?.kind === "ifc" ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-8 text-center text-[13.5px] text-muted">
              <span>IFC-modellen åpnes i BIM-viseren.</span>
              <ButtonLink to={modelUrl} variant="primary" size="sm">
                Åpne modellen
              </ButtonLink>
            </div>
          ) : effective === "original" && preview === "image" ? (
            <HeldPreview key="image" url={fileUrl} title={base?.title ?? ""} mode="image" />
          ) : effective === "original" && preview ? (
            <HeldPreview key={`frame:${pageHere?.nonce ?? 0}`} url={frameUrl} title={base?.title ?? ""} mode="frame" />
          ) : base && hasText ? (
            <TextPane
              orgId={orgId}
              doc={{ id: activeId, status: base.status, ai: active?.ai ?? doc?.ai ?? "done", text_chars: base.text_chars }}
              mark={pointHere ? { quote: pointHere.quote, nonce: pointHere.nonce } : null}
            />
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-8 text-center text-[13.5px] text-muted">
              <FileText className="size-8 text-line-strong" />
              <span>Filen kan ikke vises her{base?.ai === "todo" ? ", og AI har ikke lest den ennå" : ""}.</span>
              <a href={`${fileUrl}?download=1`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-panel px-3 text-[13px] font-medium text-ink hover:bg-panel-2">
                <Download className="size-3.5" />
                Last ned
              </a>
            </div>
          )}
          {pointHere && (
            <div className="absolute bottom-4 left-1/2 z-30 w-[min(92%,30rem)] -translate-x-1/2 rounded-xl border border-accent/40 bg-panel/95 p-3 shadow-pop backdrop-blur">
              <div className="flex items-start gap-2.5">
                <Crosshair className="mt-0.5 size-4 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-semibold text-accent">
                    {pointHere.page ? `Side ${pointHere.page}` : "Her i dokumentet"}
                    {pointHere.note && <span className="font-normal text-ink-2"> · {pointHere.note}</span>}
                  </div>
                  <p className="mt-0.5 line-clamp-3 text-[13px] leading-snug text-ink">«{plainQuote(pointHere.quote)}»</p>
                  {effective === "original" && hasText && (
                    <button type="button" onClick={() => setMode("text")} className="mt-1.5 text-[12.5px] font-medium text-ink-2 underline underline-offset-2 hover:text-ink">
                      Marker i teksten
                    </button>
                  )}
                  {effective === "text" && preview === "pdf" && pointHere.page && (
                    <button type="button" onClick={() => setMode("original")} className="mt-1.5 text-[12.5px] font-medium text-ink-2 underline underline-offset-2 hover:text-ink">
                      Vis side {pointHere.page} i originalen
                    </button>
                  )}
                </div>
                <IconButton label="Skjul" size="sm" onClick={() => setPoint(null)}>
                  <X className="size-3.5" />
                </IconButton>
              </div>
            </div>
          )}
        </div>
        <aside
          className={
            about
              ? "absolute inset-y-0 right-0 z-30 flex min-h-0 w-[min(100%,380px)] flex-col border-l border-line bg-panel shadow-pop md:static md:w-[340px] md:shrink-0 md:shadow-none xl:w-[360px]"
              : "hidden min-h-0 w-[360px] shrink-0 flex-col border-l border-line bg-panel xl:flex"
          }
        >
          <DocumentRail
            key={activeId}
            orgId={orgId}
            askFocus={askFocus}
            doc={doc}
            loading={!doc && (detail.isLoading || detail.isFetching)}
            error={!doc && detail.error ? (detail.error instanceof Error ? detail.error.message : "Kunne ikke hente opplysningene.") : null}
            onClose={() => setAbout(false)}
          />
        </aside>
      </div>
      {share && doc && <DocumentShareModal doc={doc} onClose={() => setShare(false)} />}
    </section>
  );
}
