/** Hva organisasjonen bruker verktøyet til. Styrer avsløringen, studioet, startspørsmålene og ukesrapporten. */
export const FOCUSES = ["compliance", "fdv", "utleie", "styre"] as const;

export type Focus = (typeof FOCUSES)[number];

export const FOCUS_LABEL: Record<Focus, string> = {
  compliance: "Kontroll og samsvar",
  fdv: "Drift og vedlikehold",
  utleie: "Utleie",
  styre: "Styrearbeid",
};

/** Én linje i valget, skrevet fra brukerens side */
export const FOCUS_PITCH: Record<Focus, string> = {
  compliance: "Kontrollrapporter, sertifikater og samsvar. Vite hva som mangler før tilsynet gjør det.",
  fdv: "Service, komponenter og leverandører. Vite hva som skal gjøres, og når.",
  utleie: "Bygg, enheter og leietakere. Svar raskt og holde byggene i stand.",
  styre: "Sameie eller borettslag. Oversikt til styremøtet og en dokumentasjon som overlever styrebytter.",
};

export function isFocus(value: unknown): value is Focus {
  return typeof value === "string" && (FOCUSES as readonly string[]).includes(value);
}
