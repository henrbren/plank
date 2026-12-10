import type { Context } from "hono";
import { BRANDS, brandFromHost, isLaftHost, resolveBrand, type Brand } from "../../shared/brand";
import type { AppEnv, Env } from "../env";

export function brandOf(c: Context<AppEnv>): Brand {
  return resolveBrand(new URL(c.req.url).hostname, c.req.header("x-plank-brand"));
}

/** Kom forespørselen inn via et LAFT-domene (mappa.laft.io, sameie.laft.io …)? */
export function laftHost(c: Context<AppEnv>): boolean {
  return isLaftHost(new URL(c.req.url).hostname);
}

/** Leie-workeren har APP_URL på leie.vixon.no. Lokal utvikling og Plank blir plank. */
export function productOfApp(appUrl: string | undefined): "leie" | "plank" {
  try {
    return brandFromHost(new URL(appUrl ?? "http://localhost").hostname).id === "leie" ? "leie" : "plank";
  } catch {
    return "plank";
  }
}

/**
 * Domenene innloggingslenker kan peke til. X-Forwarded-Host kan settes av hvem som helst,
 * så den godtas bare for disse, ellers kunne en angriper fått ekte innloggingslenker til eget domene.
 */
const LINK_HOSTS = new Set(["plank.vixon.no", "mappa.vixon.no", "leie.vixon.no", "mappa.laft.io", "mappa2.laft.io", "sameie.laft.io"]);

export function publicOrigin(c: Context<AppEnv>): string {
  const url = new URL(c.req.url);
  const brand = brandFromHost(url.hostname);
  if (brand.id !== "plank") return `${url.protocol}//${url.host}`;
  const forwarded = c.req.header("x-forwarded-host")?.trim().toLowerCase();
  if (forwarded && brandFromHost(forwarded).id !== "plank") {
    if (LINK_HOSTS.has(forwarded)) return `https://${forwarded}`;
    if (c.env.DEV_MODE === "true" && /^[a-z0-9.-]+\.localhost(:\d+)?$/.test(forwarded)) return `http://${forwarded}`;
  }
  return (c.env.APP_URL || `${url.protocol}//${url.host}`).replace(/\/$/, "");
}

/** E-postlenker må åpne samme vert som innloggingen. Økten gjelder ikke på tvers av domener. */
export function brandOrigin(env: Env, brandId: string | null | undefined): string {
  if (brandId === "naeringsmappa") return "https://mappa.laft.io";
  if (brandId === "sameie") return "https://sameie.laft.io";
  return (env.APP_URL || "").replace(/\/$/, "");
}

/** Merkevaren til en organisasjon (orgs.brand). Bare LAFT-organisasjoner har egen. */
export function brandById(id: string | null | undefined): Brand {
  return id === "naeringsmappa" || id === "sameie" ? BRANDS[id] : BRANDS.plank;
}

export function emailFrom(env: Env, brand: Brand): string {
  const raw = env.EMAIL_FROM || "Plank <hei@plank.vixon.no>";
  return raw.replace(/^[^<]+/, `${brand.emailFromName} `);
}

export { BRANDS, brandFromHost };
