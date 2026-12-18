import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import { Brain, Check, ChevronRight, CircleAlert, Crosshair, FileText, Globe, LoaderCircle, RotateCcw } from "lucide-react";
import type { ContentBlock, DocumentPoint, EntityLink, FocusContext, StoredMessage } from "@shared/types";
import { focusSummary } from "@shared/workspace";
import { cn } from "@/components/ui";
import { AgentAvatar, ENTITY_ICONS, agentColor } from "@/components/domain";
import { entityPath, resolvePlankHref } from "@/lib/format";
import { renderMarkdown } from "@/lib/markdown";
import { plainQuote, showPoint } from "@/features/documents/point";

// ─── Visningsmodell ──────────────────────────────────────────────────────────

export type Part =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; id: string; name: string; label: string; status: "running" | "ok" | "error"; summary?: string; link?: EntityLink; point?: DocumentPoint };

export type Item = { kind: "user"; id: string; text: string; context: FocusContext | null } | { kind: "assistant"; id: string; parts: Part[]; error?: string };

const TOOL_LABELS: Record<string, (i: any) => string> = {
  search_documents: (i) => `Søker i dokumenter etter «${i.query ?? ""}»`,
  read_document: () => "Leser dokument",
  read_view: () => "Leser utvalget",
  list_documents: () => "Lister dokumenter",
  update_document: () => "Oppdaterer dokument",
  list_document_tags: () => "Henter dokumentmappene",
  save_document_tag: (i) => (i.tag_id ? "Endrer en mappe" : `Lager mappen «${i.name ?? ""}»`),
  tag_documents: (i) => (i.remove ? "Tar dokumenter ut av en mappe" : `Legger dokumenter i ${i.tag_name ? `«${i.tag_name}»` : "en mappe"}`),
  get_portfolio: () => "Henter porteføljen",
  get_location: () => "Henter plassering",
  create_location: (i) => `Oppretter «${i.name ?? ""}»`,
  update_location: (i) => (i.fields?.property_id ? "Flytter bygget" : "Oppdaterer plassering"),
  delete_location: () => "Sletter plassering",
  open_in_app: () => "Viser vei",
  show_in_document: () => "Viser stedet i dokumentet",
  list_components: () => "Søker etter komponenter",
  get_component: () => "Henter komponent",
  save_component: (i) => (i.component_id ? "Oppdaterer komponent" : `Registrerer «${i.name ?? "komponent"}»`),
  update_modules: (i) => `Setter opp ${i.module ?? "delen"}`,
  desk_today: () => "Leser utleie",
  desk_case: () => "Leser en utleiesak",
  desk_act: () => "Gjør neste i utleie",
  create_lease: (i) => `Legger inn ${i.tenant_name ?? i.unit_name ?? "i utleie"}`,
  update_lease: () => "Endrer leieforholdet",
  delete_lease: () => "Fjerner fra utleie",
  list_tasks: () => "Henter oppgaver",
  create_task: (i) => `Oppretter oppgave «${i.title ?? ""}»`,
  update_task: () => "Oppdaterer oppgave",
  create_artifact: (i) => `Bygger siden «${i.title ?? ""}»`,
  update_artifact: () => "Oppdaterer siden",
  create_pdf_report: (i) => `Lager PDF-rapporten «${i.title ?? ""}»`,
  get_artifact: () => "Leser siden",
  list_artifacts: () => "Lister sider",
  place_artifact: (i) => (i.place_type === "none" ? "Løsner siden fra stedet" : i.som_fane ? "Legger siden som fane" : "Knytter siden til stedet"),
  create_parts: (i) => `Legger inn ${Array.isArray(i.parts) ? i.parts.length : ""} seksjoner`,
  pin_artifact_sidebar: (i) => (i.show === false ? "Tar siden ut av sidemenyen" : "Legger siden i sidemenyen"),
  laft_status: () => "Sjekker LAFT",
  laft_buildings: () => "Henter bygg fra LAFT",
  laft_building: () => "Henter etasjer fra LAFT",
  laft_work_orders: () => "Henter arbeidsordrer fra LAFT",
  laft_work_order: () => "Leser arbeidsordre i LAFT",
  laft_dashboard: () => "Henter LAFT-dashbord",
  laft_calendar: () => "Henter LAFT-kalender",
  laft_documents: () => "Leser dokumentarkivet i LAFT",
  laft_search: (i) => `Søker i LAFT etter «${i.query ?? ""}»`,
  laft_schema: () => "Slår opp i LAFT-skjemaet",
  laft_query: () => "Spør LAFT",
  laft_import_buildings: () => "Henter bygg fra LAFT",
  laft_import_documents: () => "Henter dokumenter fra LAFT",
  laft_create_work_order: () => "Oppretter arbeidsordre i LAFT",
  laft_comment_work_order: () => "Kommenterer i LAFT",
  laft_update_work_order: () => "Oppdaterer arbeidsordre i LAFT",
  boligmappa_oversikt: () => "Henter Boligmappa",
  boligmappa_synk: () => "Synker Boligmappa",
  boligmappa_import: () => "Henter fra Boligmappa",
  boligmappa_documents: () => "Leser dokumenter i Boligmappa",
  ifc_overview: () => "Henter BIM-modeller",
  query_ifc_elements: (i) => `Spør BIM-modellen${i.ifc_type ? ` (${i.ifc_type})` : ""}`,
  send_email: (i) => `Sender e-post «${i.subject ?? ""}»`,
  web_search: (i) => `Søker på nettet${i.query ? ` etter «${i.query}»` : ""}`,
  list_help: () => "Leser hjelpesenteret",
  get_help: (i) => `Leser hjelpeartikkelen «${i.slug ?? ""}»`,
  save_help: (i) => `Oppdaterer hjelpen «${i.title ?? i.slug ?? ""}»`,
  capture_screen: (i) => `Tar skjermbilde av ${i.path ?? "siden"}`,
};

export function toolLabel(name: string, input: unknown): string {
  try {
    return TOOL_LABELS[name]?.((input ?? {}) as Record<string, unknown>) ?? name;
  } catch {
    return name;
  }
}

const LINK_TOOLS: Record<string, EntityLink["type"]> = {
  create_task: "task",
  update_task: "task",
  create_artifact: "artifact",
  update_artifact: "artifact",
  place_artifact: "artifact",
  pin_artifact_sidebar: "artifact",
  save_component: "component",
  read_document: "document",
  update_document: "document",
  create_pdf_report: "document",
  get_component: "component",
};

function linkFromResult(name: string, input: any, content: unknown): EntityLink | undefined {
  const type = LINK_TOOLS[name];
  if (!type) return undefined;
  const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
  const id =
    input?.document_id ??
    input?.artifact_id ??
    input?.task_id ??
    input?.component_id ??
    /"(?:id|artifact_id)":"([a-z]{3}_[a-z0-9]+)"/.exec(text)?.[1];
  if (!id) return undefined;
  return { type, id, label: toolLabel(name, input) };
}

function pointFromResult(input: any, text: string): DocumentPoint | undefined {
  if (!input?.document_id) return undefined;
  let res: { page?: number | null; shown?: string | null } = {};
  try {
    res = JSON.parse(text);
  } catch {
    /* eldre svar uten JSON */
  }
  return { document_id: String(input.document_id), quote: res.shown ?? String(input.quote ?? ""), page: res.page ?? null, note: input.note ? String(input.note) : null };
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: any) => c?.text ?? "").join(" ");
  return "";
}

/** Gjør lagrede API-meldinger om til visningselementer */
export function toItems(messages: StoredMessage[]): Item[] {
  const items: Item[] = [];
  const toolIndex = new Map<string, Part & { type: "tool" }>();
  let current: (Item & { kind: "assistant" }) | null = null;

  for (const m of messages) {
    if (m.role === "user") {
      const results = m.content.filter((b) => b.type === "tool_result") as Extract<ContentBlock, { type: "tool_result" }>[];
      for (const r of results) {
        const part = toolIndex.get(r.tool_use_id);
        if (part) {
          part.status = r.is_error ? "error" : "ok";
          const txt = resultText(r.content);
          part.summary = r.is_error ? txt.replace(/^Feil:\s*/, "").slice(0, 140) : undefined;
          part.link = r.is_error ? undefined : linkFromResult(part.name, (part as any).input, r.content);
          if (part.name === "show_in_document" && !r.is_error) part.point = pointFromResult((part as any).input, txt);
        }
      }
      const texts = m.content.filter((b) => b.type === "text").map((b) => String((b as { text: string }).text));
      const userText = texts.filter((t) => !t.startsWith("<kontekst>")).join("\n").trim();
      if (userText) {
        items.push({ kind: "user", id: m.id, text: userText, context: m.context });
        current = null;
      }
      continue;
    }
    if (!current) {
      current = { kind: "assistant", id: m.id, parts: [] };
      items.push(current);
    }
    for (const b of m.content) {
      if (b.type === "text" && (b as { text: string }).text) current.parts.push({ type: "text", text: (b as { text: string }).text });
      else if (b.type === "thinking" && (b as { thinking: string }).thinking) current.parts.push({ type: "thinking", text: (b as { thinking: string }).thinking });
      else if (b.type === "tool_use" || b.type === "server_tool_use") {
        const tb = b as { id: string; name: string; input: unknown };
        const part = { type: "tool" as const, id: tb.id, name: tb.name, label: toolLabel(tb.name, tb.input), status: (b.type === "server_tool_use" ? "ok" : "running") as "running" | "ok" | "error", input: tb.input };
        toolIndex.set(tb.id, part);
        current.parts.push(part);
      }
    }
  }
  // Verktøy uten resultat (avbrutt) vises som feil
  for (const p of toolIndex.values()) if (p.status === "running") p.status = "error";
  return items;
}

// ─── Komponenter ─────────────────────────────────────────────────────────────

export function Markdown({ text, orgId, streaming }: { text: string; orgId: string; streaming?: boolean }) {
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderMarkdown(text), [text]);

  useEffect(() => {
    if (streaming) return;
    for (const pre of ref.current?.querySelectorAll("pre") ?? []) {
      if (pre.querySelector(".code-copy")) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "code-copy";
      button.textContent = "Kopier";
      pre.appendChild(button);
    }
  }, [html, streaming]);

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const copy = (e.target as HTMLElement).closest<HTMLButtonElement>(".code-copy");
    if (copy) {
      const code = copy.parentElement?.querySelector("code")?.textContent ?? "";
      void navigator.clipboard.writeText(code).then(() => {
        copy.textContent = "Kopiert";
        setTimeout(() => (copy.textContent = "Kopier"), 1400);
      });
      return;
    }
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    const href = a.getAttribute("href") ?? "";
    const internal = resolvePlankHref(orgId, href);
    if (internal) {
      e.preventDefault();
      navigate(internal);
    } else if (/^https?:/.test(href)) {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    }
  };
  return <div ref={ref} className={cn("prose-plank text-[14px]", streaming && "typing-caret")} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

function ToolStep({ part, orgId }: { part: Extract<Part, { type: "tool" }>; orgId: string }) {
  const navigate = useNavigate();
  const Icon = part.link ? ENTITY_ICONS[part.link.type] : null;
  return (
    <div className="flex min-h-7 items-center gap-2 text-[12.5px]">
      <span className="flex size-4 shrink-0 items-center justify-center">
        {part.status === "running" ? (
          <LoaderCircle className="size-3.5 animate-spin text-accent" />
        ) : part.status === "error" ? (
          <CircleAlert className="size-3.5 text-bad" />
        ) : part.name === "web_search" ? (
          <Globe className="size-3.5 text-muted" />
        ) : (
          <Check className="size-3.5 text-ok" />
        )}
      </span>
      <span className={cn("min-w-0 flex-1 truncate", part.status === "running" ? "shimmer-text" : "text-ink-2")} title={part.label}>
        {part.label}
        {part.summary && <span className={cn("ml-1.5", part.status === "error" ? "text-bad" : "text-muted")}>· {part.summary}</span>}
      </span>
      {part.link && part.status !== "running" && (
        <button
          onClick={() => navigate(entityPath(orgId, part.link!.type, part.link!.id))}
          className="flex shrink-0 items-center gap-1 rounded-md border border-line bg-panel px-1.5 py-0.5 text-[11.5px] text-ink-2 hover:border-line-strong hover:text-ink"
        >
          {Icon && <Icon className="size-3" />}
          Åpne
        </button>
      )}
    </div>
  );
}

/** Stedet agenten pekte på. Klikk blar dokumentet dit igjen. */
function PointStep({ part, orgId }: { part: Extract<Part, { type: "tool" }>; orgId: string }) {
  const navigate = useNavigate();
  const p = part.point;
  return (
    <button
      type="button"
      disabled={!p}
      onClick={() => {
        if (p && !showPoint(p, { remember: true })) navigate(`/o/${orgId}/documents/${p.document_id}`);
      }}
      className="my-1.5 flex w-full items-start gap-2.5 rounded-xl border border-accent/30 bg-accent-soft/30 px-3 py-2 text-left transition-colors hover:border-accent/60 hover:bg-accent-soft/60 disabled:cursor-default"
    >
      {p ? <Crosshair className="mt-0.5 size-3.5 shrink-0 text-accent" /> : <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-accent" />}
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-semibold text-accent">
          {p ? (p.page ? `Side ${p.page}` : "I dokumentet") : "Finner stedet …"}
          {p?.note && <span className="font-normal text-ink-2"> · {p.note}</span>}
        </span>
        {p && <span className="mt-0.5 line-clamp-2 block text-[12.5px] text-ink-2">«{plainQuote(p.quote)}»</span>}
      </span>
    </button>
  );
}

function ToolGroup({ parts, orgId, live }: { parts: Extract<Part, { type: "tool" }>[]; orgId: string; live: boolean }) {
  const running = parts.find((p) => p.status === "running");
  const failed = parts.filter((p) => p.status === "error").length;
  const [open, setOpen] = useState(false);
  const linked = parts.filter((p) => p.link && /^(create|update|save|delete|open)_/.test(p.name));
  const expanded = open || parts.length <= 2;
  const shown = expanded ? parts : running ? [running] : linked;
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-line bg-panel-2/40">
      {parts.length > 2 && (
        <button type="button" onClick={() => setOpen((o) => !o)} className="flex min-h-8 w-full items-center gap-2 px-2.5 text-[12.5px] text-ink-2 hover:bg-panel-2 hover:text-ink">
          <span className="flex size-4 items-center justify-center">
            {running ? <LoaderCircle className="size-3.5 animate-spin text-accent" /> : <ChevronRight className={cn("size-3.5 text-muted transition-transform", open && "rotate-90")} />}
          </span>
          <span className={cn(running && live && "shimmer-text")}>{running ? `Jobber · ${parts.length} steg` : `${parts.length} steg`}</span>
          {failed > 0 && <span className="text-bad">· {failed} feilet</span>}
        </button>
      )}
      {shown.length > 0 && (
        <div className={cn("px-2.5 py-0.5", parts.length > 2 && "border-t border-line")}>
          {shown.map((p) => (
            <ToolStep key={p.id} part={p} orgId={orgId} />
          ))}
        </div>
      )}
    </div>
  );
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-1">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 text-[12.5px] text-muted hover:text-ink">
        <Brain className="size-3.5" />
        <span>Tankegang</span>
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
      </button>
      {open && <div className="mt-1.5 ml-1.5 border-l-2 border-line pl-3 text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted">{text}</div>}
    </div>
  );
}

function elapsedLabel(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/**
 * Standardvisning for at AI jobber: pulserende prikk, hva den gjør nå og hvor lenge den har holdt på.
 * Brukes nederst i svar som strømmer og ellers der AI behandler noe brukeren venter på.
 */
export function AiWorking({ label, since, className }: { label: string; since?: number; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since == null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  const seconds = since == null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
  return (
    <div role="status" aria-live="polite" className={cn("flex h-7 items-center gap-2.5 text-[12.5px]", className)}>
      <span className="ai-orb" aria-hidden />
      <span className="shimmer-text font-medium">{label} …</span>
      {seconds >= 3 && <span className="text-muted tabular-nums">{elapsedLabel(seconds)}</span>}
    </div>
  );
}

/** Hva en tur som strømmer holder på med. Et verktøy som kjører viser det selv. */
function workPhase(parts: Part[]): string | null {
  const last = parts[parts.length - 1];
  if (!last || last.type === "thinking") return "Tenker";
  if (last.type === "text") return last.text.trim() ? "Skriver" : "Tenker";
  if (last.status === "running") return null;
  return "Ser på resultatet";
}

/** Viser én assistenttur: tankegang, verktøysteg og tekst i riktig rekkefølge */
export function AssistantTurn({
  item,
  orgId,
  live,
  agent,
  actions,
  onRetry,
}: {
  item: Item & { kind: "assistant" };
  orgId: string;
  live?: boolean;
  /** Vises øverst i turen */
  agent?: { name: string; icon?: string | null; color?: string | null };
  /** Knapper som vises når musa er over turen */
  actions?: ReactNode;
  onRetry?: () => void;
}) {
  // Svaret som strømmer monteres på nytt for hver tur, så monteringstiden er når turen startet
  const [startedAt] = useState(() => Date.now());
  const phase = live ? workPhase(item.parts) : null;

  // Grupper påfølgende verktøy-deler
  const groups: (Part | Extract<Part, { type: "tool" }>[])[] = [];
  for (const p of item.parts) {
    const last = groups[groups.length - 1];
    if (p.type === "tool" && p.name === "show_in_document" && p.status !== "error") {
      groups.push(p);
    } else if (p.type === "tool") {
      if (Array.isArray(last)) last.push(p);
      else groups.push([p]);
    } else if (p.type === "thinking" && Array.isArray(last)) {
      // tanker mellom verktøykall vises ikke separat – hold gruppen samlet
      continue;
    } else groups.push(p);
  }
  const lastIdx = groups.length - 1;
  return (
    <div className="group/turn flex flex-col">
      {agent && (
        <div className="mb-1.5 flex items-center gap-2">
          <AgentAvatar icon={agent.icon} color={agent.color} size="xs" />
          <span className="text-[12.5px] font-medium text-ink-2">{agent.name}</span>
        </div>
      )}
      {groups.map((g, i) =>
        Array.isArray(g) ? (
          <ToolGroup key={i} parts={g} orgId={orgId} live={Boolean(live)} />
        ) : g.type === "thinking" ? (
          <Thinking key={i} text={g.text} />
        ) : g.type === "text" ? (
          <Markdown key={i} text={g.text} orgId={orgId} streaming={live && i === lastIdx} />
        ) : g.type === "tool" ? (
          <PointStep key={i} part={g} orgId={orgId} />
        ) : null,
      )}
      {phase && <AiWorking label={phase} since={startedAt} className="mt-1" />}
      {item.error && (
        <div className="mt-2 flex items-start gap-2.5 rounded-xl border border-bad/20 bg-bad-soft px-3 py-2.5 text-[13px] text-bad">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 flex-1">{item.error}</span>
          {onRetry && (
            <button type="button" onClick={onRetry} className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium hover:bg-bad/10">
              <RotateCcw className="size-3.5" />
              Prøv igjen
            </button>
          )}
        </div>
      )}
      {actions && !live && <div className="mt-1 flex items-center gap-0.5 opacity-100 transition-opacity lg:opacity-0 lg:group-hover/turn:opacity-100 lg:focus-within:opacity-100">{actions}</div>}
    </div>
  );
}

const ATTACHMENT_LINE = /^- \[(.+)\]\(plank:\/\/document\/([A-Za-z0-9_-]+)\)$/;

/** Vedlegg legges til nederst i meldingen som «Vedlegg:» og en markdown-liste */
function splitAttachments(text: string): { body: string; files: { name: string; id: string }[] } {
  const at = text.lastIndexOf("\n\nVedlegg:\n");
  if (at < 0) return { body: text, files: [] };
  const lines = text.slice(at + "\n\nVedlegg:\n".length).split("\n");
  const files = lines.map((l) => ATTACHMENT_LINE.exec(l.trim())).filter((m): m is RegExpExecArray => Boolean(m)).map((m) => ({ name: m[1]!, id: m[2]! }));
  if (files.length !== lines.length) return { body: text, files: [] };
  return { body: text.slice(0, at), files };
}

export function UserBubble({ item, color, actions }: { item: Item & { kind: "user" }; color?: string | null; actions?: ReactNode }) {
  const tone = color ? agentColor(color) : null;
  const ContextIcon = item.context ? ENTITY_ICONS[item.context.type] ?? Crosshair : null;
  const summary = item.context ? focusSummary(item.context) : null;
  const navigate = useNavigate();
  const { orgId } = useParams();
  const { body, files } = useMemo(() => splitAttachments(item.text), [item.text]);
  return (
    <div className="group/user flex flex-col items-end">
      {summary && (
        <div className="mb-1 flex max-w-[88%] items-center gap-1 text-[11.5px] text-muted">
          {ContextIcon && <ContextIcon className="size-3 shrink-0" />}
          <span className="truncate" title={summary.label}>{summary.label}</span>
          {summary.count && <span className="shrink-0">· {summary.count}</span>}
        </div>
      )}
      <div
        className={cn("max-w-[88%] rounded-2xl rounded-br-md px-3.5 py-2 text-[14px] break-words whitespace-pre-wrap", !tone && "bg-panel-3")}
        style={tone ? { background: tone.bg, color: tone.fg } : undefined}
      >
        {body}
      </div>
      {files.length > 0 && (
        <div className="mt-1.5 flex max-w-[88%] flex-wrap justify-end gap-1.5">
          {files.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => orgId && navigate(entityPath(orgId, "document", f.id))}
              className="flex max-w-[220px] items-center gap-1.5 rounded-lg border border-line bg-panel px-2 py-1 text-[12px] text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <FileText className="size-3.5 shrink-0 text-muted" />
              <span className="truncate">{f.name}</span>
            </button>
          ))}
        </div>
      )}
      {actions && <div className="mt-1 flex items-center gap-0.5 opacity-100 transition-opacity lg:opacity-0 lg:group-hover/user:opacity-100 lg:focus-within:opacity-100">{actions}</div>}
    </div>
  );
}

/** Liten handlingsknapp under en melding */
export function MessageAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-panel-2 hover:text-ink [&>svg]:size-3.5">
      {children}
    </button>
  );
}

/** Teksten i en tur som markdown, til kopiering */
export function turnText(item: Item): string {
  if (item.kind === "user") return item.text;
  return item.parts
    .filter((p): p is Extract<Part, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join("\n\n")
    .trim();
}
