import { marked } from "marked";
import DOMPurify from "dompurify";

marked.setOptions({ gfm: true, breaks: false });

// Tillat plank://-lenker gjennom sanitering
const ALLOWED_URI = /^(?:(?:https?|mailto|tel|plank):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

/**
 * Bilder fra andre domener lastes ikke. Nettleseren henter et bilde så snart svaret vises,
 * så en adresse som agenten er lurt til å skrive (f.eks. fra et dokument), kunne sendt data ut.
 */
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName !== "IMG") return;
  const src = node.getAttribute("src") ?? "";
  let local = false;
  try {
    const url = new URL(src, window.location.href);
    local = url.origin === window.location.origin || url.protocol === "data:" || url.protocol === "blob:";
  } catch {
    local = false;
  }
  if (local) return;
  const alt = node.getAttribute("alt") || "bilde";
  node.replaceWith(document.createTextNode(`[${alt}]`));
});

export function renderMarkdown(md: string): string {
  const html = marked.parse(md, { async: false }) as string;
  return DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP: ALLOWED_URI, ADD_ATTR: ["target"] });
}
