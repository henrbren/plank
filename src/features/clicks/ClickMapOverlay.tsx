import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { MousePointerClick, X } from "lucide-react";
import type { ClickMap } from "@shared/types";
import { api } from "@/lib/api";
import { pagePattern } from "./ClickRecorder";
import { pageName } from "./pageNames";

type Spot = ClickMap["spots"][number];

function find(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

/** Plasserer et punkt på elementet det ble klikket på. Uten treff brukes punktet i vinduet. */
function place(spot: Spot): { x: number; y: number; approx: boolean } | null {
  const el = spot.selector ? find(spot.selector) : null;
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    return { x: r.left + (spot.rx ?? 0.5) * r.width, y: r.top + (spot.ry ?? 0.5) * r.height, approx: false };
  }
  return { x: spot.vx * window.innerWidth, y: spot.vy * window.innerHeight, approx: true };
}

/** Klikkart over siden som vises. Bare for plattformadmin, lastes ikke for kundene. */
export default function ClickMapOverlay({ orgId, userId, onClose }: { orgId: string; userId: string | null; onClose: () => void }) {
  const { pathname } = useLocation();
  const path = pagePattern(pathname);
  const [who, setWho] = useState<string | null>(userId);
  const data = useQuery({
    queryKey: ["clickmap", orgId, path, who],
    queryFn: () => api<ClickMap>(`/orgs/${orgId}/clicks?path=${encodeURIComponent(path)}${who ? `&user=${encodeURIComponent(who)}` : ""}`),
    staleTime: 60_000,
  });
  const [, setTick] = useState(0);

  useEffect(() => {
    let frame = 0;
    const bump = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTick((t) => t + 1));
    };
    window.addEventListener("scroll", bump, true);
    window.addEventListener("resize", bump);
    const timer = window.setInterval(bump, 1000);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", bump, true);
      window.removeEventListener("resize", bump);
      window.clearInterval(timer);
    };
  }, []);

  const map = data.data;
  const spots = map?.spots ?? [];
  const max = Math.max(1, ...spots.map((s) => s.n));
  const top = spots.filter((s) => s.label).slice(0, 8);

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[60]">
      {spots.map((s, i) => {
        const at = place(s);
        if (!at) return null;
        const w = s.n / max;
        const size = 18 + 46 * Math.sqrt(w);
        return (
          <div
            key={`${s.selector ?? "v"}:${i}`}
            className="absolute flex items-center justify-center rounded-full"
            style={{
              left: at.x - size / 2,
              top: at.y - size / 2,
              width: size,
              height: size,
              background: `radial-gradient(circle, rgba(239, 68, 68, ${0.45 + 0.45 * w}) 0%, rgba(249, 115, 22, ${0.25 + 0.3 * w}) 45%, rgba(249, 115, 22, 0) 72%)`,
              outline: at.approx ? "1px dashed rgba(239, 68, 68, 0.5)" : undefined,
            }}
          >
            {s.n > 1 && <span className="text-[10.5px] font-semibold text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">{s.n}</span>}
          </div>
        );
      })}

      <div className="pointer-events-auto absolute right-4 bottom-20 w-80 rounded-xl border border-line bg-panel p-3 text-[12.5px] shadow-pop">
        <div className="flex items-center gap-2">
          <MousePointerClick className="size-4 text-bad" />
          <span className="flex-1 font-semibold">Klikkart</span>
          <button type="button" onClick={onClose} className="rounded p-0.5 text-muted hover:text-ink" aria-label="Lukk klikkartet">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 truncate text-muted" title={path}>
          {pageName(path)} · siste 30 dager
        </div>
        <select
          className="mt-2 w-full rounded-md border border-line bg-panel px-2 py-1"
          value={who ?? ""}
          onChange={(e) => setWho(e.target.value || null)}
        >
          <option value="">Alle brukere</option>
          {(map?.users ?? []).map((u) => (
            <option key={u.id} value={u.id}>
              {u.email} ({u.n})
            </option>
          ))}
          {who && !(map?.users ?? []).some((u) => u.id === who) && <option value={who}>Denne brukeren</option>}
        </select>
        {data.isLoading ? (
          <p className="mt-2 text-muted">Laster …</p>
        ) : !map || map.total === 0 ? (
          <p className="mt-2 text-muted">Ingen klikk på denne siden ennå.</p>
        ) : (
          <>
            <p className="mt-2 text-ink-2">{map.total} klikk på denne siden. Stiplede punkter fant ikke elementet og står der i vinduet det ble klikket.</p>
            {top.length > 0 && (
              <ol className="mt-2 space-y-0.5">
                {top.map((s, i) => (
                  <li key={`${s.selector}:${i}`} className="flex gap-2">
                    <span className="min-w-0 flex-1 truncate">{s.label}</span>
                    <span className="tabular-nums text-muted">{s.n}</span>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
        {map && map.pages.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-muted">Mest brukte sider</summary>
            <ol className="mt-1 space-y-0.5">
              {map.pages.map((p) => (
                <li key={p.path} className="flex gap-2">
                  <span className="min-w-0 flex-1 truncate" title={p.path}>
                    {pageName(p.path)}
                  </span>
                  <span className="tabular-nums text-muted">{p.n}</span>
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </div>,
    document.body,
  );
}
