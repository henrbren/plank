import { ApiError } from "./http";
import { fetchRetry, TransientError } from "./retry";

const BRREG = "https://data.brreg.no/enhetsregisteret/api/enheter";

async function brregFetch(url: string): Promise<Response> {
  try {
    return await fetchRetry(url, { headers: { Accept: "application/json" } }, { label: "Brønnøysundregistrene", timeoutMs: 10_000, budgetMs: 25_000 });
  } catch (err) {
    if (err instanceof TransientError) throw new ApiError(503, "Brønnøysundregistrene svarer ikke akkurat nå. Prøv igjen om litt.");
    throw err;
  }
}

export interface BrregCompany {
  orgNr: string;
  name: string;
  orgForm: string | null;
  orgFormKode: string | null;
  municipal: boolean;
  /** Hjemmesiden registrert i Enhetsregisteret, f.eks. www.alta.kommune.no */
  website?: string | null;
}

function norm(s: string | null | undefined): string {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export function isMunicipalOrg(orgForm: string | null, orgFormKode: string | null, name: string): boolean {
  const form = norm(orgForm);
  const kode = String(orgFormKode || "").toUpperCase();
  const n = norm(name);
  if (kode === "KOMM" || kode === "FYLK" || kode === "KF" || kode === "IKS") return true;
  if (form === "kommune" || form.includes("fylkeskommune") || form.includes("kommunalt") || form.includes("interkommunalt")) return true;
  if (/\bkommune\b/.test(n) && !form.includes("as")) return true;
  return false;
}

export function normalizeOrgNr(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 9) throw new ApiError(400, "Organisasjonsnummeret må ha 9 siffer");
  return digits;
}

export interface BrregRole {
  title: string;
  name: string;
}

function personName(navn: unknown): string {
  if (!navn) return "";
  if (typeof navn === "string") return navn;
  const n = navn as { sammensattNavn?: string; fornavn?: string; mellomnavn?: string; etternavn?: string };
  return n.sammensattNavn || [n.fornavn, n.mellomnavn, n.etternavn].filter(Boolean).join(" ");
}

/** Personroller (styreleder, daglig leder osv.) fra Brønnøysund */
export async function brregRoles(orgNr: string): Promise<BrregRole[]> {
  const res = await brregFetch(`${BRREG}/${normalizeOrgNr(orgNr)}/roller`);
  if (res.status === 404) return [];
  if (!res.ok) throw new ApiError(502, "Kunne ikke hente roller fra Brønnøysundregistrene.");
  const json = (await res.json()) as {
    rollegrupper?: { type?: { beskrivelse?: string }; roller?: { type?: { beskrivelse?: string }; person?: { navn?: unknown }; fratraadt?: boolean }[] }[];
  };
  const roles: BrregRole[] = [];
  for (const group of json.rollegrupper ?? []) {
    for (const role of group.roller ?? []) {
      if (!role.person || role.fratraadt) continue;
      const name = personName(role.person.navn);
      if (name) roles.push({ title: role.type?.beskrivelse || group.type?.beskrivelse || "Rolle", name });
    }
  }
  return roles;
}

/**
 * Fornavn og etternavn må finnes i rollen, i hvilken som helst rekkefølge. Hele ord, så «Ann» ikke treffer «Anne».
 * Mellomnavn kan mangle på den ene siden, men minst to navn må stemme.
 */
export function nameMatches(verified: string, roleName: string): boolean {
  const a = norm(verified).split(/[\s,.-]+/).filter(Boolean);
  const b = norm(roleName).split(/[\s,.-]+/).filter(Boolean);
  if (a.length < 2 || b.length < 2) return false;
  const [short, long] = a.length <= b.length ? [a, new Set(b)] : [b, new Set(a)];
  return short.every((p) => long.has(p));
}

/** Organisasjonsform og næringskode. null når enheten ikke finnes eller registeret ikke svarer. */
export async function brregProfile(orgNr: string): Promise<{ orgFormKode: string | null; nace: string | null; naceText: string | null } | null> {
  try {
    const res = await brregFetch(`${BRREG}/${normalizeOrgNr(orgNr)}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { organisasjonsform?: { kode?: string }; naeringskode1?: { kode?: string; beskrivelse?: string } };
    return { orgFormKode: json.organisasjonsform?.kode ?? null, nace: json.naeringskode1?.kode ?? null, naceText: json.naeringskode1?.beskrivelse ?? null };
  } catch {
    return null;
  }
}

export async function lookupBrreg(orgNr: string): Promise<BrregCompany> {
  const nr = normalizeOrgNr(orgNr);
  const res = await brregFetch(`${BRREG}/${nr}`);
  if (res.status === 404) throw new ApiError(404, "Organisasjonsnummeret finnes ikke i Brønnøysundregistrene.");
  if (!res.ok) throw new ApiError(502, "Kunne ikke slå opp i Brønnøysundregistrene.");
  const json = (await res.json()) as {
    navn?: string;
    organisasjonsform?: { beskrivelse?: string; kode?: string };
    hjemmeside?: string;
  };
  const name = (json.navn || "").trim();
  if (!name) throw new ApiError(502, "Brønnøysund svarte uten navn.");
  const orgForm = json.organisasjonsform?.beskrivelse ?? null;
  const orgFormKode = json.organisasjonsform?.kode ?? null;
  return {
    orgNr: nr,
    name,
    orgForm,
    orgFormKode,
    municipal: isMunicipalOrg(orgForm, orgFormKode, name),
    website: json.hjemmeside?.trim() || null,
  };
}

/** Domener som ikke sier noe om hvem som eier e-postadressen */
const SHARED_DOMAINS = /(^|\.)(facebook\.com|google\.com|gmail\.com|outlook\.com|hotmail\.com|live\.com|yahoo\.com|online\.no|wix\.com|wixsite\.com|blogspot\.com)$/;

function websiteDomain(website: string | null | undefined): string | null {
  if (!website) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.toLowerCase().replace(/^www\./, "");
    if (!host.includes(".") || SHARED_DOMAINS.test(host)) return null;
    return host;
  } catch {
    return null;
  }
}

/** «Lærdal kommune» → laerdal.kommune.no. Brukes når hjemmesiden mangler i registeret. */
function municipalDomain(name: string): string | null {
  const slug = name
    .toLowerCase()
    .replace(/\b(kommune|herad|fylkeskommune)\b/g, "")
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o")
    .replace(/å/g, "a")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug ? `${slug}.kommune.no` : null;
}

/**
 * Domenet e-postadressen må ligge på for å gi tilgang til en kommune uten godkjenning:
 * hjemmesidens domene, eller navn.kommune.no for kommuner. Underdomener teller (bym.oslo.kommune.no).
 */
export function municipalEmailDomain(email: string, company: Pick<BrregCompany, "name" | "orgFormKode" | "website">): string | null {
  const at = email.trim().toLowerCase().split("@")[1];
  if (!at) return null;
  return municipalEmailDomains(company).find((d) => at === d || at.endsWith(`.${d}`)) ?? null;
}

/** Domenene som gir tilgang til kommunen uten godkjenning. Vises i skjemaene som «bruk navn@…». */
export function municipalEmailDomains(company: Pick<BrregCompany, "name" | "orgFormKode" | "website">): string[] {
  const list = [websiteDomain(company.website), company.orgFormKode === "KOMM" ? municipalDomain(company.name) : null].filter((d): d is string => Boolean(d));
  return [...new Set(list)];
}
