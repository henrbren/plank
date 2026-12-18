import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  Download,
  Ellipsis,
  FileText,
  History,
  LoaderCircle,
  Mic,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type { Agent, ChatEvent, Conversation, FocusContext, Showcase, StoredMessage } from "@shared/types";
import { activeFocus, focusSummary } from "@shared/workspace";
import { api, ApiError, streamPost } from "@/lib/api";
import { useAgentPanel, useFocus, useOrg, useOrgQuery } from "@/lib/app";
import { useBrand } from "@/lib/brand";
import { resolvePlankHref, timeAgo } from "@/lib/format";
import { AgentAvatar, ENTITY_ICONS, agentColor } from "@/components/domain";
import { cn, IconButton, Menu, MenuItem, Spinner } from "@/components/ui";
import { PlanLink, TrialNote } from "@/features/billing/TrialNote";
import { UpgradeCard } from "@/features/showcase/Upgrade";
import { AssistantTurn, MessageAction, toItems, toolLabel, turnText, UserBubble, type Item, type Part } from "./transcript";
import { showPoint } from "@/features/documents/point";

const WRITE_TOOLS = /^(create_|update_|save_|send_|delete_)|^capture_screen$/;
const WIDTH_KEY = "plank-panel-width";
const DEFAULT_WIDTH = 440;
const MIN_WIDTH = 360;
const MAX_WIDTH = 860;
const PLACE_FIELD: Partial<Record<FocusContext["type"], string>> = { property: "property_id", building: "building_id", part: "part_id", floor: "floor_id", room: "room_id" };

type AgentRow = Agent & { schedule_label: string };
type FullConversation = Conversation & { messages: StoredMessage[] };

interface Attachment {
  key: string;
  name: string;
  status: "uploading" | "done" | "error";
  id?: string;
  error?: string;
}

interface Command {
  key: string;
  icon: React.ReactNode;
  label: string;
  hint?: string;
  run: () => void;
}

function agentFace(agent: Agent, lease: boolean): { name: string; description: string | null } {
  if (lease && agent.template === "fdv-assistent") {
    return {
      name: "Leie",
      description: "Forklarer en sak i utleie og skriver neste brev. Ber du om det, setter den opp drift, dokumenter eller komponenter.",
    };
  }
  return { name: agent.name, description: agent.description };
}

function suggestionsFor(focus: FocusContext, agent: Agent | undefined, lease: boolean): string[] {
  const v = focus.view;
  if (v && !v.loading && (v.selectedIds?.length || v.rowIds?.length) && agent?.template !== "hjelp") {
    const which = v.selectedIds?.length ? "de markerte" : "disse";
    if (v.kind === "tasks" && focus.type !== "task") return [`Hvilke av ${which} oppgavene bør vi ta først?`, "Oppsummer frister og ansvar i utvalget"];
    if (v.kind === "components") return [`Hvilke av ${which} komponentene mangler dokumentasjon?`, "Hva forfaller først i utvalget?"];
    if (v.kind === "documents" && focus.type !== "document") return [`Oppsummer ${which} dokumentene`, "Finn frister og avvik i utvalget"];
  }
  const label = focus.label ? `«${focus.label}»` : "";
  if (focus.bim) {
    if (agent?.template === "sidebygger") return ["Lag en interaktiv romoversikt med lenker til 3D-modellen", "Lag en vedlikeholdsplan for dette bygget"];
    return [
      focus.bim.elementId ? `Hva vet vi om ${label} i modellen?` : "Hvilke rom har åpne oppgaver? Vis dem i 3D.",
      "Hvilken service bør vi prioritere her?",
      "Finn relevante dokumenter og sider i Plank",
    ];
  }
  if (lease && (focus.type === "org" || focus.type == null)) {
    return ["Hva tar jeg først i dag?", "Forklar den øverste saken i utleie", "Hvilke leieforhold løper ut det neste året?"];
  }
  if (lease && focus.type === "building") {
    return [`Hvilke leieforhold ligger på ${label}?`, "Hva står ledig her?", "Er det restanse på bygget?"];
  }
  if (agent?.template === "hjelp") {
    return ["Hvordan laster jeg opp FDV-dokumentasjon?", "Hvordan registrerer jeg et avvik?", "Hvor ser jeg service som forfaller?"];
  }
  if (agent?.template === "sidebygger") {
    return focus.type === "building"
      ? [`Lag et dashboard for ${label} med åpne oppgaver og service som forfaller`, "Lag en sjekkliste for månedlig vernerunde", "Lag en romliste med arealer per etasje"]
      : ["Lag et dashboard over åpne avvik i porteføljen", "Lag en oversikt over komponenter med tilstandsgrad TG2 og TG3", "Lag en servicekalender for de neste 12 månedene"];
  }
  switch (focus.type) {
    case "building":
      return [`Oppsummer status for ${label}`, "Hvilke komponenter har service som forfaller de neste 60 dagene?", "Hvilken FDV-dokumentasjon mangler for bygget?"];
    case "property":
      return [`Gi meg en oversikt over ${label}`, "Hva bør prioriteres i vedlikeholdet her?", "Lag et dashboard for eiendommen"];
    case "part":
      return [`Oppsummer status for ${label}`, `Registrer et avvik i ${label}`, `Lag en side for ${label} og vis den som fane`];
    case "floor":
    case "room":
      return [`Hva finnes av tekniske komponenter i ${label}?`, `Registrer et avvik i ${label}`, "Hvilke dokumenter gjelder her?"];
    case "document":
      return ["Oppsummer dokumentet", "Hvilke vedlikeholdskrav står i dokumentet?", "Lag vedlikeholdsoppgaver fra dokumentet"];
    case "component":
      return ["Når er neste service, og hva skal gjøres?", "Finn dokumentasjonen for komponenten", "Hvilke reservedeler bør vi ha på lager?"];
    case "artifact":
      return ["Tilpass siden til stilen i resten av Plank", "Vis avvik og forfalt service øverst", "Gjør radene klikkbare"];
    case "task":
      return ["Hva må til for å lukke denne oppgaven?", "Finn relevant dokumentasjon"];
    default:
      return ["Hva bør jeg prioritere denne uken?", "Hvilke komponenter har service på overtid?", "Lag et dashboard over åpne avvik og oppgaver"];
  }
}

function greeting(name: string | null | undefined): string {
  const hour = new Date().getHours();
  const part = hour < 5 ? "God natt" : hour < 10 ? "God morgen" : hour < 17 ? "God dag" : "God kveld";
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

function dayGroup(ms: number): string {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const t = today.getTime();
  if (ms >= t) return "I dag";
  if (ms >= t - 86_400_000) return "I går";
  if (ms >= t - 7 * 86_400_000) return "Siste 7 dager";
  if (ms >= t - 30 * 86_400_000) return "Siste 30 dager";
  return "Eldre";
}

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return n >= MIN_WIDTH && n <= MAX_WIDTH ? n : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function conversationMarkdown(items: Item[], agentName: string): string {
  return items
    .map((it) => (it.kind === "user" ? `**Du:**\n\n${it.text}` : `**${agentName}:**\n\n${turnText(it)}`))
    .filter((s) => s.trim())
    .join("\n\n---\n\n");
}

// ─── Tale ────────────────────────────────────────────────────────────────────

interface SpeechResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
interface Recognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function useSpeech(onText: (text: string) => void) {
  const Ctor = (window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => Recognizer }).webkitSpeechRecognition;
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognizer | null>(null);
  const callback = useRef(onText);
  callback.current = onText;

  const stop = useCallback(() => rec.current?.stop(), []);
  const start = useCallback(
    (base: string) => {
      if (!Ctor) return;
      const r = new Ctor();
      r.lang = "nb-NO";
      r.continuous = true;
      r.interimResults = true;
      const prefix = base.trim() ? `${base.trimEnd()} ` : "";
      r.onresult = (e) => {
        let said = "";
        for (let i = 0; i < e.results.length; i++) said += e.results[i]![0]!.transcript;
        callback.current(prefix + said.trimStart());
      };
      r.onend = () => {
        setListening(false);
        rec.current = null;
      };
      r.onerror = () => setListening(false);
      rec.current = r;
      r.start();
      setListening(true);
    },
    [Ctor],
  );
  useEffect(() => () => rec.current?.stop(), []);
  return { supported: Boolean(Ctor), listening, start, stop };
}

// ─── Panelet ─────────────────────────────────────────────────────────────────

export function AgentPanel() {
  const { orgId, me, canEdit, limited } = useOrg();
  const lease = useBrand().id === "leie";
  const panel = useAgentPanel();
  const { focus } = useFocus();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const agents = useOrgQuery<AgentRow[]>("/agents");
  const conversations = useOrgQuery<Conversation[]>(panel.open ? "/conversations" : null);
  const [showHistory, setShowHistory] = useState(false);

  const [convData, setConvData] = useState<FullConversation | null>(null);
  const [loadingConv, setLoadingConv] = useState(false);
  const [live, setLive] = useState<(Item & { kind: "assistant" }) | null>(null);
  const [pendingUser, setPendingUser] = useState<(Item & { kind: "user" }) | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paywall, setPaywall] = useState(false);
  const [text, setText] = useState("");
  const { includeContext: useContext, setIncludeContext: setUseContext } = panel;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);
  const [width, setWidth] = useState(readWidth);
  const [commandIndex, setCommandIndex] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stickToBottom = useRef(true);
  const openRef = useRef(panel.open);
  openRef.current = panel.open;

  const agentList = agents.data ?? [];
  const activeAgentId = convData?.agent_id ?? panel.agentId ?? agentList[0]?.id ?? null;
  const agent = agentList.find((a) => a.id === activeAgentId);
  const face = agent ? agentFace(agent, lease) : null;
  const speech = useSpeech(setText);
  // Startspørsmål med det agentene fant i dokumentene, tilpasset bruksområdet
  const showcase = useOrgQuery<Showcase>(panel.open && !limited && !lease ? "/showcase" : null, { staleTime: 5 * 60_000 });
  const personal = !focus.view && focus.type === "org" && agent?.template === "fdv-assistent" ? showcase.data?.prompts : undefined;
  const suggestions = useMemo(() => (personal?.length ? personal : suggestionsFor(useContext ? focus : { type: "org" }, agent, lease)), [personal, focus, useContext, agent, lease]);

  // Last samtale
  const loadConversation = useCallback(
    async (id: string) => {
      setLoadingConv(true);
      try {
        const data = await api<FullConversation>(`/orgs/${orgId}/conversations/${id}`);
        setConvData(data);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) panel.setConversationId(null);
        setConvData(null);
      } finally {
        setLoadingConv(false);
      }
    },
    [orgId, panel],
  );

  useEffect(() => {
    if (!panel.conversationId) {
      setConvData(null);
      return;
    }
    if (convData?.id === panel.conversationId) return;
    if (!streaming) void loadConversation(panel.conversationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel.conversationId]);

  const items = useMemo(() => {
    const base = convData ? toItems(convData.messages) : [];
    if (pendingUser) base.push(pendingUser);
    if (live) base.push(live);
    return base;
  }, [convData, pendingUser, live]);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  useEffect(() => {
    if (stickToBottom.current) scrollToBottom();
  }, [items, scrollToBottom]);

  // Varsel når et svar blir ferdig mens fanen er skjult
  useEffect(() => {
    const restore = () => {
      if (!document.hidden && document.title.startsWith("● ")) document.title = document.title.slice(2);
    };
    document.addEventListener("visibilitychange", restore);
    return () => document.removeEventListener("visibilitychange", restore);
  }, []);

  const newChat = useCallback(
    (agentId?: string) => {
      abortRef.current?.abort();
      if (agentId) panel.setAgentId(agentId);
      panel.setConversationId(null);
      setConvData(null);
      setLive(null);
      setPendingUser(null);
      setError(null);
      setPaywall(false);
      setShowHistory(false);
      setTimeout(() => textareaRef.current?.focus(), 30);
    },
    [panel],
  );

  useEffect(() => {
    if (panel.inputRequest) {
      setShowHistory(false);
      if (convData?.source === "schedule") newChat(convData.agent_id);
      else requestAnimationFrame(() => textareaRef.current?.focus());
    }
    // Bare ved et eksplisitt klikk på «Spør agenten».
  }, [panel.inputRequest]);

  const openConversation = useCallback(
    (id: string) => {
      setShowHistory(false);
      setLive(null);
      setPendingUser(null);
      setError(null);
      stickToBottom.current = true;
      panel.setConversationId(id);
      void loadConversation(id);
    },
    [panel, loadConversation],
  );

  const deleteConversation = useCallback(
    async (id: string) => {
      await api(`/orgs/${orgId}/conversations/${id}`, { method: "DELETE" });
      if (id === panel.conversationId) newChat();
      void conversations.refetch();
    },
    [orgId, panel.conversationId, newChat, conversations],
  );

  const uploading = attachments.some((a) => a.status === "uploading");

  const send = useCallback(
    async (message: string, opts: { agentId?: string; newConversation?: boolean; conversationId?: string; withAttachments?: boolean; context?: FocusContext | null } = {}) => {
      const done = opts.withAttachments ? attachments.filter((a) => a.status === "done" && a.id) : [];
      const typed = message.trim();
      const body = done.length ? `${typed || "Se på vedleggene."}\n\nVedlegg:\n${done.map((a) => `- [${a.name}](plank://document/${a.id})`).join("\n")}` : typed;
      if (!body || streaming || abortRef.current) return;
      const targetAgent = opts.agentId ?? activeAgentId;
      if (!targetAgent) {
        setError("Ingen agent er valgt");
        return;
      }
      speech.stop();
      setError(null);
      setPaywall(false);
      setShowHistory(false);
      stickToBottom.current = true;
      const context = opts.context === undefined ? (useContext ? activeFocus(focus) : null) : opts.context;

      let convId = opts.newConversation || (opts.agentId && opts.agentId !== convData?.agent_id) ? null : panel.conversationId;
      if (convData?.source === "schedule") convId = null;
      // Lås før første nettverkskall og behold låsen til samtalen er synkronisert.
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setStreaming(true);
      try {
        if (opts.conversationId) {
          const conv = await api<FullConversation>(`/orgs/${orgId}/conversations/${opts.conversationId}`, { signal: ctrl.signal });
          convId = conv.id;
          panel.setAgentId(conv.agent_id);
          setConvData(conv);
          panel.setConversationId(conv.id);
        } else if (!convId) {
          const conv = await api<Conversation>(`/orgs/${orgId}/conversations`, { body: { agent_id: targetAgent }, signal: ctrl.signal });
          convId = conv.id;
          panel.setAgentId(targetAgent);
          setConvData({ ...conv, messages: [] });
          panel.setConversationId(conv.id);
        }
      } catch (err) {
        abortRef.current = null;
        setStreaming(false);
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : "Kunne ikke starte samtale");
        return;
      }

      setText("");
      if (opts.withAttachments) setAttachments([]);
      setPendingUser({ kind: "user", id: "pending", text: body, context });
      const turn: Item & { kind: "assistant" } = { kind: "assistant", id: "live", parts: [] };
      setLive({ ...turn });
      let wrote = false;

      const update = (fn: (parts: Part[]) => void) => {
        fn(turn.parts);
        setLive({ ...turn, parts: [...turn.parts] });
      };

      try {
        await streamPost<ChatEvent>(
          `/orgs/${orgId}/conversations/${convId}/messages`,
          { text: body, context },
          (e) => {
            switch (e.type) {
              case "text":
                update((parts) => {
                  const last = parts[parts.length - 1];
                  if (last?.type === "text") last.text += e.text;
                  else parts.push({ type: "text", text: e.text });
                });
                break;
              case "thinking":
                update((parts) => {
                  const last = parts[parts.length - 1];
                  if (last?.type === "thinking") last.text += e.text;
                  else parts.push({ type: "thinking", text: e.text });
                });
                break;
              case "tool_start":
                update((parts) => parts.push({ type: "tool", id: e.id, name: e.name, label: e.label || toolLabel(e.name, {}), status: "running" }));
                break;
              case "tool_input":
                update((parts) => {
                  const p = parts.find((x) => x.type === "tool" && x.id === e.id);
                  const label = (e.input as { label?: string })?.label;
                  if (p && p.type === "tool" && label) p.label = label;
                });
                break;
              case "tool_result":
                if (WRITE_TOOLS.test(e.name)) wrote = true;
                update((parts) => {
                  const p = parts.find((x) => x.type === "tool" && x.id === e.id);
                  if (p && p.type === "tool") {
                    p.status = e.ok ? "ok" : "error";
                    p.summary = e.summary;
                    p.link = e.link;
                    p.point = e.point;
                  }
                });
                if (e.point) showPoint(e.point);
                if (wrote) void qc.invalidateQueries({ queryKey: ["org", orgId] });
                if (e.ok && e.navigate) {
                  const to = resolvePlankHref(orgId, e.navigate);
                  if (to) navigate(to);
                }
                break;
              case "title":
                void qc.invalidateQueries({ queryKey: ["org", orgId, "/conversations"] });
                break;
              case "error":
                turn.error = e.error;
                setLive({ ...turn });
                break;
            }
          },
          ctrl.signal,
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 402) {
          setPaywall(true);
          setText(typed);
        }
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          turn.error = err instanceof Error ? err.message : "Noe gikk galt";
          setLive({ ...turn });
        }
      } finally {
        if (!openRef.current) panel.setUnread(true);
        if (document.hidden && !document.title.startsWith("● ")) document.title = `● ${document.title}`;
        // Synk med lagret samtale
        try {
          const data = await api<FullConversation>(`/orgs/${orgId}/conversations/${convId}`);
          setConvData(data);
          setPendingUser(null);
          setLive(turn.error ? { kind: "assistant", id: "err", parts: [], error: turn.error } : null);
        } catch {
          /* behold live-visning */
        } finally {
          abortRef.current = null;
          setStreaming(false);
        }
        void qc.invalidateQueries({ queryKey: ["org", orgId, "/conversations"] });
        void qc.invalidateQueries({ queryKey: ["org", orgId, "/activation"] });
        if (wrote) void qc.invalidateQueries({ queryKey: ["org", orgId] });
      }
    },
    [attachments, streaming, activeAgentId, useContext, focus, convData, panel, orgId, qc, navigate, speech],
  );

  // Meldinger fra resten av appen («Spør agenten om …»)
  useEffect(() => {
    if (!panel.pending || streaming || abortRef.current || loadingConv || !agents.data) return;
    const { text: t, opts, context, nonce } = panel.pending;
    panel.clearPending(nonce);
    void send(t, { ...opts, context });
  }, [panel.pending, streaming, loadingConv, agents.data, panel, send]);

  // Vedlegg lagres i Dokumenter, på stedet brukeren ser på
  const attach = useCallback(
    (files: FileList | File[]) => {
      for (const file of Array.from(files)) {
        const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`;
        setAttachments((list) => [...list, { key, name: file.name, status: "uploading" }]);
        const form = new FormData();
        form.append("file", file);
        const field = PLACE_FIELD[focus.type];
        if (useContext && field && focus.id) form.append(field, focus.id);
        api<{ id: string }>(`/orgs/${orgId}/documents`, { form })
          .then((doc) => setAttachments((list) => list.map((a) => (a.key === key ? { ...a, status: "done", id: doc.id } : a))))
          .catch((err) => setAttachments((list) => list.map((a) => (a.key === key ? { ...a, status: "error", error: err instanceof Error ? err.message : "Opplasting feilet" } : a))));
      }
      textareaRef.current?.focus();
    },
    [focus, useContext, orgId],
  );

  const lastUser = [...items].reverse().find((it): it is Item & { kind: "user" } => it.kind === "user");
  const lastAssistantId = [...items].reverse().find((it) => it.kind === "assistant")?.id;
  const retry = useCallback(() => {
    if (lastUser) void send(lastUser.text, { context: lastUser.context });
  }, [lastUser, send]);

  const copy = useCallback((key: string, value: string) => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1400);
    });
  }, []);

  const exportConversation = useCallback(
    (mode: "copy" | "download") => {
      const md = conversationMarkdown(items, face?.name ?? "Agent");
      if (mode === "copy") return copy("conversation", md);
      const blob = new Blob([`# ${convData?.title ?? "Samtale"}\n\n${md}\n`], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(convData?.title ?? "samtale").replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "samtale"}.md`;
      a.click();
      URL.revokeObjectURL(url);
    },
    [items, face, convData, copy],
  );

  // Kommandoer med «/»
  const slash = text.startsWith("/") && !text.includes("\n") ? text.slice(1).toLocaleLowerCase("nb") : null;
  const commands = useMemo<Command[]>(() => {
    if (slash === null) return [];
    const all: Command[] = [
      { key: "ny", icon: <Plus />, label: "Ny samtale", hint: "/ny", run: () => newChat() },
      { key: "historikk", icon: <History />, label: "Tidligere samtaler", hint: "/historikk", run: () => setShowHistory(true) },
      ...(items.length ? [{ key: "kopier", icon: <Copy />, label: "Kopier samtalen", hint: "/kopier", run: () => exportConversation("copy") }] : []),
      ...agentList
        .filter((a) => a.id !== activeAgentId)
        .map((a) => ({ key: `agent-${a.id}`, icon: <AgentAvatar icon={a.icon} color={a.color} size="xs" />, label: `Snakk med ${agentFace(a, lease).name}`, hint: "agent", run: () => newChat(a.id) })),
      ...suggestions.map((s, i) => ({ key: `forslag-${i}`, icon: <Sparkles />, label: s, hint: "forslag", run: () => void send(s) })),
    ];
    const words = slash.split(/\s+/).filter(Boolean);
    return all.filter((c) => words.every((w) => `${c.hint ?? ""} ${c.label}`.toLocaleLowerCase("nb").includes(w))).slice(0, 8);
  }, [slash, items.length, agentList, activeAgentId, lease, agent, suggestions, newChat, exportConversation, send]);

  useEffect(() => setCommandIndex(0), [slash]);

  const runCommand = (c: Command) => {
    setText("");
    c.run();
  };

  const canSend = !streaming && !uploading && (text.trim().length > 0 || attachments.some((a) => a.status === "done"));

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (commands.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setCommandIndex((i) => (i + (e.key === "ArrowDown" ? 1 : commands.length - 1)) % commands.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        const c = commands[commandIndex];
        if (c) runCommand(c);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setText("");
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) void send(text, { withAttachments: true });
    } else if (e.key === "Escape" && streaming) {
      e.preventDefault();
      abortRef.current?.abort();
    } else if (e.key === "ArrowUp" && !text && lastUser && !streaming) {
      e.preventDefault();
      setText(lastUser.text);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!canEdit || !e.clipboardData.files.length) return;
    e.preventDefault();
    attach(e.clipboardData.files);
  };

  const onDragOver = (e: DragEvent) => {
    if (!canEdit || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragging(true);
  };
  const onDrop = (e: DragEvent) => {
    if (!canEdit || !e.dataTransfer.files.length) return;
    e.preventDefault();
    setDragging(false);
    attach(e.dataTransfer.files);
  };

  // Autohøyde på tekstfelt
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 240) + "px";
  }, [text]);

  // Bredden dras i venstre kant
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const max = Math.min(MAX_WIDTH, window.innerWidth - 520);
    const move = (ev: PointerEvent) => setWidth(Math.round(Math.max(MIN_WIDTH, Math.min(max, window.innerWidth - ev.clientX))));
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      setWidth((w) => {
        try {
          localStorage.setItem(WIDTH_KEY, String(w));
        } catch {
          /* ignorer */
        }
        return w;
      });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  };
  const resetWidth = () => {
    setWidth(DEFAULT_WIDTH);
    try {
      localStorage.removeItem(WIDTH_KEY);
    } catch {
      /* ignorer */
    }
  };

  if (!panel.open) return null;

  const FocusIcon = ENTITY_ICONS[focus.type] ?? Crosshair;
  const summary = focusSummary(focus);
  const readOnly = convData?.source === "schedule";
  const tone = agent ? agentColor(agent.color) : null;
  const recent = (conversations.data ?? []).filter((c) => c.source === "chat" && c.id !== panel.conversationId).slice(0, 3);

  return (
    <aside
      className="panel-in fixed inset-0 z-40 flex flex-col bg-panel lg:relative lg:inset-auto lg:z-auto lg:w-(--panel-w) lg:shrink-0 lg:border-l lg:border-line"
      style={{ "--panel-w": `${width}px` } as React.CSSProperties}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Endre bredde på panelet"
        title="Dra for å endre bredde. Dobbeltklikk for standard."
        onPointerDown={startResize}
        onDoubleClick={resetWidth}
        className="group absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize lg:block"
      >
        <div className="mx-auto h-full w-px bg-transparent transition-colors group-hover:bg-accent/60 group-active:bg-accent" />
      </div>
      {tone && <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5" style={{ background: tone.bg }} />}

      {/* Topp */}
      <div className="flex h-13 shrink-0 items-center gap-1 border-b border-line px-2">
        <Menu
          align="start"
          className="min-w-0 flex-1"
          trigger={() => (
            <button className="flex max-w-full min-w-0 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left hover:bg-panel-2">
              {agent ? <AgentAvatar icon={agent.icon} color={agent.color} size="sm" /> : <Spinner />}
              <span className="min-w-0">
                <span className="flex items-center gap-1">
                  <span className="truncate text-[13.5px] font-semibold">{face?.name ?? "Velg agent"}</span>
                  <ChevronDown className="size-3.5 shrink-0 text-muted" />
                </span>
                {convData?.title && !showHistory && <span className="block truncate text-[11.5px] text-muted">{convData.title}</span>}
              </span>
            </button>
          )}
        >
          {(close) => (
            <>
              <div className="px-2.5 pt-1.5 pb-1 text-[11.5px] font-medium text-muted">Ny samtale med</div>
              {agentList.map((a) => {
                const f = agentFace(a, lease);
                return (
                  <MenuItem
                    key={a.id}
                    active={a.id === activeAgentId}
                    icon={<AgentAvatar icon={a.icon} color={a.color} size="sm" />}
                    onClick={() => {
                      close();
                      newChat(a.id);
                    }}
                  >
                    <span className="block max-w-64">
                      <span className="block truncate">{f.name}</span>
                      {f.description && <span className="block truncate text-[11.5px] text-muted">{f.description}</span>}
                    </span>
                  </MenuItem>
                );
              })}
              <div className="my-1 border-t border-line" />
              <MenuItem
                icon={<Settings2 className="size-4" />}
                onClick={() => {
                  close();
                  navigate(`/o/${orgId}/agents`);
                }}
              >
                Administrer agenter
              </MenuItem>
            </>
          )}
        </Menu>
        <IconButton label="Tidligere samtaler" active={showHistory} onClick={() => setShowHistory((s) => !s)}>
          <History className="size-4" />
        </IconButton>
        <IconButton label="Ny samtale" onClick={() => newChat()}>
          <Plus className="size-4" />
        </IconButton>
        <Menu
          align="end"
          trigger={() => (
            <IconButton label="Mer">
              <Ellipsis className="size-4" />
            </IconButton>
          )}
        >
          {(close) => (
            <>
              <MenuItem
                icon={copied === "conversation" ? <Check className="size-4 text-ok" /> : <Copy className="size-4" />}
                disabled={!items.length}
                onClick={() => {
                  close();
                  exportConversation("copy");
                }}
              >
                Kopier samtalen
              </MenuItem>
              <MenuItem
                icon={<Download className="size-4" />}
                disabled={!items.length}
                onClick={() => {
                  close();
                  exportConversation("download");
                }}
              >
                Last ned som Markdown
              </MenuItem>
              {convData && convData.source === "chat" && (
                <MenuItem
                  danger
                  icon={<Trash2 className="size-4" />}
                  onClick={() => {
                    close();
                    void deleteConversation(convData.id);
                  }}
                >
                  Slett samtalen
                </MenuItem>
              )}
              <div className="my-1 border-t border-line" />
              <MenuItem
                icon={<Settings2 className="size-4" />}
                onClick={() => {
                  close();
                  navigate(`/o/${orgId}/agents`);
                }}
              >
                Administrer agenter
              </MenuItem>
            </>
          )}
        </Menu>
        <IconButton label="Lukk panel (⌘J)" onClick={() => panel.setOpen(false)}>
          <X className="size-4" />
        </IconButton>
      </div>

      {showHistory ? (
        <HistoryView
          conversations={conversations.data}
          loading={conversations.isLoading}
          currentId={panel.conversationId}
          onOpen={openConversation}
          onDelete={deleteConversation}
          onClose={() => setShowHistory(false)}
        />
      ) : (
        <div className="relative min-h-0 flex-1">
          <div
            ref={scrollRef}
            className="h-full overflow-y-auto px-4 py-5"
            onScroll={(e) => {
              const el = e.currentTarget;
              const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              stickToBottom.current = near;
              setAtBottom(near);
            }}
          >
            {loadingConv && <Spinner className="mx-auto my-6" />}
            {!loadingConv && items.length === 0 && (
              <div className="rise-in flex min-h-full flex-col justify-end pb-1">
                {agent && (
                  <div className="mb-6">
                    <div className="relative inline-flex">
                      {tone && <div className="absolute -inset-3 rounded-full opacity-25 blur-xl" style={{ background: tone.bg }} />}
                      <div className="relative">
                        <AgentAvatar icon={agent.icon} color={agent.color} size="xl" />
                      </div>
                    </div>
                    <div className="mt-4 text-[12.5px] font-medium text-muted">{greeting(me.user.name)}</div>
                    <div className="mt-0.5 text-[19px] leading-tight font-semibold tracking-tight">Hva kan {face?.name} hjelpe med?</div>
                    {face?.description && <div className="mt-1.5 text-[13px] leading-relaxed text-muted">{face.description}</div>}
                  </div>
                )}
                <div className="flex flex-col gap-1.5">
                  {suggestions.map((s, i) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void send(s)}
                      style={{ animationDelay: `${60 + i * 50}ms` }}
                      className="rise-in group flex items-center gap-2.5 rounded-xl border border-line px-3 py-2.5 text-left text-[13px] text-ink-2 transition-colors hover:border-line-strong hover:bg-panel-2 hover:text-ink"
                    >
                      <Sparkles className="size-3.5 shrink-0 text-muted group-hover:text-accent" />
                      <span className="min-w-0 flex-1">{s}</span>
                      <ArrowRight className="size-3.5 shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100" />
                    </button>
                  ))}
                </div>
                {recent.length > 0 && (
                  <div className="mt-5">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11.5px] font-medium text-muted">Fortsett der du slapp</span>
                      <button type="button" onClick={() => setShowHistory(true)} className="text-[11.5px] text-muted hover:text-ink">
                        Alle samtaler
                      </button>
                    </div>
                    {recent.map((c) => (
                      <button key={c.id} type="button" onClick={() => openConversation(c.id)} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-panel-2">
                        <AgentAvatar icon={c.agent_icon} color={c.agent_color} size="xs" />
                        <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{c.title ?? "Uten tittel"}</span>
                        <span className="shrink-0 text-[11px] text-muted">{timeAgo(c.updated_at)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-col gap-6">
              {items.map((it, i) => {
                if (it.kind === "user") {
                  const isLast = it === lastUser;
                  return (
                    <UserBubble
                      key={it.id}
                      item={it}
                      color={agent?.color}
                      actions={
                        <>
                          <MessageAction label="Kopier" onClick={() => copy(it.id, it.text)}>
                            {copied === it.id ? <Check className="text-ok" /> : <Copy />}
                          </MessageAction>
                          {isLast && !streaming && !readOnly && (
                            <MessageAction
                              label="Rediger og send på nytt"
                              onClick={() => {
                                setText(it.text);
                                textareaRef.current?.focus();
                              }}
                            >
                              <Pencil />
                            </MessageAction>
                          )}
                        </>
                      }
                    />
                  );
                }
                const previous = items[i - 1];
                const isLive = it.id === "live" && streaming;
                const isLast = it.id === lastAssistantId;
                const content = turnText(it);
                return (
                  <AssistantTurn
                    key={it.id}
                    item={it}
                    orgId={orgId}
                    live={isLive}
                    agent={face && agent && (!previous || previous.kind === "user") ? { name: face.name, icon: agent.icon, color: agent.color } : undefined}
                    onRetry={isLast && !streaming && !readOnly && lastUser ? retry : undefined}
                    actions={
                      content || (isLast && !readOnly) ? (
                        <>
                          {content && (
                            <MessageAction label="Kopier svaret" onClick={() => copy(it.id, content)}>
                              {copied === it.id ? <Check className="text-ok" /> : <Copy />}
                            </MessageAction>
                          )}
                          {isLast && !streaming && !readOnly && lastUser && !it.error && (
                            <MessageAction label="Spør på nytt" onClick={retry}>
                              <RotateCcw />
                            </MessageAction>
                          )}
                        </>
                      ) : undefined
                    }
                  />
                );
              })}
            </div>
            {paywall && !streaming && <UpgradeCard />}
            {error && <div className="mt-3 rounded-xl border border-bad/20 bg-bad-soft px-3 py-2 text-[13px] text-bad">{error}</div>}
          </div>
          {!atBottom && items.length > 0 && (
            <button
              type="button"
              onClick={() => scrollToBottom(true)}
              className="rise-in absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1.5 text-[12px] text-ink-2 shadow-pop hover:text-ink"
            >
              <ArrowDown className="size-3.5" />
              {streaming ? "Følg svaret" : "Til siste melding"}
            </button>
          )}
        </div>
      )}

      {/* Komponer */}
      {readOnly ? (
        <div className="border-t border-line p-3 text-center text-[12.5px] text-muted">
          Dette er en planlagt kjøring.{" "}
          <button className="text-accent underline" onClick={() => newChat(convData?.agent_id)}>
            Start en ny samtale
          </button>
        </div>
      ) : (
        <div className="relative shrink-0 p-3 pt-2">
          {items.length === 0 && !loadingConv && (
            <TrialNote className="mb-2 max-w-none text-[12.5px]">
              Spør fritt mens dere prøver. Abonnementet tar med AI-bruk hver måned. <PlanLink>Se planene</PlanLink>
            </TrialNote>
          )}
          {commands.length > 0 && (
            <div className="pop-fade absolute inset-x-3 bottom-full z-10 mb-1 overflow-hidden rounded-xl border border-line bg-panel p-1 shadow-pop">
              {commands.map((c, i) => (
                <button
                  key={c.key}
                  type="button"
                  onMouseMove={() => setCommandIndex(i)}
                  onClick={() => runCommand(c)}
                  className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px]", i === commandIndex ? "bg-panel-2 text-ink" : "text-ink-2")}
                >
                  <span className="flex size-5 shrink-0 items-center justify-center text-muted [&>svg]:size-3.5">{c.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{c.label}</span>
                  {c.hint && <span className="shrink-0 text-[11px] text-muted">{c.hint}</span>}
                </button>
              ))}
            </div>
          )}
          <div
            className={cn(
              "rounded-2xl border bg-bg transition-shadow",
              speech.listening ? "border-bad/60 ring-2 ring-bad/15" : "border-line-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15",
            )}
          >
            {(activeFocus(focus) || attachments.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 px-2.5 pt-2">
                {activeFocus(focus) &&
                  (useContext ? (
                    <span className="flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-1 text-[12px] text-ink-2" title={summary.label}>
                      <FocusIcon className="size-3.5 shrink-0 text-muted" />
                      <span className="line-clamp-2 min-w-0 break-words">{summary.label}</span>
                      {summary.count && <span className="shrink-0 font-medium text-accent" aria-live="polite">{summary.count}</span>}
                      <button type="button" onClick={() => setUseContext(false)} className="shrink-0 text-muted hover:text-ink" aria-label="Fjern kontekst">
                        <X className="size-3" />
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setUseContext(true)}
                      className="flex max-w-full items-center gap-1.5 rounded-md border border-dashed border-line px-1.5 py-0.5 text-[11.5px] text-muted hover:border-line-strong hover:text-ink"
                    >
                      <Plus className="size-3" />
                      <span className="truncate">Bruk {summary.label}</span>
                    </button>
                  ))}
                {attachments.map((a) => (
                  <span
                    key={a.key}
                    title={a.error ?? a.name}
                    className={cn(
                      "flex max-w-[220px] items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11.5px]",
                      a.status === "error" ? "border-bad/30 bg-bad-soft text-bad" : "border-line bg-panel text-ink-2",
                    )}
                  >
                    {a.status === "uploading" ? <LoaderCircle className="size-3 animate-spin text-accent" /> : <FileText className="size-3 text-muted" />}
                    <span className="truncate">{a.name}</span>
                    <button type="button" onClick={() => setAttachments((list) => list.filter((x) => x.key !== a.key))} className="text-muted hover:text-ink" aria-label="Fjern vedlegg">
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              onPaste={onPaste}
              rows={1}
              placeholder={speech.listening ? "Lytter …" : face ? `Spør ${face.name}, eller skriv / for snarveier` : "Skriv en melding …"}
              className="block max-h-60 w-full resize-none bg-transparent px-3 py-2.5 text-[14px] outline-none placeholder:text-muted"
            />
            <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
              {canEdit && (
                <>
                  <IconButton label="Legg ved fil (lagres i Dokumenter)" onClick={() => fileRef.current?.click()}>
                    <Paperclip className="size-4" />
                  </IconButton>
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                      if (e.target.files?.length) attach(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </>
              )}
              {speech.supported && (
                <IconButton
                  label={speech.listening ? "Stopp diktering" : "Snakk inn meldingen"}
                  className={cn(speech.listening && "mic-pulse bg-bad text-white hover:bg-bad hover:text-white")}
                  onClick={() => (speech.listening ? speech.stop() : speech.start(text))}
                >
                  <Mic className="size-4" />
                </IconButton>
              )}
              <span className="min-w-0 flex-1 truncate px-1.5 text-[11px] text-muted">
                {uploading ? "Laster opp …" : streaming ? "Esc stopper" : text ? "Shift+Enter gir ny linje" : ""}
              </span>
              {streaming ? (
                <IconButton label="Stopp (Esc)" className="rounded-full bg-ink text-bg hover:bg-ink/85 hover:text-bg" onClick={() => abortRef.current?.abort()}>
                  <Square className="size-3 fill-current" />
                </IconButton>
              ) : (
                <IconButton
                  label="Send (Enter)"
                  disabled={!canSend}
                  className="rounded-full bg-accent text-accent-ink transition-transform hover:bg-accent-hover hover:text-accent-ink enabled:active:scale-95 disabled:bg-panel-3 disabled:text-muted"
                  onClick={() => void send(text, { withAttachments: true })}
                >
                  <ArrowUp className="size-4" />
                </IconButton>
              )}
            </div>
          </div>
        </div>
      )}

      {dragging && (
        <div className="pop-fade pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-accent bg-panel/90 text-center backdrop-blur-sm">
          <Paperclip className="size-6 text-accent" />
          <div className="text-[14px] font-medium">Slipp filene her</div>
          <div className="max-w-60 text-[12.5px] text-muted">De lagres i Dokumenter{useContext && focus.label && PLACE_FIELD[focus.type] ? ` på ${focus.label}` : ""}, og agenten får lese dem.</div>
        </div>
      )}
    </aside>
  );
}

// ─── Historikk ───────────────────────────────────────────────────────────────

function HistoryView({
  conversations,
  loading,
  currentId,
  onOpen,
  onDelete,
  onClose,
}: {
  conversations: Conversation[] | undefined;
  loading: boolean;
  currentId: string | null;
  onOpen: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const q = query.trim().toLocaleLowerCase("nb");
  const groups = useMemo(() => {
    const out = new Map<string, Conversation[]>();
    for (const c of conversations ?? []) {
      if (q && !`${c.title ?? ""} ${c.agent_name ?? ""}`.toLocaleLowerCase("nb").includes(q)) continue;
      const g = dayGroup(c.updated_at);
      out.set(g, [...(out.get(g) ?? []), c]);
    }
    return [...out];
  }, [conversations, q]);

  return (
    <div className="pop-fade flex min-h-0 flex-1 flex-col">
      <div className="border-b border-line p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && onClose()}
            placeholder="Søk i samtaler …"
            aria-label="Søk i samtaler"
            className="h-8 w-full rounded-lg border border-line bg-bg pr-2 pl-8 text-[13px] outline-none focus:border-accent"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {loading && <Spinner className="m-4" />}
        {!loading && groups.length === 0 && <div className="p-4 text-center text-[13px] text-muted">{q ? "Ingen samtaler passer søket." : "Ingen samtaler ennå."}</div>}
        {groups.map(([label, list]) => (
          <div key={label} className="mb-2">
            <div className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">{label}</div>
            {list.map((c) => (
              <div key={c.id} className={cn("group flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-panel-2", c.id === currentId && "bg-panel-2")}>
                <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => onOpen(c.id)}>
                  <AgentAvatar icon={c.agent_icon} color={c.agent_color} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px]">{c.title ?? "Uten tittel"}</span>
                    <span className="block truncate text-[11.5px] text-muted">
                      {c.agent_name} · {c.source === "schedule" ? "planlagt · " : ""}
                      {timeAgo(c.updated_at)}
                    </span>
                  </span>
                </button>
                {c.source === "chat" && (
                  <IconButton label="Slett" size="sm" className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100" onClick={() => void onDelete(c.id)}>
                    <Trash2 className="size-3.5" />
                  </IconButton>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
