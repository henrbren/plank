import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Tegner lange lister litt om gangen. Flere rader kommer når bunnen av lista nærmer seg.
 * Tusenvis av rader på én gang gjør siden treg, også når bare noen få synes på skjermen.
 * `reset` er en nøkkel for utvalget. Når den endres, begynner lista på toppen igjen.
 */
export function useProgressive(total: number, reset: string, step = 120) {
  const [shown, setShown] = useState(step);
  useEffect(() => setShown(step), [reset, step]);
  const observer = useRef<IntersectionObserver | null>(null);
  // Ny ref per antall, så observeren ser etter på nytt når bunnen fortsatt synes etter at flere rader er tegnet.
  const sentinel = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect();
      if (!el) return;
      observer.current = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) setShown((n) => n + step);
      }, { rootMargin: "800px 0px" });
      observer.current.observe(el);
    },
    [step, shown],
  );
  useEffect(() => () => observer.current?.disconnect(), []);
  /** Sørger for at raden på plass `index` er tegnet, f.eks. når piltastene går forbi bunnen. */
  const showUpTo = useCallback((index: number) => setShown((n) => (index < n ? n : Math.ceil((index + 1) / step) * step)), [step]);
  return { shown: Math.min(shown, total), more: shown < total, sentinel, showUpTo };
}
