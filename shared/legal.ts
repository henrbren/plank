/**
 * Hvem som leverer tjenesten under hvert merke. Brukes av personvernerklæringen, vilkårene og databehandleravtalen.
 * Endres teksten vesentlig, skal LEGAL_UPDATED oppdateres og kundene varsles (se vilkårene, punkt om endringer).
 */
import type { BrandId } from "./brand";

export const LEGAL_UPDATED = "2026-12-10";

/**
 * Versjonen av databehandleravtalen. Endres teksten vesentlig, settes ny dato her.
 * Da må organisasjonene godta avtalen på nytt (de ser det under Innstillinger).
 */
export const DPA_VERSION = "2026-12-11";

export interface LegalEntity {
  name: string;
  /** Null til org.nr er bekreftet. Da vises det ikke. */
  orgNr: string | null;
  address: string | null;
  email: string;
  web: string;
}

export const VIXON: LegalEntity = {
  name: "Vixon Systems",
  orgNr: null,
  address: null,
  email: "hei@plank.vixon.no",
  web: "https://plank.vixon.no",
};

export const LAFT: LegalEntity = {
  name: "LAFT Software AS",
  orgNr: "990452458",
  address: "Jernbanetorget 4, 0154 Oslo",
  email: "hei@mappa.laft.io",
  web: "https://mappa.laft.io",
};

export interface Subprocessor {
  name: string;
  purpose: string;
  location: string;
}

export interface LegalProfile {
  /** Leverandøren kunden har avtale med */
  provider: LegalEntity;
  /** Selskapet som utvikler og drifter løsningen for leverandøren, når det er et annet */
  operator: LegalEntity | null;
  /** Vipps-innlogging via LAFT ID */
  vipps: boolean;
  /** Leverandøren sender salgs-e-post til bedrifter som har dokumenter i Boligmappa */
  outreach: boolean;
  subprocessors: Subprocessor[];
}

const SHARED: Subprocessor[] = [
  { name: "Cloudflare, Inc.", purpose: "Drift av løsningen: servere, database, fillagring, tekstuttrekk og søkeindeks (Workers AI og Vectorize)", location: "Globalt nettverk. Data kan behandles i USA." },
  { name: "Anthropic, PBC", purpose: "AI-modellen (Claude) som agentene og dokumentlesingen bruker", location: "USA" },
  { name: "Resend (Plus Five Five, Inc.)", purpose: "Utsending av e-post: innloggingslenker, invitasjoner, varsler og rapporter", location: "USA" },
  { name: "Stripe Payments Europe, Ltd.", purpose: "Betaling og fakturering", location: "Irland og USA" },
];

const BOLIGMAPPA: Subprocessor = { name: "Boligmappa AS", purpose: "Henting av bygg og dokumenter når kunden kobler til Boligmappa", location: "Norge" };

const LAFT_PROFILE: LegalProfile = {
  provider: LAFT,
  operator: VIXON,
  vipps: true,
  outreach: true,
  subprocessors: [
    { name: VIXON.name, purpose: "Utvikler og drifter løsningen på vegne av LAFT", location: "Norge" },
    ...SHARED,
    BOLIGMAPPA,
    { name: "Vipps MobilePay AS", purpose: "Innlogging med Vipps", location: "Norge" },
  ],
};

const VIXON_PROFILE: LegalProfile = {
  provider: VIXON,
  operator: null,
  vipps: false,
  outreach: false,
  subprocessors: [...SHARED, BOLIGMAPPA],
};

export function legalProfile(brand: BrandId): LegalProfile {
  return brand === "naeringsmappa" || brand === "sameie" ? LAFT_PROFILE : VIXON_PROFILE;
}

/** «Vixon Systems» eller «LAFT Software AS, org.nr 990 452 458» */
export function entityLine(e: LegalEntity): string {
  const nr = e.orgNr ? `org.nr ${e.orgNr.replace(/^(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3")}` : null;
  return [e.name, nr, e.address].filter(Boolean).join(", ");
}
