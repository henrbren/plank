import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import type { ClickInput, PageViewInput } from "@shared/types";

const INTERACTIVE =
  "a,button,input,select,textarea,label,summary,[role=button],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=link],[role=treeitem]";
/** Holder nettleseren og databasen lette: få sendinger, få klikk per visning */
const FLUSH_MS = 30_000;
const BATCH = 50;
const MAX_PER_VIEW = 300;
/** Som i Google Analytics: ny økt etter 30 minutter uten aktivitet */
const SESSION_IDLE_MS = 30 * 60 * 1000;
const SESSION_KEY = "plank_session";

let saved: { id: string; last: number } | null = null;

/** Økten i denne fanen. Overlever omlasting via sessionStorage. fresh når den forrige gikk ut. */
function session(): { id: string; fresh: boolean } {
  const t = Date.now();
  if (!saved) {
    try {
      saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as typeof saved;
    } catch {
      // Ødelagt verdi eller ingen lagring gir ny økt
    }
  }
  const fresh = !saved || t - saved.last >= SESSION_IDLE_MS;
  saved = { id: fresh ? crypto.randomUUID() : saved!.id, last: t };
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(saved));
  } catch {
    // Uten lagring varer økten så lenge siden er åpen
  }
  return { id: saved.id, fresh };
}

/** Sidemønster der id-er er byttet ut, så alle byggsider havner på samme kart */
export function pagePattern(pathname: string): string {
  return pathname
    .split("/")
    .map((seg) => (/^[a-z]{2,5}_[0-9a-z]{8,}$/.test(seg) ? ":id" : seg))
    .join("/")
    .slice(0, 200);
}

/** Kort CSS-sti til elementet. Stopper ved en stabil id. */
export function selectorOf(el: Element): string | null {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== document.body && parts.length < 12) {
    if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
      parts.unshift(`#${node.id}`);
      break;
    }
    const parent: Element | null = node.parentElement;
    if (!parent) break;
    const tag = node.tagName.toLowerCase();
    const same = Array.from(parent.children).filter((c) => c.tagName === node!.tagName);
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
    node = parent;
  }
  if (parts.length === 0) return null;
  const path = (parts[0]!.startsWith("#") ? "" : "body > ") + parts.join(" > ");
  return path.length <= 400 ? path : null;
}

/** Teksten på knappen eller lenken. Aldri innholdet i et felt. */
function labelOf(el: Element, interactive: boolean): string | null {
  const aria = el.getAttribute("aria-label") ?? el.getAttribute("title");
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return (aria ?? el.getAttribute("placeholder") ?? el.tagName.toLowerCase()).slice(0, 60);
  }
  if (!interactive) return aria?.slice(0, 60) ?? null;
  const text = (aria ?? (el instanceof HTMLElement ? el.innerText : el.textContent) ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 60) : null;
}

const unit = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;

/**
 * Registrerer kundens klikk og sidevisninger for klikkartet og adferdsanalysen til plattformadmin.
 * Alt sendes samlet, ikke per klikk eller side.
 */
export function ClickRecorder({ orgId }: { orgId: string }) {
  const { pathname } = useLocation();
  const views = useRef<PageViewInput[]>([]);
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    const path = pagePattern(pathname);
    if (path === lastPath.current) return;
    lastPath.current = path;
    views.current.push({ path, session: session().id, at: Date.now() });
  }, [pathname]);

  useEffect(() => {
    const queue: ClickInput[] = [];
    let count = 0;
    let last = 0;
    const flush = () => {
      if (queue.length === 0 && views.current.length === 0) return;
      const events = queue.splice(0, BATCH);
      const pages = views.current.splice(0, BATCH);
      void fetch(`/api/orgs/${orgId}/clicks`, {
        method: "POST",
        keepalive: true,
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-plank": "1" },
        body: JSON.stringify({ events, views: pages, sent: Date.now() }),
      }).catch(() => undefined);
    };
    const onClick = (e: MouseEvent) => {
      if (count >= MAX_PER_VIEW || !(e.target instanceof Element)) return;
      const t = Date.now();
      if (t - last < 150) return;
      last = t;
      const hit = e.target.closest(INTERACTIVE);
      const el = hit ?? e.target;
      const rect = el.getBoundingClientRect();
      queue.push({
        path: pagePattern(location.pathname),
        selector: selectorOf(el),
        label: labelOf(el, Boolean(hit)),
        rx: rect.width > 0 ? unit((e.clientX - rect.left) / rect.width) : null,
        ry: rect.height > 0 ? unit((e.clientY - rect.top) / rect.height) : null,
        vx: unit(e.clientX / window.innerWidth),
        vy: unit(e.clientY / window.innerHeight),
      });
      count += 1;
      session();
      if (queue.length >= BATCH) flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") return flush();
      // Tilbake etter lang pause: ny økt som starter på siden som står åpen
      const current = session();
      if (current.fresh && lastPath.current) views.current.push({ path: lastPath.current, session: current.id, at: Date.now() });
    };
    document.addEventListener("click", onClick, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    const timer = window.setInterval(flush, FLUSH_MS);
    return () => {
      flush();
      document.removeEventListener("click", onClick, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      window.clearInterval(timer);
    };
  }, [orgId]);
  return null;
}
