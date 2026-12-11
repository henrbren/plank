import type { BrowserWorker } from "@cloudflare/puppeteer";
import type { Access } from "./lib/access";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  AI?: Ai;
  ASSETS: Fetcher;
  /** Browser Rendering. Uten binding hoppes skjermbilder over, og resten av appen virker. */
  BROWSER?: BrowserWorker;
  /**
   * Fortsetter Boligmappa-henting utenom samtalen, så en lang import ikke sprenger CPU-grensen (Feil 503).
   * Uten binding tar cron-jobben over.
   */
  BOLIGMAPPA_QUEUE?: Queue;
  /** Semantisk dokumentsøk (indeksen plank-docs). Uten binding brukes bare fulltekstsøk. */
  VECTORIZE?: Vectorize;

  APP_URL: string;
  EMAIL_FROM: string;
  DEFAULT_MODEL: string;
  ALLOWED_EMAIL_DOMAINS?: string;
  ADMIN_EMAILS?: string;
  DEV_MODE?: string;

  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  RESEND_API_KEY?: string;
  /** Signeringsnøkkelen (whsec_…) til Resend-webhooken: levert, bounce og klage på salgs-e-post */
  RESEND_WEBHOOK_SECRET?: string;
  RESEND_BASE_URL?: string;
  /** Avsender for salgs-e-post, helst på et eget underdomene så innloggingslenkene ikke rammes */
  OUTREACH_FROM?: string;

  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Månedspris for Basis. Uten denne vises ikke Basis i kassen. */
  STRIPE_PRICE_ID_BASIS?: string;
  /** Månedspris for Standard */
  STRIPE_PRICE_ID?: string;
  /** Månedspris for Pro */
  STRIPE_PRICE_ID_PRO?: string;
  /** Årspriser. Uten dem kan planen bare betales månedlig. */
  STRIPE_PRICE_ID_BASIS_YEARLY?: string;
  STRIPE_PRICE_ID_YEARLY?: string;
  STRIPE_PRICE_ID_PRO_YEARLY?: string;

  BOLIGMAPPA_CLIENT_ID?: string;
  BOLIGMAPPA_CLIENT_SECRET?: string;
  BOLIGMAPPA_TOKEN_HOST?: string;
  BOLIGMAPPA_API_BASE_URL?: string;

  /** resolvar.laft.io: bygningsnummer → adresse med husnummer. Samme oppslag som boligmappa-ms. */
  RESOLVAR_API_KEY?: string;
  RESOLVAR_BASE_URL?: string;

  /** 32 byte base64 – krypterer LAFT-tokens i D1 */
  LAFT_TOKEN_KEY?: string;
  LAFT_ID_URL?: string;

  /** boligmappa-ms: kommunekø og tilgangsforespørsler som LAFT godkjenner */
  BOLIGMAPPA_MS_URL?: string;
  /** Delt nøkkel begge veier (PLANK_KEY i boligmappa-ms) */
  BOLIGMAPPA_MS_KEY?: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  /** Plattformadmin som er logget inn som brukeren */
  impersonator?: { id: string; email: string; name: string | null };
}

export interface AppVariables {
  user: SessionUser;
  orgId: string;
  role: "owner" | "admin" | "member";
  access: Access;
}

export type AppEnv = { Bindings: Env; Variables: AppVariables };
