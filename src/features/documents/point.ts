import type { DocumentPoint } from "@shared/types";

type Listener = (point: DocumentPoint) => boolean;

const listeners = new Set<Listener>();
let pending: DocumentPoint | null = null;

/**
 * Sender et sted i et dokument til visningen som har dokumentet åpent.
 * Med `remember` tas stedet vare på til dokumentet åpnes, f.eks. etter klikk i agentpanelet.
 */
export function showPoint(point: DocumentPoint, opts: { remember?: boolean } = {}): boolean {
  for (const listener of listeners) if (listener(point)) return true;
  if (opts.remember) pending = point;
  return false;
}

export function onPoint(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Stedet som ventet på at dokumentet skulle åpnes */
export function takePendingPoint(documentId: string): DocumentPoint | null {
  if (pending?.document_id !== documentId) return null;
  const point = pending;
  pending = null;
  return point;
}

/** Utdraget uten markdown-tegn, til visning */
export function plainQuote(text: string): string {
  return text.replace(/[*_#|`>]+/g, " ").replace(/\s+/g, " ").trim();
}

const LETTER = /[\p{L}\p{N}]/u;

/**
 * Finner utdraget i teksten under `root` som et Range, uten å bry seg om store bokstaver,
 * tegnsetting og markdown. Samme sammenligning som serveren bruker for å finne siden.
 */
export function findQuoteRange(root: Node, quote: string): Range | null {
  const needle = [...quote].filter((ch) => LETTER.test(ch)).join("").toLowerCase();
  if (needle.length < 4) return null;
  const nodes: Text[] = [];
  const at: [number, number][] = [];
  let flat = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text;
    const idx = nodes.push(node) - 1;
    const data = node.data;
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]!;
      if (!LETTER.test(ch)) continue;
      flat += ch.toLowerCase();
      at.push([idx, i]);
    }
  }
  const hit = flat.indexOf(needle);
  if (hit === -1) return null;
  const [si, so] = at[hit]!;
  const [ei, eo] = at[hit + needle.length - 1]!;
  const range = document.createRange();
  range.setStart(nodes[si]!, so);
  range.setEnd(nodes[ei]!, eo + 1);
  return range;
}
