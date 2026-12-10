import type { Env } from "../env";
import { fetchRetry } from "./retry";

const DEFAULT_MS = "https://boligmappa-ms.laft.io";

export function msBase(env: Env): string {
  return (env.BOLIGMAPPA_MS_URL || DEFAULT_MS).replace(/\/$/, "");
}

function msHeaders(env: Env): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (env.BOLIGMAPPA_MS_KEY) headers.Authorization = `Bearer ${env.BOLIGMAPPA_MS_KEY}`;
  return headers;
}

/** Sjekker Authorization-headeren på kall fra boligmappa-ms mot den delte nøkkelen */
export async function msKeyMatches(env: Env, header: string | undefined): Promise<boolean> {
  if (!env.BOLIGMAPPA_MS_KEY || !header) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(header)),
    crypto.subtle.digest("SHA-256", enc.encode(`Bearer ${env.BOLIGMAPPA_MS_KEY}`)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export interface MsAccessRequest {
  plankId: string;
  orgNr: string;
  orgName: string | null;
  orgForm: string | null;
  brand: string;
  origin: string;
  name: string;
  email: string;
  emailVerified: boolean;
  consentText: string;
  consentAt: string;
  ip: string | null;
  context: unknown;
}

/** Legger forespørselen i Tilgangsforespørsler i boligmappa-ms-admin. Kaster ved feil, så cron kan prøve igjen. */
export async function sendAccessRequest(env: Env, req: MsAccessRequest): Promise<void> {
  if (!env.BOLIGMAPPA_MS_KEY) throw new Error("BOLIGMAPPA_MS_KEY er ikke satt");
  const res = await fetchRetry(
    `${msBase(env)}/access-requests`,
    { method: "POST", headers: msHeaders(env), body: JSON.stringify(req) },
    { label: "boligmappa-ms", timeoutMs: 15_000, budgetMs: 25_000 },
  );
  if (!res.ok) throw new Error(`boligmappa-ms svarte ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
}

export interface MsAccessDecision {
  status: "pending" | "approved" | "rejected";
  note: string | null;
  decidedBy: string | null;
}

export interface MsWebhookDocument {
  id: number;
  boligmappaNumber: string;
  fileName: string | null;
  documentUrl: string;
  companyName: string | null;
  ownedByName: string | null;
  createdDate: string | null;
  status: string;
}

/**
 * Dokumenter Boligmappa har sendt på webhook for organisasjonsnummeret.
 * PLNT-filer ligger bare her. nextCursor er satt når det finnes en side til.
 */
export async function fetchWebhookDocuments(
  env: Env,
  orgNr: string,
  after: number,
): Promise<{ documents: MsWebhookDocument[]; nextCursor: number | null }> {
  if (!env.BOLIGMAPPA_MS_KEY) throw new Error("BOLIGMAPPA_MS_KEY er ikke satt");
  const res = await fetchRetry(
    `${msBase(env)}/plank/webhook-documents`,
    { method: "POST", headers: msHeaders(env), body: JSON.stringify({ orgNr, after, limit: 200 }) },
    { label: "boligmappa-ms", timeoutMs: 15_000, budgetMs: 25_000, tries: 2 },
  );
  if (!res.ok) throw new Error(`boligmappa-ms svarte ${res.status}`);
  const json = (await res.json()) as { documents?: MsWebhookDocument[]; nextCursor?: number | null };
  return { documents: json.documents ?? [], nextCursor: json.nextCursor ?? null };
}

export interface MsLegacyCustomer {
  orgNr: string;
  buildings: { boligmappaNumber: string | null; laftBuildingId: number | string | null; buildingNumber: string | null }[];
  documents: number;
  contactEmail: string | null;
  contactName: string | null;
}

/** Kundene på en LAFT-instans (standard lite.laft.io), slik boligmappa-ms kjenner dem fra koblede bygg */
export async function fetchLegacyCustomers(env: Env, host = "lite.laft.io"): Promise<MsLegacyCustomer[]> {
  if (!env.BOLIGMAPPA_MS_KEY) throw new Error("BOLIGMAPPA_MS_KEY er ikke satt");
  const res = await fetchRetry(
    `${msBase(env)}/plank/legacy-customers`,
    { method: "POST", headers: msHeaders(env), body: JSON.stringify({ host }) },
    { label: "boligmappa-ms", timeoutMs: 25_000, budgetMs: 40_000, tries: 2 },
  );
  if (res.status === 404) throw new Error("boligmappa-ms mangler /plank/legacy-customers. Er den nye versjonen deployet?");
  if (!res.ok) throw new Error(`boligmappa-ms svarte ${res.status}`);
  const json = (await res.json()) as { customers?: MsLegacyCustomer[] };
  return json.customers ?? [];
}

/** Status i boligmappa-ms. null betyr at forespørselen ikke finnes der. */
export async function fetchAccessDecision(env: Env, plankId: string): Promise<MsAccessDecision | null> {
  if (!env.BOLIGMAPPA_MS_KEY) throw new Error("BOLIGMAPPA_MS_KEY er ikke satt");
  const res = await fetchRetry(
    `${msBase(env)}/access-requests/${encodeURIComponent(plankId)}`,
    { headers: msHeaders(env) },
    { label: "boligmappa-ms", timeoutMs: 10_000, budgetMs: 15_000, tries: 2 },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`boligmappa-ms svarte ${res.status}`);
  return (await res.json()) as MsAccessDecision;
}

export interface MsGrantedBuilding {
  buildingNumber: string | null;
  ownerOrgNr: string | null;
  boligmappaNumber: string | null;
  resolved: boolean;
  /** custom-grant (sameier lagt inn manuelt eller av Boligmappa), director, alternative-director, owned */
  sources: string[];
}

/**
 * Byggene org.nr har tilgang til i boligmappa-ms: tilgangslistene fra Boligmappa, manuelle sameie-tildelinger
 * og byggene Boligmappa viser under org.nr. null betyr at vi ikke fikk svar.
 */
export async function fetchGrantedBuildings(env: Env, orgNr: string): Promise<MsGrantedBuilding[] | null> {
  try {
    const res = await fetchRetry(
      `${msBase(env)}/granted-buildings`,
      { method: "POST", headers: msHeaders(env), body: JSON.stringify({ orgNr }) },
      { label: "Boligmappa", timeoutMs: 25_000, budgetMs: 40_000 },
    );
    if (res.status === 404) return [];
    if (!res.ok) return null;
    const json = (await res.json()) as { buildings?: Partial<MsGrantedBuilding>[] };
    return (json.buildings ?? []).map((b) => ({
      buildingNumber: b.buildingNumber != null ? String(b.buildingNumber) : null,
      ownerOrgNr: b.ownerOrgNr != null ? String(b.ownerOrgNr) : null,
      boligmappaNumber: b.boligmappaNumber != null ? String(b.boligmappaNumber).trim() || null : null,
      resolved: Boolean(b.resolved),
      sources: Array.isArray(b.sources) ? b.sources.map(String) : [],
    }));
  } catch (err) {
    console.warn("Fikk ikke sjekket tilgang i boligmappa-ms", orgNr, err);
    return null;
  }
}

/**
 * Bygg Boligmappa har gitt virksomheten tilgang til, uten at personen står i Brønnøysund.
 * null betyr at vi ikke fikk svar. Det er ikke det samme som at virksomheten mangler tilgang.
 */
export async function grantedBuildingCount(env: Env, orgNr: string): Promise<number | null> {
  const buildings = await fetchGrantedBuildings(env, orgNr);
  return buildings ? buildings.filter((b) => b.resolved).length : null;
}
