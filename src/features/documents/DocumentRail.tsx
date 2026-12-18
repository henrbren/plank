import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUp, MessageSquare, Sparkles, Square, X } from "lucide-react";
import type { Agent, ChatEvent, Conversation, Document, FocusContext, StoredMessage } from "@shared/types";
import { DOCUMENT_KINDS } from "@shared/types";
import { api, ApiError, streamPost } from "@/lib/api";
import { useOrgQuery } from "@/lib/app";
import { formatBytes, formatDateTime } from "@/lib/format";
import { DocStatus } from "@/components/domain";
import { cn, IconButton, KeyValues } from "@/components/ui";
import { AssistantTurn, toItems, toolLabel, UserBubble, type Item, type Part } from "@/features/chat/transcript";
import { UpgradeCard } from "@/features/showcase/Upgrade";
import { useShowcase } from "@/features/showcase/useShowcase";
import { DocumentAiCard } from "./ai";
import { DocumentTagEditor } from "./tags";
import { showPoint } from "./point";

/** Samtaler her er egne, så de ikke bytter ut samtalen i agentpanelet. */
const threads = new Map<string, string>();

const WRITE_TOOLS = /^(create_|update_|save_|send_|delete_)|^capture_screen$/;

function threadKey(orgId: string, docId: string) {
  return `${orgId}:${docId}`;
}

function pickAgent(agents: Agent[] | undefined): Agent | undefined {
  if (!agents?.length) return undefined;
  return agents.find((a) => a.template === "fdv-assistent") ?? agents.find((a) => a.template !== "hjelp" && a.template !== "sidebygger") ?? agents[0];
}

type RailTab = "om" | "spor";

/**
 * Høyre side i dokumentvisningen. «Om» viser AI-kortet og detaljene, «Spør» gir samtalen hele høyden.
 * Spørsmålsfeltet står nederst i begge, og et spørsmål bytter til «Spør».
 */
export function DocumentRail({
  orgId,
  doc,
  loading,
  error,
  onClose,
  askFocus,
}: {
  orgId: string;
  doc: Document | null;
  loading: boolean;
  error?: string | null;
  onClose?: () => void;
  /** Øker når brukeren trykker «Spør» i verktøylinjen */
  askFocus?: number;
}) {
  const [ask, setAsk] = useState<{ text: string; nonce: number } | null>(null);
  const nonce = useRef(0);
  const [tab, setTab] = useState<RailTab>("om");
  const [turns, setTurns] = useState(0);
  const docId = doc?.id ?? null;
  useEffect(() => {
    setTab(docId && threads.has(threadKey(orgId, docId)) ? "spor" : "om");
  }, [orgId, docId]);
  useEffect(() => {
    if (askFocus) setTab("spor");
  }, [askFocus]);
  const showInfo = tab === "om" || !doc;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-panel">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-2">
        <div role="tablist" aria-label="Dokumentpanel" className="flex min-w-0 flex-1 items-center gap-0.5">
          {(
            [
              ["om", "Om dokumentet"],
              ["spor", "Spør"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              disabled={!doc}
              onClick={() => setTab(id)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors disabled:opacity-50",
                tab === id ? "bg-panel-2 text-ink" : "text-muted hover:text-ink",
              )}
            >
              {id === "spor" && <Sparkles className="size-3.5 text-accent" />}
              {label}
              {id === "spor" && turns > 0 && <span className="rounded-full bg-accent-soft px-1.5 text-[11px] text-ink-2 tabular-nums">{turns}</span>}
            </button>
          ))}
        </div>
        {onClose && (
          <IconButton label="Lukk" className="xl:hidden" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        )}
      </div>
      {showInfo && (
        <div className="min-h-0 flex-1 overflow-auto px-3.5 py-3">
          {!doc && error && <p className="text-[13px] text-bad">{error}</p>}
          {!doc && !error && loading && <p className="text-[13px] text-muted">Henter opplysninger …</p>}
          {!doc && !error && !loading && <p className="text-[13px] text-muted">Velg et dokument.</p>}
          {doc && (
            <>
              <h2 className="min-w-0 text-[14.5px] leading-snug font-semibold break-words">{doc.title}</h2>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                <span>{DOCUMENT_KINDS[doc.kind]}</span>
                {(doc.status === "error" || doc.held_at) && <DocStatus status={doc.status} error={doc.error} held={Boolean(doc.held_at)} />}
              </div>
              <div className="mt-3">
                <DocumentAiCard doc={doc} onAsk={(text) => setAsk({ text, nonce: ++nonce.current })} />
              </div>
              <section className="mt-4">
                <h3 className="mb-1.5 text-[11.5px] font-semibold tracking-wide text-muted uppercase">Mapper</h3>
                <DocumentTagEditor docId={doc.id} tagIds={doc.tag_ids ?? []} />
              </section>
              <section className="mt-4">
                <h3 className="mb-2 text-[11.5px] font-semibold tracking-wide text-muted uppercase">Detaljer</h3>
                <KeyValues items={detailItems(orgId, doc)} />
              </section>
            </>
          )}
        </div>
      )}
      {doc && (
        <DocumentChat
          orgId={orgId}
          docId={doc.id}
          title={doc.title}
          ask={ask}
          expanded={tab === "spor"}
          onExpand={() => setTab("spor")}
          onTurns={setTurns}
          focus={askFocus}
        />
      )}
    </div>
  );
}

/** Sted og fil. Det AI har lest ut, står i AI-kortet. */
export function detailItems(orgId: string, doc: Document): [string, ReactNode][] {
  const items: [string, ReactNode][] = [];
  if (doc.building_id) {
    items.push([
      "Bygg",
      <Link key="b" className="hover:underline" to={`/o/${orgId}/buildings/${doc.building_id}`}>
        {doc.building_name ?? "Bygget"}
      </Link>,
    ]);
  } else if (doc.property_id && doc.property_name) {
    items.push([
      "Eiendom",
      <Link key="p" className="hover:underline" to={`/o/${orgId}/properties/${doc.property_id}`}>
        {doc.property_name}
      </Link>,
    ]);
  } else items.push(["Sted", "Uten plassering"]);
  if (doc.component_id && !doc.extracted?.component) {
    items.push([
      "Komponent",
      <Link key="c" className="hover:underline" to={`/o/${orgId}/components/${doc.component_id}`}>
        Åpne komponenten
      </Link>,
    ]);
  }
  if (doc.ns3451 && doc.ai !== "done") items.push(["NS 3451", doc.ns3451]);
  items.push(["Fil", doc.filename]);
  if (doc.size) items.push(["Størrelse", formatBytes(doc.size)]);
  if (doc.text_chars) items.push(["Tekst", `${new Intl.NumberFormat("nb-NO").format(doc.text_chars)} tegn`]);
  items.push(["Lastet opp", formatDateTime(doc.created_at)]);
  return items;
}

export function DocumentChat({
  orgId,
  docId,
  title,
  className,
  ask,
  expanded,
  onExpand,
  onTurns,
  focus,
}: {
  orgId: string;
  docId: string;
  title: string;
  className?: string;
  /** Spørsmål fra snarveiene i AI-kortet. Sendes når nonce endres. */
  ask?: { text: string; nonce: number } | null;
  /** Samtalen har hele høyden. Ellers vises bare spørsmålsfeltet. */
  expanded: boolean;
  onExpand: () => void;
  onTurns?: (n: number) => void;
  /** Feltet får fokus når denne endres */
  focus?: number;
}) {
  const qc = useQueryClient();
  const agents = useOrgQuery<Agent[]>("/agents");
  const agent = pickAgent(agents.data);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Meldingen fra serveren når AI-bruken er stoppet (402) */
  const [paywall, setPaywall] = useState<string | null>(null);
  const showcase = useShowcase(Boolean(paywall));
  const abortRef = useRef<AbortController | null>(null);
  const gen = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => {
    gen.current++;
    abortRef.current?.abort();
  }, [orgId, docId]);

  useEffect(() => {
    const mine = ++gen.current;
    abortRef.current?.abort();
    setStreaming(false);
    setError(null);
    setPaywall(null);
    setText("");
    const saved = threads.get(threadKey(orgId, docId));
    if (!saved) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    void api<Conversation & { messages: StoredMessage[] }>(`/orgs/${orgId}/conversations/${saved}`)
      .then((data) => {
        if (gen.current === mine) setItems(toItems(data.messages));
      })
      .catch(() => {
        threads.delete(threadKey(orgId, docId));
        if (gen.current === mine) setItems([]);
      })
      .finally(() => {
        if (gen.current === mine) setLoading(false);
      });
  }, [orgId, docId]);

  // Følger svaret bare når brukeren står nederst, så det går an å lese mens det skrives
  const atBottom = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [items, streaming, expanded]);

  useEffect(() => {
    onTurns?.(items.filter((item) => item.kind === "user").length);
  }, [items, onTurns]);

  useEffect(() => {
    if (focus) boxRef.current?.focus();
  }, [focus]);

  const prompts = [
    { label: "Oppsummer", text: `Oppsummer «${title}». Hva er det viktigste for drift og vedlikehold?` },
    { label: "Vedlikehold", text: `Hvilke vedlikeholdskrav står i «${title}»?` },
    { label: "Lag oppgaver", text: `Lag vedlikeholdsoppgaver fra «${title}» der dokumentet sier hva som skal gjøres.` },
  ];

  const send = async (message: string) => {
    const body = message.trim();
    if (!body || streaming) return;
    if (!agent) {
      setError("Ingen agent er klar.");
      return;
    }
    const mine = gen.current;
    // Dokumentchatten tilhører én fil. Ikke send markeringer fra arkivet som ligger bak.
    const context: FocusContext = { type: "document", id: docId, label: title.slice(0, 200) };
    atBottom.current = true;
    onExpand();
    setError(null);
    setPaywall(null);
    let convId = threads.get(threadKey(orgId, docId)) ?? null;
    try {
      if (!convId) {
        const conv = await api<Conversation>(`/orgs/${orgId}/conversations`, { body: { agent_id: agent.id } });
        if (gen.current !== mine) return;
        convId = conv.id;
        threads.set(threadKey(orgId, docId), conv.id);
      }
    } catch (err) {
      if (gen.current === mine) setError(err instanceof Error ? err.message : "Kunne ikke starte samtalen");
      return;
    }

    setText("");
    const pending: Item = { kind: "user", id: "pending", text: body, context };
    const turn: Item & { kind: "assistant" } = { kind: "assistant", id: "live", parts: [] };
    setItems((cur) => [...cur.filter((item) => item.id !== "pending" && item.id !== "live"), pending, turn]);
    setStreaming(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let wrote = false;

    const update = (fn: (parts: Part[]) => void) => {
      if (gen.current !== mine) return;
      fn(turn.parts);
      const next = { ...turn, parts: [...turn.parts] };
      setItems((cur) => cur.map((item) => (item.id === "live" ? next : item)));
    };

    try {
      await streamPost<ChatEvent>(
        `/orgs/${orgId}/conversations/${convId}/messages`,
        { text: body, context },
        (event) => {
          if (event.type === "text") {
            update((parts) => {
              const last = parts[parts.length - 1];
              if (last?.type === "text") last.text += event.text;
              else parts.push({ type: "text", text: event.text });
            });
          } else if (event.type === "thinking") {
            update((parts) => {
              const last = parts[parts.length - 1];
              if (last?.type === "thinking") last.text += event.text;
              else parts.push({ type: "thinking", text: event.text });
            });
          } else if (event.type === "tool_start") {
            update((parts) => parts.push({ type: "tool", id: event.id, name: event.name, label: event.label || toolLabel(event.name, {}), status: "running" }));
          } else if (event.type === "tool_result") {
            if (WRITE_TOOLS.test(event.name)) wrote = true;
            update((parts) => {
              const part = parts.find((item) => item.type === "tool" && item.id === event.id);
              if (part && part.type === "tool") {
                part.status = event.ok ? "ok" : "error";
                part.summary = event.summary;
                part.link = event.link;
                part.point = event.point;
              }
            });
            if (event.point && gen.current === mine) showPoint(event.point);
          } else if (event.type === "error") {
            turn.error = event.error;
            update(() => undefined);
          }
        },
        ctrl.signal,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        if (gen.current === mine) {
          setPaywall(err.message);
          setText(body);
        }
      } else if (!(err instanceof DOMException && err.name === "AbortError") && gen.current === mine) {
        turn.error = err instanceof Error ? err.message : "Noe gikk galt";
        update(() => undefined);
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      if (gen.current === mine) setStreaming(false);
      try {
        const data = await api<Conversation & { messages: StoredMessage[] }>(`/orgs/${orgId}/conversations/${convId}`);
        // Feilen lagres ikke i samtalen, så den må legges til etter synken.
        const failed: Item[] = turn.error ? [{ kind: "assistant", id: "err", parts: [], error: turn.error }] : [];
        if (gen.current === mine) setItems([...toItems(data.messages), ...failed]);
      } catch {
        /* behold det som er strømmet */
      }
      if (wrote) void qc.invalidateQueries({ queryKey: ["org", orgId] });
      void qc.invalidateQueries({ queryKey: ["org", orgId, "/conversations"] });
    }
  };

  const lastAsk = useRef(0);
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!ask || ask.nonce === lastAsk.current) return;
    lastAsk.current = ask.nonce;
    void sendRef.current(ask.text);
  }, [ask]);

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(text);
    }
  };

  const asked = items.filter((item) => item.kind === "user").length;
  return (
    <div className={cn("flex flex-col bg-panel", expanded ? "min-h-0 flex-1" : "shrink-0 border-t border-line", className)}>
      {!expanded && asked > 0 && (
        <button type="button" onClick={onExpand} className="flex items-center gap-1.5 px-3 pt-2.5 text-left text-[12.5px] font-medium text-ink-2 hover:text-ink">
          <MessageSquare className="size-3.5 text-accent" />
          Fortsett samtalen · {asked === 1 ? "1 spørsmål" : `${asked} spørsmål`}
        </button>
      )}
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className={expanded ? "min-h-0 flex-1 overflow-auto px-3.5 py-3" : "hidden"}
      >
        {loading && <p className="text-[12.5px] text-muted">Henter samtalen …</p>}
        {!loading && items.length === 0 && !agent && !agents.isLoading && <p className="text-[12.5px] text-bad">Ingen agent er klar.</p>}
        {!loading && items.length === 0 && (agent || agents.isLoading) && (
          <div className="flex h-full flex-col justify-end gap-3 pb-1">
            <p className="text-[13px] leading-relaxed text-ink-2">Spør om hva som helst i dokumentet. Svaret viser deg stedet det står.</p>
            <div className="flex flex-wrap gap-1.5">
              {prompts.map((prompt) => (
                <button
                  key={prompt.label}
                  type="button"
                  disabled={!agent || streaming}
                  onClick={() => void send(prompt.text)}
                  className="rounded-full border border-line px-2.5 py-1 text-[12.5px] text-ink-2 hover:border-line-strong hover:bg-panel-2 hover:text-ink disabled:opacity-40"
                >
                  {prompt.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {items.length > 0 && (
          <div className="flex flex-col gap-3">
            {items.map((item) =>
              item.kind === "user" ? (
                <UserBubble
                  key={item.id}
                  item={item.context?.type === "document" ? { ...item, context: { type: "document", id: item.context.id } } : item}
                  color={agent?.color}
                />
              ) : (
                <AssistantTurn key={item.id} item={item} orgId={orgId} live={item.id === "live" && streaming} />
              ),
            )}
          </div>
        )}
        {paywall && !streaming && !showcase.isLoading &&
          (showcase.data?.trial ? (
            <UpgradeCard />
          ) : (
            <div className="mt-2 rounded-xl border border-warn/30 bg-warn-soft/50 p-3 text-[12.5px] text-ink-2">
              {paywall}{" "}
              <Link to={`/o/${orgId}/abonnement`} className="font-medium text-ink underline underline-offset-2">
                Abonnement
              </Link>
            </div>
          ))}
      </div>
      {error && <p className="px-3 pt-2 text-[12.5px] text-bad">{error}</p>}
      <form
        className="px-3 pt-2.5 pb-3"
        onSubmit={(event) => {
          event.preventDefault();
          void send(text);
        }}
      >
        <div className="flex items-end gap-1.5 rounded-xl border border-line-strong bg-bg px-2 py-1.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
          <textarea
            ref={boxRef}
            value={text}
            rows={1}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKey}
            placeholder="Spør om denne filen"
            className="max-h-28 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-[13.5px] outline-none placeholder:text-muted"
          />
          {streaming ? (
            <IconButton label="Stopp" onClick={() => abortRef.current?.abort()}>
              <Square className="size-3.5" />
            </IconButton>
          ) : (
            <button
              type="submit"
              disabled={!text.trim()}
              aria-label="Send"
              className="mb-0.5 flex size-7 items-center justify-center rounded-lg bg-accent text-white disabled:opacity-40"
            >
              <ArrowUp className="size-3.5" />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
