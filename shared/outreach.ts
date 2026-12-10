/** Flettefelt i salgs-e-poster. Delt så forhåndsvisningen i admin blir lik det som sendes. */

export interface OutreachMergeData {
  name: string | null;
  contact: string | null;
  documents: number;
  buildings: number;
  suppliers: string[];
}

export const OUTREACH_FIELDS: { key: string; hint: string }[] = [
  { key: "{navn}", hint: "Virksomheten" },
  { key: "{kontakt}", hint: "Fornavn, eller tomt" },
  { key: "{dokumenter}", hint: "«213 dokumenter»" },
  { key: "{bygg}", hint: "«4 bygg»" },
  { key: "{leverandører}", hint: "Opptil tre leverandører" },
];

/** «213 dokumenter», «ett dokument» */
function count(n: number, one: string, many: string) {
  return n === 1 ? one : `${n.toLocaleString("nb-NO")} ${many}`;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} og ${names[names.length - 1]}`;
}

/** {navn}, {kontakt}, {dokumenter}, {bygg} og {leverandører}. Uten kontaktnavn blir «Hei {kontakt},» til «Hei,». */
export function mergeOutreach(text: string, d: OutreachMergeData): string {
  const firstName = d.contact?.trim().split(/\s+/)[0] ?? "";
  return text
    .replace(/ ?\{kontakt\}/g, firstName ? ` ${firstName}` : "")
    .replace(/\{navn\}/g, d.name?.trim() || "dere")
    .replace(/\{dokumenter\}/g, count(d.documents, "ett dokument", "dokumenter"))
    .replace(/\{bygg\}/g, count(d.buildings, "ett bygg", "bygg"))
    .replace(/\{leverandører\}/g, d.suppliers.length ? listNames(d.suppliers.slice(0, 3)) : "håndverkerne som har jobbet på byggene");
}
