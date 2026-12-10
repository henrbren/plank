const NAMES: Record<string, string> = {
  "": "Oversikt",
  drift: "Drift",
  kart: "Kart",
  "properties/:id": "Eiendom",
  "buildings/:id": "Bygg",
  "floors/:id": "Etasje",
  "parts/:id": "Del av bygg",
  "rooms/:id": "Rom",
  documents: "Dokumenter",
  "documents/:id": "Dokument",
  components: "Komponenter",
  "components/:id": "Komponent",
  tasks: "Oppgaver",
  "tasks/:id": "Oppgave",
  agents: "Agenter",
  "agents/new": "Ny agent",
  "agents/:id": "Agent",
  artifacts: "Sider",
  "artifacts/:id": "Side",
  "models/:id": "3D-modell",
  "conversations/:id": "Samtale",
  boligmappa: "Boligmappa",
  laft: "LAFT",
  abonnement: "Abonnement",
  settings: "Innstillinger",
  tilganger: "Tilganger",
  hjelp: "Hjelp",
  pult: "Pult",
  "pult/:id": "Sak",
};

/** Lesbart navn på et sidemønster, f.eks. «/o/:id/buildings/:id» → «Bygg» */
export function pageName(path: string): string {
  const rest = path.replace(/^\/o\/:id\/?/, "").replace(/\/$/, "");
  if (rest in NAMES) return NAMES[rest]!;
  if (rest.startsWith("hjelp/")) return `Hjelp: ${rest.slice(6).replace(/-/g, " ")}`;
  return rest || path;
}
