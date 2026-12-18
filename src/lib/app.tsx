import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";
import type { FocusContext, FocusView, Me, OrgSummary } from "@shared/types";
import { activeFocus, normalizeView, resolveFocus, type FocusLayer } from "@shared/workspace";
import { api } from "./api";

// ─── Sesjon ──────────────────────────────────────────────────────────────────

export function useMe() {
  return useQuery<Me>({ queryKey: ["me"], queryFn: () => api<Me>("/me"), retry: false, staleTime: 60_000 });
}

// ─── Organisasjon ────────────────────────────────────────────────────────────

interface OrgCtx {
  orgId: string;
  org: OrgSummary;
  me: Me;
  isAdmin: boolean;
  /** false = lesetilgang */
  canEdit: boolean;
  /** Bare utvalgte eiendommer/bygg */
  limited: boolean;
}
const OrgContext = createContext<OrgCtx | null>(null);

export function OrgProvider({ value, children }: { value: OrgCtx; children: ReactNode }) {
  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useOrg(): OrgCtx {
  const ctx = useContext(OrgContext);
  if (!ctx) throw new Error("useOrg må brukes inne i OrgProvider");
  return ctx;
}

/** Spørring mot /api/orgs/:orgId/... */
export function useOrgQuery<T>(path: string | null, options?: Partial<UseQueryOptions<T>>) {
  const { orgId } = useOrg();
  return useQuery<T>({
    queryKey: ["org", orgId, path],
    queryFn: () => api<T>(`/orgs/${orgId}${path}`),
    enabled: path != null,
    ...options,
  });
}

/** Kall mot /api/orgs/:orgId/... som invaliderer org-data etterpå */
export function useOrgApi() {
  const { orgId } = useOrg();
  const qc = useQueryClient();
  return useCallback(
    async <T,>(path: string, opts: Parameters<typeof api>[1] = {}, invalidate = true): Promise<T> => {
      const res = await api<T>(`/orgs/${orgId}${path}`, opts);
      if (invalidate) await qc.invalidateQueries({ queryKey: ["org", orgId] });
      return res;
    },
    [orgId, qc],
  );
}

// ─── Fokus: hva brukeren ser på (sendes som kontekst til agenten) ───────────

interface Registry {
  register: (key: string, layer: FocusLayer) => () => void;
  current: () => FocusContext;
}
const RegistryContext = createContext<Registry | null>(null);
const FocusCtxReact = createContext<{ focus: FocusContext } | null>(null);

export function FocusProvider({ children }: { children: ReactNode }) {
  const [focus, setFocus] = useState<FocusContext>({ type: "org" });
  const registry = useMemo<Registry>(() => {
    const layers = new Map<string, FocusLayer>();
    const current = () => resolveFocus(layers.values());
    return {
      current,
      register(key, layer) {
        layers.set(key, layer);
        setFocus(current());
        return () => {
          layers.delete(key);
          setFocus(current());
        };
      },
    };
  }, []);
  const value = useMemo(() => ({ focus }), [focus]);
  return <RegistryContext.Provider value={registry}><FocusCtxReact.Provider value={value}>{children}</FocusCtxReact.Provider></RegistryContext.Provider>;
}

export function useFocus() {
  const ctx = useContext(FocusCtxReact);
  if (!ctx) throw new Error("FocusProvider mangler");
  return ctx;
}

function useLayer(layer?: FocusLayer) {
  const registry = useContext(RegistryContext);
  const key = useId();
  // Filtre og radlister kan være nyopprettet ved hver rendering. Registrer bare endret innhold.
  const signature = JSON.stringify(layer);
  useLayoutEffect(() => {
    if (layer) return registry?.register(key, layer);
  }, [registry, key, signature]);
}

export function useSetFocus(type: FocusContext["type"], id?: string, label?: string, bim?: FocusContext["bim"], view?: FocusView) {
  useLayer({ type, id, label: label?.slice(0, 200), bim, view: view && normalizeView(view) });
}

/** Legger en liste oppå stedets fokus så lenge fanen er åpen. */
export function useFocusView(view?: FocusView, artifactId?: string) {
  useLayer(view && { view: normalizeView(view), artifactId });
}

// ─── Agentpanel ──────────────────────────────────────────────────────────────

interface AskOptions {
  agentId?: string;
  newConversation?: boolean;
  /** Fortsett i en samtale serveren allerede har laget (f.eks. et bygg fra studioet) */
  conversationId?: string;
}
type PendingQuestion = { text: string; opts: AskOptions; nonce: number; context: FocusContext | null };
interface PanelCtx {
  open: boolean;
  setOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  conversationId: string | null;
  setConversationId: (id: string | null) => void;
  agentId: string | null;
  setAgentId: (id: string | null) => void;
  /** Åpner panelet og sender en melding */
  ask: (text: string, opts?: AskOptions) => void;
  /** Åpne skrivefeltet for aktivt utvalg, også når panelet allerede er synlig. */
  focusInput: () => void;
  inputRequest: number;
  includeContext: boolean;
  setIncludeContext: (enabled: boolean) => void;
  pending: PendingQuestion | null;
  clearPending: (nonce: number) => void;
  /** Et svar ble ferdig mens panelet var lukket */
  unread: boolean;
  setUnread: (v: boolean) => void;
}
const PanelContext = createContext<PanelCtx | null>(null);

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string | null) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignorer */
  }
}

export function AgentPanelProvider({ orgId, children }: { orgId: string; children: ReactNode }) {
  const registry = useContext(RegistryContext);
  const [open, setOpenState] = useState(() => stored("plank-panel") !== "closed" && window.innerWidth >= 1100);
  const [conversationId, setConv] = useState<string | null>(() => stored(`plank-conv-${orgId}`));
  const [agentId, setAgent] = useState<string | null>(() => stored(`plank-agent-${orgId}`));
  const [includeContext, setIncludeContext] = useState(true);
  const [queue, setQueue] = useState<PendingQuestion[]>([]);
  const pending = queue[0] ?? null;
  const [unread, setUnread] = useState(false);
  const nonce = useRef(0);

  const setOpen = useCallback((v: boolean | ((p: boolean) => boolean)) => {
    setOpenState((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      store("plank-panel", next ? "open" : "closed");
      if (next) setUnread(false);
      return next;
    });
  }, []);
  const setConversationId = useCallback(
    (id: string | null) => {
      setConv(id);
      store(`plank-conv-${orgId}`, id);
    },
    [orgId],
  );
  const setAgentId = useCallback(
    (id: string | null) => {
      setAgent(id);
      store(`plank-agent-${orgId}`, id);
    },
    [orgId],
  );
  const ask = useCallback(
    (text: string, opts: AskOptions = {}) => {
      setOpen(true);
      // Ta med valget «Fjern kontekst» ved klikk, også når spørsmålet må vente.
      const context = includeContext && registry ? activeFocus(registry.current()) : null;
      const question = { text, opts, nonce: ++nonce.current, context };
      setQueue((prev) => [...prev, question]);
    },
    [setOpen, registry, includeContext],
  );
  const [inputRequest, requestInput] = useState(0);
  const focusInput = useCallback(() => {
    setOpen(true);
    setIncludeContext(true);
    requestInput((n) => n + 1);
  }, [setOpen]);
  const clearPending = useCallback((id: number) => {
    setQueue((prev) => (prev[0]?.nonce === id ? prev.slice(1) : prev));
  }, []);

  const value = useMemo(
    () => ({ open, setOpen, focusInput, inputRequest, conversationId, setConversationId, agentId, setAgentId, ask, includeContext, setIncludeContext, pending, clearPending, unread, setUnread }),
    [open, setOpen, focusInput, inputRequest, conversationId, setConversationId, agentId, setAgentId, ask, includeContext, pending, clearPending, unread],
  );
  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
}

export function useAgentPanel() {
  const ctx = useContext(PanelContext);
  if (!ctx) throw new Error("AgentPanelProvider mangler");
  return ctx;
}

// ─── Tema ────────────────────────────────────────────────────────────────────

export type ThemeChoice = "system" | "light" | "dark";

export function useTheme(): [ThemeChoice, (t: ThemeChoice) => void, "light" | "dark"] {
  const [choice, setChoice] = useState<ThemeChoice>(() => (stored("plank-theme") as ThemeChoice) || "system");
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const fn = () => setSystemDark(mq.matches);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, []);
  const set = useCallback((t: ThemeChoice) => {
    setChoice(t);
    store("plank-theme", t === "system" ? null : t);
    if (t === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
    window.dispatchEvent(new CustomEvent("plank:theme"));
  }, []);
  const effective = choice === "system" ? (systemDark ? "dark" : "light") : choice;
  return [choice, set, effective];
}

/** Effektivt tema (lytter på endringer) */
export function useEffectiveTheme(): "light" | "dark" {
  const read = (): "light" | "dark" => {
    const t = document.documentElement.dataset.theme;
    if (t === "light" || t === "dark") return t;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  };
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const fn = () => setTheme(read());
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", fn);
    window.addEventListener("plank:theme", fn);
    return () => {
      mq.removeEventListener("change", fn);
      window.removeEventListener("plank:theme", fn);
    };
  }, []);
  return theme;
}
