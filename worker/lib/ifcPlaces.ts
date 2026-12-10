/**
 * Hjelpere for å kjenne igjen etasjer og seksjoner fra en IFC-modell i det som allerede er satt opp i Plank.
 * Modellene navngir etasjer som «01», «K1», «Plan 2», «U1» eller «07T», mens Plank ofte har «1. etasje».
 */

/** Etasjenummer fra navnet. basement = kjeller-/underetasjenummer (K1 = 1). null når navnet ikke sier noe. */
export function parseStoreyName(raw: string): { n: number; basement: boolean } | null {
  const s = raw.replace(/\s+/g, " ").trim().toLowerCase();
  if (!s) return null;
  let m = s.match(/^(?:k|u|kj|kjeller|underetasje|u\.? ?etg)[ ._-]?(\d{1,2})?$/);
  if (m) return { n: m[1] ? Number(m[1]) : 1, basement: true };
  m = s.match(/^(?:kjeller|underetasje|sokkel)/);
  if (m) return { n: 1, basement: true };
  m = s.match(/^(?:plan|etasje|etg|level|floor|nivå|niva|storey)[ ._]*(-?\d{1,2})\b/);
  if (m) return Number(m[1]) < 0 ? { n: -Number(m[1]), basement: true } : { n: Number(m[1]), basement: false };
  // «01», «1», «07T», «1. etasje», «2 etg», «03 Plan»
  m = s.match(/^(\d{1,2})(?:[a-zæøå]{0,2})?(?:\.? ?(?:etasje|etg\.?|et\.?|plan|e))?$/);
  if (m) return { n: Number(m[1]), basement: false };
  m = s.match(/^(\d{1,2})\.? ?(?:etasje|etg|plan)\b/);
  if (m) return { n: Number(m[1]), basement: false };
  return null;
}

/**
 * Nivå i Plank (-1 kjeller, 0 = 1. etasje) per etasjenavn. Har modellen en etasje «0» eller «Plan 0»,
 * teller den fra 0, ellers fra 1. Navn som ikke sier noe, gir null.
 */
export function storeyLevels(names: string[]): (number | null)[] {
  const parsed = names.map(parseStoreyName);
  const zeroBased = parsed.some((p) => p && !p.basement && p.n === 0);
  return parsed.map((p) => (p == null ? null : p.basement ? -Math.max(1, p.n) : zeroBased ? p.n : p.n - 1));
}

/** Rom som bare er arealberegning (P-rom, S-rom, BRA, BTA …) og ikke et fysisk rom */
export function isAreaSpace(name: string | null, longName: string | null): boolean {
  const re = /^(?:[ps][ -]?rom|bra|bta|bya|nta|gua|bra[ -]?[a-z]?|areal|arealberegning|gross ?area|gfa)$/i;
  return [name, longName].some((v) => v != null && re.test(v.trim()));
}

/** Nøkkel for seksjons-/bruksenhetsnummer: H0401, 0401 og 401 blir «401». Kortere enn tre siffer gir null. */
export function unitKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!/^[a-zæøå]{0,2}[ -]?\d{3,5}$/i.test(s)) return null;
  const digits = s.replace(/\D/g, "").replace(/^0+/, "");
  return digits.length >= 3 ? digits : null;
}
