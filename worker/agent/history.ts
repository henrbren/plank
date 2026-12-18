import { ClaudeError, type ClaudeMessage } from "../lib/anthropic";

/** Verktøysvar som er større enn dette kortes ned i forespørselen. Hele svaret ligger lagret. */
export const TOOL_RESULT_CAP = 24_000;
/**
 * Meldingene som sendes med, holdes under dette. Systemprompt og verktøy kommer i tillegg,
 * så ett kall får plass i kontekstvinduet og en lang samtale kan fortsette.
 */
export const HISTORY_CHARS = 480_000;
const HISTORY_RETRY_CHARS = 120_000;

function charsOf(message: ClaudeMessage): number {
  return typeof message.content === "string" ? message.content.length : JSON.stringify(message.content).length;
}

function isHuman(message: ClaudeMessage): boolean {
  if (message.role !== "user") return false;
  if (typeof message.content === "string") return message.content.trim().length > 0;
  return message.content.some((block) => block.type !== "tool_result");
}

/** Kopi til modellkallet: store verktøysvar kortes ned, og eldre turer tas bort når samtalen er for lang. */
export function fitHistory(messages: ClaudeMessage[], maxChars = HISTORY_CHARS): ClaudeMessage[] {
  const out: ClaudeMessage[] = messages.map((message) => {
    if (message.role !== "user" || typeof message.content === "string") return { ...message, content: message.content };
    const content = message.content.map((block) => {
      if (block.type !== "tool_result") return { ...block };
      const text = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
      if (text.length <= TOOL_RESULT_CAP) return { ...block, content: text };
      return { ...block, content: `${text.slice(0, TOOL_RESULT_CAP)}\n…(avkortet)` };
    });
    return { ...message, content };
  });

  const size = () => out.reduce((sum, message) => sum + charsOf(message), 0);
  let dropped = false;
  while (size() > maxChars) {
    const humans = out.flatMap((message, index) => (isHuman(message) ? [index] : []));
    if (humans.length <= 1) break;
    out.splice(0, humans[1]!);
    dropped = true;
  }
  while (out.length && out[0]!.role !== "user") {
    out.shift();
    dropped = true;
  }
  const first = out[0];
  if (dropped && first?.role === "user" && Array.isArray(first.content)) {
    first.content = [{ type: "text", text: "(Eldre meldinger i samtalen er utelatt.)" }, ...first.content];
  }
  return out;
}

export function isContextTooLong(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /prompt is too long|context window|context length|too many tokens|max_tokens exceed/i.test(msg);
}

/** Tekst til brukeren. Rå API-svar logges, men vises ikke. */
export function agentErrorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (isContextTooLong(err)) return "Samtalen er for lang for ett svar. Start en ny samtale, så tar vi det derfra.";
  if (/thinking block|signature/i.test(msg)) return "Samtalen kan ikke fortsette. Start en ny, så tar vi det derfra.";
  if (/\b(429|529)\b|overloaded|rate.?limit/i.test(msg)) return "Modellen er opptatt akkurat nå. Prøv igjen om litt.";
  if (/avbrutt underveis|Tomt svar fra modellen/i.test(msg)) return "Svaret ble avbrutt underveis. Prøv igjen.";
  if (err instanceof ClaudeError) return "Fikk ikke svar fra modellen. Prøv igjen.";
  if (/[æøåÆØÅ]/.test(msg) && msg.length <= 200 && !msg.includes("\n")) return msg;
  return "Noe gikk galt da agenten skulle svare. Prøv igjen.";
}

export function smallerHistory(messages: ClaudeMessage[]): ClaudeMessage[] {
  return fitHistory(messages, HISTORY_RETRY_CHARS);
}
