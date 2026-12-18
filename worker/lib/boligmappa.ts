import type { Env } from "../env";
import { BRANDS, type BrandId } from "../../shared/brand";
import type { AutoImportStep, BmBuilding, BmBuildingStatus, BmDocument, BmEstate, BmTree, TransferStatus } from "../../shared/types";
import { activityStatement, logActivity } from "./activity";
import { assertCanAddBuilding, buildingLimit, freeDocumentsLeft, PAID_STATUSES_SQL } from "./billing";
import { brandOrigin, emailFrom } from "./brand";
import { all, first, insert } from "./db";
import { claimDocumentExtract, EXTRACT_CLAIM_MS, guessMime, kindOf, magicMime, processDocument } from "./documents";
import { boligmappaNewDocumentsEmail, boligmappaReadyEmail, emailConfigured, sendEmail } from "./email";
import { ApiError } from "./http";
import { fetchGrantedBuildings, fetchWebhookDocuments, type MsWebhookDocument } from "./boligmappaMs";
import { fetchRetry, isTimeout, isTransient, sleep, TransientError } from "./retry";
import { newId, now, parseJson } from "./util";

const PAGE_SIZE = 100;
const TOKEN_MS = 15_000;
/** Boligmappa svarer ofte tregt, så hvert forsøk får god tid. Raske feil (5xx, 429) prøves på nytt innenfor STEP_MS. */
const CALL_MS = 45_000;
const STEP_MS = 55_000;
const MAX_DOC_BYTES = 95 * 1024 * 1024;
/**
 * Boligmappa har ingen felles dokumentliste, så vi spør flere bygg i samme steg.
 * Seks samtidige ut-tilkoblinger gjelder også på betalt plan. 10 000 eksterne kall gir rom for mange runder.
 */
const LIST_CONCURRENCY = 4;
/** Én fil av gangen. Boligmappa kutter ofte strømmen, og parallelle kopier dør sammen. */
const DOWNLOAD_CONCURRENCY = 1;
/**
 * Første byte kan dra ut. Deretter nullstilles fristen for hver bit som kommer,
 * så en stor tegning ikke kuttes, mens en død strøm ikke henger i timevis.
 */
const HEADER_MS = 60_000;
const BODY_IDLE_MS = 45_000;
const BODY_MAX_MS = 4 * 60_000;
/** Øvre tak per importsteg. Nye filer startes ikke etter QUEUE_WALL_MS. */
const DOCS_PER_STEP = 12;
/** Ikke start mer arbeid etter dette, så én organisasjon ikke holder køen. Et kall som alt er i gang får gjøre seg ferdig. */
const QUEUE_WALL_MS = 120_000;
/** Tak på steg i samme kø-kjøring. Veggtiden stopper vanligvis først. */
const QUEUE_ROUNDS = 16;
/** Kort pause når et steg ikke fikk inn noe, så vi ikke hamrer et API som allerede feiler. */
const IDLE_DELAY_MS = 4_000;
/**
 * Forbigående brudd prøves så mange ganger før fila legges til side.
 * Fem korte avbrudd gjorde at hele arkivet ble meldt ferdig uten en eneste fil.
 */
const MAX_DOC_ATTEMPTS = 8;
/** Signert lenke som svarer 400 eller 403. Lista åpnes på nytt så mange ganger før lenken legges til side. */
const MAX_STALE_ATTEMPTS = 4;
const DOWNLOAD_ABORTED = "Nedlastingen fra Boligmappa ble avbrutt";
const DOWNLOAD_STALE = "Nedlastingslenken fra Boligmappa er utløpt";
const RETRYABLE_DOWNLOAD_ERRORS = [
  DOWNLOAD_ABORTED,
  "Fikk ikke kontakt med Boligmappa",
  DOWNLOAD_STALE,
  "Klarte ikke å laste ned dokumentet (400)",
  "Klarte ikke å laste ned dokumentet (403)",
] as const;
/**
 * Forsøk på dokumentlisten før vi gir opp ett bygg eller én boenhet. Boligmappa gir ofte 504 på boenheter,
 * og de er et tillegg til byggets egne dokumenter, så de får færre forsøk.
 */
const MAX_LIST_ATTEMPTS = { bm_buildings: 6, bm_units: 3 } as const;
/** Etter så mange feil på rad i bygg- og leilighetslistene stopper synken med feil */
const GIVE_UP_AFTER = 15;
/** Automatisk henting slås av etter så mange feil på rad */
const AUTO_OFF_AFTER = 40;
/** Ventetid før neste forsøk etter n feil på rad */
const RETRY_DELAYS = [0, 2_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 900_000];

function retryDelay(failures: number, retryAfterMs: number | null): number {
  const base = RETRY_DELAYS[Math.min(failures, RETRY_DELAYS.length - 1)]!;
  return Math.max(base, Math.min(retryAfterMs ?? 0, 900_000));
}

const BM = { label: "Boligmappa" } as const;

type Json = Record<string, unknown>;

/** Hvem som henter: en bruker eller en agent */
export interface BmActor {
  type: "user" | "agent";
  id: string;
  name: string;
}

interface TokenCache {
  key: string;
  token: string;
  exp: number;
}
let tokenCache: TokenCache | null = null;
/** Én token-forespørsel selv om flere listekall starter samtidig. */
let tokenFlight: Promise<string> | null = null;

export function boligmappaConfigured(env: Env): boolean {
  return Boolean(env.BOLIGMAPPA_CLIENT_ID && env.BOLIGMAPPA_CLIENT_SECRET && env.BOLIGMAPPA_TOKEN_HOST && env.BOLIGMAPPA_API_BASE_URL);
}

function baseUrl(env: Env): string {
  return (env.BOLIGMAPPA_API_BASE_URL ?? "").replace(/\/?$/, "/");
}

export function normalizeOrgNr(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 9) throw new ApiError(400, "Organisasjonsnummeret må ha 9 siffer");
  return digits;
}

async function accessToken(env: Env): Promise<string> {
  const key = env.BOLIGMAPPA_CLIENT_ID ?? "";
  if (tokenCache && tokenCache.key === key && tokenCache.exp > Date.now()) return tokenCache.token;
  tokenFlight ??= readAccessToken(env, key).finally(() => {
    tokenFlight = null;
  });
  return tokenFlight;
}

async function readAccessToken(env: Env, key: string): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: env.BOLIGMAPPA_CLIENT_ID ?? "",
    client_secret: env.BOLIGMAPPA_CLIENT_SECRET ?? "",
    scope: "openid",
  });
  const res = await fetchRetry(
    env.BOLIGMAPPA_TOKEN_HOST ?? "",
    { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body },
    { ...BM, timeoutMs: TOKEN_MS, budgetMs: 30_000 },
  );
  const json = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error_description?: string } | null;
  if (!res.ok || !json?.access_token) {
    throw new ApiError(502, json?.error_description || "Fikk ikke tilgang til Boligmappa");
  }
  const ttl = Math.max(30, (json.expires_in ?? 300) - 60) * 1000;
  tokenCache = { key, token: json.access_token, exp: Date.now() + ttl };
  return json.access_token;
}

interface Page {
  items: Json[];
  pageCount: number | null;
  total: number | null;
  /** Boligmappa svarte 404. For dokumentlister betyr det at nummeret er ukjent der, ikke at lista er tom. */
  notFound?: boolean;
}

function metaNumber(meta: Json, keys: string[]): number | null {
  for (const key of keys) {
    const value = num(meta[key]);
    if (value != null) return value;
  }
  return null;
}

function pageOf(json: { meta?: Json; metadata?: Json; pagination?: Json }): { pageCount: number | null; total: number | null } {
  const blocks = [json.meta, json.metadata, json.pagination].flatMap((block) => {
    const obj = asObj(block);
    if (!obj) return [];
    const nested = asObj(obj.pagination);
    return nested ? [obj, nested] : [obj];
  });
  let pageCount: number | null = null;
  let total: number | null = null;
  for (const meta of blocks) {
    pageCount ??= metaNumber(meta, ["pageCount", "totalPages", "pages"]);
    total ??= metaNumber(meta, ["totalCount", "total", "totalItems"]);
  }
  return { pageCount, total };
}

async function apiGet(env: Env, path: string, opts?: { failFast?: readonly number[]; tries?: number }): Promise<Page> {
  const call = async () =>
    fetchRetry(
      `${baseUrl(env)}${path}`,
      { headers: { Authorization: `Bearer ${await accessToken(env)}`, Accept: "application/json" } },
      { ...BM, timeoutMs: CALL_MS, budgetMs: STEP_MS, failFast: opts?.failFast, tries: opts?.tries },
    );
  let res = await call();
  if (res.status === 401) {
    tokenCache = null;
    res = await call();
  }
  if (res.status === 404) {
    await res.body?.cancel().catch(() => undefined);
    return { items: [], pageCount: 1, total: 0, notFound: true };
  }
  if (!res.ok) throw new ApiError(502, `Boligmappa svarte ${res.status}`);
  const json = (await res.json().catch(() => {
    throw new TransientError("Boligmappa sendte et ufullstendig svar");
  })) as { success?: boolean; response?: unknown; meta?: Json; metadata?: Json; pagination?: Json };
  const items = Array.isArray(json.response) ? (json.response as Json[]) : [];
  return { items, ...pageOf(json) };
}

/**
 * En kort side er ikke siste side. Boligmappa kan levere færre enn pageSize selv om neste side finnes,
 * og da ble resten (typisk «22 av 44») aldri hentet.
 */
export function pageDone(input: { itemCount: number; page: number; pageCount: number | null; total: number | null; have: number; added: number }): boolean {
  if (input.page >= 50) return true;
  if (input.itemCount === 0) return true;
  if (input.total != null && input.total > 0) return input.have >= input.total;
  if (input.pageCount != null && input.pageCount > 0) return input.page >= input.pageCount;
  // Side 1 som ikke la til noe nytt, kan være en reprise. Da må neste side sjekkes før vi gir oss.
  return input.page > 1 && input.added === 0;
}

async function countWhere(env: Env, sql: string, ...params: (string | number | null)[]): Promise<number> {
  const row = await first<{ n: number }>(env.DB, sql, ...params);
  return row?.n ?? 0;
}

function text(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asObj(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function num(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function labelOf(value: unknown): string | null {
  const direct = text(value);
  if (direct) return direct;
  const obj = asObj(value);
  return text(obj?.name) ?? text(obj?.code) ?? text(obj?.description);
}

function addressOf(raw: Json): { street: string | null; postal: string | null; city: string | null; municipality: string | null; knr: string | null } {
  const list = Array.isArray(raw.addresses) ? raw.addresses : [];
  const a = asObj(list[0]) ?? asObj(raw.address) ?? {};
  const number = [text(a.houseNumber), text(a.houseLetter) ?? text(a.houseSubNumber)].filter(Boolean).join("");
  const street = [text(a.streetName), number].filter(Boolean).join(" ") || null;
  return {
    street,
    postal: text(a.postalCode),
    city: text(a.postalPlace) ?? text(a.city),
    municipality: text(a.municipalityName),
    knr: text(a.municipalityNumber),
  };
}

function cadastreOf(raw: Json, fallbackKnr: string | null): { knr: string | null; gnr: string | null; bnr: string | null } {
  const c = asObj(raw.cadastre) ?? asObj(raw.matrikkel) ?? asObj(raw.cadastralUnit) ?? {};
  return {
    knr: text(c.municipalityNumber) ?? text(c.knr) ?? text(c.kommunenummer) ?? fallbackKnr,
    gnr: text(c.gnr) ?? text(c.gaard) ?? text(c.gaardsnummer) ?? text(raw.gnr),
    bnr: text(c.bnr) ?? text(c.bruk) ?? text(c.bruksnummer) ?? text(raw.bnr),
  };
}

function estateKey(knr: string | null, gnr: string | null, bnr: string | null, street: string | null, postal: string | null, bmn: string): string {
  if (gnr && bnr) return `mat:${knr ?? ""}:${gnr}:${bnr}`;
  if (street) return `adr:${postal ?? ""}:${street.toLowerCase()}`;
  return `bmn:${bmn}`;
}

function areaM2(raw: Json): number | null {
  const total = num(raw.totalBuildingArea);
  const utilized = num(raw.utilizedBuildingArea);
  const space = num(asObj(raw.propertyFact)?.totalSpace);
  if (total != null && space != null && space > 0 && Math.abs(total / 100 - space) <= 1.5) return Math.round(space);
  if (total != null && total >= 10_000) return Math.round(total / 100);
  if (total != null && total > 0) return total;
  if (utilized != null && utilized >= 10_000) return Math.round(utilized / 100);
  if (utilized != null && utilized > 0) return utilized;
  if (space != null && space > 0) return Math.round(space);
  return null;
}

interface SourceRow {
  org_id: string;
  org_nr: string;
  status: string;
  phase: string;
  page: number;
  building_count: number;
  unit_count: number;
  document_count: number;
  error: string | null;
  updated_at: number;
  fail_count: number;
  retry_at: number | null;
}

async function sourceOf(env: Env, orgId: string): Promise<SourceRow | null> {
  return first<SourceRow>(env.DB, `SELECT * FROM bm_sources WHERE org_id = ?`, orgId);
}

async function saveSource(env: Env, row: SourceRow): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO bm_sources (org_id, org_nr, status, phase, page, building_count, unit_count, document_count, error, updated_at, fail_count, retry_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(org_id) DO UPDATE SET
       org_nr = excluded.org_nr, status = excluded.status, phase = excluded.phase, page = excluded.page,
       building_count = excluded.building_count, unit_count = excluded.unit_count, document_count = excluded.document_count,
       error = excluded.error, updated_at = excluded.updated_at, fail_count = excluded.fail_count, retry_at = excluded.retry_at`,
  )
    .bind(
      row.org_id,
      row.org_nr,
      row.status,
      row.phase,
      row.page,
      row.building_count,
      row.unit_count,
      row.document_count,
      row.error,
      row.updated_at,
      row.fail_count ?? 0,
      row.retry_at ?? null,
    )
    .run();
}

export async function connectBoligmappa(env: Env, orgId: string, orgNr: string, opts: { autoImport?: boolean } = {}): Promise<void> {
  if (!boligmappaConfigured(env)) throw new ApiError(503, "Boligmappa er ikke konfigurert på serveren");
  const existing = await sourceOf(env, orgId);
  if (opts.autoImport) {
    await saveSource(env, {
      org_id: orgId,
      org_nr: orgNr,
      status: "idle",
      phase: "buildings",
      page: 1,
      building_count: 0,
      unit_count: 0,
      document_count: 0,
      error: null,
      updated_at: now(),
      fail_count: 0,
      retry_at: null,
    });
    await env.DB.prepare(`UPDATE bm_sources SET auto_import = 1 WHERE org_id = ?`).bind(orgId).run();
    return;
  }
  const t = now();
  await saveSource(env, {
    org_id: orgId,
    org_nr: orgNr,
    status: "idle",
    phase: "buildings",
    page: 1,
    building_count: existing && existing.org_nr === orgNr ? existing.building_count : 0,
    unit_count: existing && existing.org_nr === orgNr ? existing.unit_count : 0,
    document_count: existing && existing.org_nr === orgNr ? existing.document_count : 0,
    error: null,
    updated_at: t,
    fail_count: 0,
    retry_at: null,
  });
}

async function clearCache(env: Env, orgId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM bm_documents WHERE org_id = ?`).bind(orgId),
    env.DB.prepare(`DELETE FROM bm_units WHERE org_id = ?`).bind(orgId),
    env.DB.prepare(`DELETE FROM bm_buildings WHERE org_id = ?`).bind(orgId),
  ]);
}

function buildingRow(orgId: string, raw: Json) {
  const bmn = text(raw.boligmappaNumber);
  if (!bmn) return null;
  const addr = addressOf(raw);
  const cad = cadastreOf(raw, addr.knr);
  const name = addr.street || labelOf(raw.buildingType) || `Bygg ${bmn}`;
  return {
    orgId,
    bmn,
    buildingNumber: text(raw.buildingNumber) ?? text(raw.mainBuildingNumber),
    name: name.slice(0, 200),
    address: addr.street,
    postal: addr.postal,
    city: addr.city,
    municipality: addr.municipality,
    knr: cad.knr,
    gnr: cad.gnr,
    bnr: cad.bnr,
    buildingType: labelOf(raw.buildingType)?.slice(0, 100) ?? null,
    year: num(raw.constructionYear) ?? num(raw.yearBuilt),
    area: areaM2(raw),
    estateKey: estateKey(cad.knr, cad.gnr, cad.bnr, addr.street, addr.postal, bmn),
  };
}

export function unitRow(orgId: string, raw: Json) {
  const bmn = text(raw.boligmappaNumber);
  if (!bmn) return null;
  const building = asObj(raw.building) ?? {};
  const addr = addressOf(raw);
  const cad = cadastreOf(raw, addr.knr);
  // Boligmappa legger enhetsnummeret på bygget inne i property-objektet, f.eks. H0301.
  const unit = text(building.unitNumber) ?? text(raw.unitNumber) ?? text(raw.apartmentNumber) ?? text(raw.propertyNumber);
  const street = addr.street;
  const name = unit ? `Boenhet ${unit}` : street || `Boenhet ${bmn}`;
  const buildingBmn = text(building.boligmappaNumber);
  return {
    orgId,
    bmn,
    buildingBmn,
    buildingNumber: text(building.mainBuildingNumber) ?? text(building.buildingNumber),
    name: name.slice(0, 200),
    address: street,
    postal: addr.postal,
    city: addr.city,
    unit,
    estateKey: estateKey(cad.knr, cad.gnr, cad.bnr, street, addr.postal, buildingBmn ?? bmn),
  };
}

async function storeBuildings(env: Env, rows: NonNullable<ReturnType<typeof buildingRow>>[]): Promise<void> {
  for (const r of rows) {
    await env.DB.prepare(
      `INSERT INTO bm_buildings (org_id, bmn, building_number, name, address, postal_code, city, municipality, knr, gnr, bnr, building_type, year_built, area_m2, estate_key, docs_fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(org_id, bmn) DO UPDATE SET
         building_number = excluded.building_number, name = excluded.name, address = excluded.address, postal_code = excluded.postal_code,
         city = excluded.city, municipality = excluded.municipality, knr = excluded.knr, gnr = excluded.gnr, bnr = excluded.bnr,
         building_type = excluded.building_type, year_built = excluded.year_built, area_m2 = excluded.area_m2, estate_key = excluded.estate_key`,
    )
      .bind(r.orgId, r.bmn, r.buildingNumber, r.name, r.address, r.postal, r.city, r.municipality, r.knr, r.gnr, r.bnr, r.buildingType, r.year, r.area, r.estateKey)
      .run();
  }
}

async function storeUnits(env: Env, rows: NonNullable<ReturnType<typeof unitRow>>[]): Promise<void> {
  for (const r of rows) {
    await env.DB.prepare(
      `INSERT INTO bm_units (org_id, bmn, building_bmn, building_number, name, address, postal_code, city, unit_number, estate_key, docs_fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(org_id, bmn) DO UPDATE SET
         building_bmn = excluded.building_bmn, building_number = excluded.building_number, name = excluded.name, address = excluded.address,
         postal_code = excluded.postal_code, city = excluded.city, unit_number = excluded.unit_number, estate_key = excluded.estate_key`,
    )
      .bind(r.orgId, r.bmn, r.buildingBmn, r.buildingNumber, r.name, r.address, r.postal, r.city, r.unit, r.estateKey)
      .run();
  }
}

/** Filnavn fra lista og fra webhooken skal treffe hverandre selv om den ene mangler .pdf. */
function canonName(name: string | null | undefined): string | null {
  if (!name) return null;
  const base = name.trim().toLowerCase().replace(/\.pdf$/i, "").replace(/\s+/g, " ");
  return base.length >= 3 ? base : null;
}

function canonNames(...values: (string | null | undefined)[]): string[] {
  return [...new Set(values.map((value) => canonName(value)).filter((name): name is string => name != null))];
}

function documentIdFromUrl(url: string | null | undefined): string | null {
  return url?.match(/\/documents\/(\d+)\//)?.[1] ?? null;
}

/** Presigned lenker bytter signatur. Stien er den samme fila. */
function stableUrlId(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname);
    if (!path || path === "/") return null;
    return `url:${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

/** Rader vi la inn fra mellomlageret, ikke fra Boligmappas egen liste. */
function isStashId(remoteId: string): boolean {
  return remoteId.startsWith("url:") || remoteId.startsWith("name:") || remoteId.startsWith("wh:");
}

function docRemoteId(raw: Json, ownerKind: string, ownerBmn: string): string | null {
  const url = text(asObj(raw.url)?.link) ?? text(raw.downloadUrl) ?? text(raw.pdfConversion);
  const id = text(raw.id) ?? text(raw.documentId) ?? documentIdFromUrl(url);
  if (id) return id;
  return url ? `${ownerKind}:${ownerBmn}:${url.split("?")[0]!.slice(-80)}` : null;
}

interface HeldFile {
  remote_id: string;
  imported_document_id: string | null;
}

async function filesOnOwner(env: Env, orgId: string, ownerKind: string, ownerBmn: string): Promise<Map<string, HeldFile>> {
  const rows = await all<{ remote_id: string; filename: string | null; title: string | null; imported_document_id: string | null }>(
    env.DB,
    `SELECT remote_id, filename, title, imported_document_id FROM bm_documents WHERE org_id = ? AND owner_kind = ? AND owner_bmn = ?`,
    orgId,
    ownerKind,
    ownerBmn,
  );
  const byName = new Map<string, HeldFile>();
  for (const row of rows) {
    for (const name of [canonName(row.filename), canonName(row.title)]) {
      if (!name || byName.has(name)) continue;
      byName.set(name, { remote_id: row.remote_id, imported_document_id: row.imported_document_id });
    }
  }
  return byName;
}

async function storeDocuments(env: Env, orgId: string, ownerKind: "building" | "unit", ownerBmn: string, items: Json[]): Promise<number> {
  const byName = await filesOnOwner(env, orgId, ownerKind, ownerBmn);
  const dropHeld = (remoteId: string) => {
    for (const key of [...byName.keys()]) {
      if (byName.get(key)?.remote_id === remoteId) byName.delete(key);
    }
  };
  let n = 0;
  for (const raw of items) {
    const remoteId = docRemoteId(raw, ownerKind, ownerBmn);
    if (!remoteId) continue;
    const filename = text(raw.fileName) ?? text(raw.filename) ?? text(raw.name);
    const title = (text(raw.title) ?? filename ?? "Dokument").slice(0, 200);
    const url = text(asObj(raw.url)?.link) ?? text(raw.downloadUrl) ?? text(raw.pdfConversion);
    const names = canonNames(filename, title);
    // Mellomlageret har ofte den samme fila som lista. Behold lista. Et annet dokument-id med samme navn er en annen fil.
    const stash = names.map((key) => byName.get(key)).find((hit) => hit && hit.remote_id !== remoteId && isStashId(hit.remote_id));
    if (stash?.imported_document_id) {
      await env.DB.prepare(
        `INSERT INTO bm_documents (org_id, remote_id, owner_kind, owner_bmn, title, filename, category, download_url, error, imported_document_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
         ON CONFLICT(org_id, remote_id) DO UPDATE SET imported_document_id = excluded.imported_document_id, error = NULL
         WHERE imported_document_id IS NULL`,
      )
        .bind(orgId, remoteId, ownerKind, ownerBmn, title, filename, labelOf(raw.documentType) ?? labelOf(raw.category), url, stash.imported_document_id)
        .run();
      dropHeld(stash.remote_id);
      for (const key of names) byName.set(key, { remote_id: remoteId, imported_document_id: stash.imported_document_id });
      n++;
      continue;
    }
    if (stash) {
      await env.DB.prepare(`DELETE FROM bm_documents WHERE org_id = ? AND remote_id = ? AND imported_document_id IS NULL`).bind(orgId, stash.remote_id).run();
      dropHeld(stash.remote_id);
    }
    await env.DB.prepare(
      `INSERT INTO bm_documents (org_id, remote_id, owner_kind, owner_bmn, title, filename, category, download_url, error, imported_document_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(org_id, remote_id) DO UPDATE SET
         title = excluded.title, filename = excluded.filename, category = excluded.category, download_url = excluded.download_url,
         error = CASE WHEN error = '${DOWNLOAD_ABORTED}' THEN NULL ELSE error END,
         attempts = CASE WHEN error = '${DOWNLOAD_ABORTED}' THEN 0 ELSE attempts END
         WHERE imported_document_id IS NULL`,
    )
      .bind(orgId, remoteId, ownerKind, ownerBmn, title, filename, labelOf(raw.documentType) ?? labelOf(raw.category), url)
      .run();
    for (const key of names) {
      if (!byName.has(key)) byName.set(key, { remote_id: remoteId, imported_document_id: null });
    }
    n++;
  }
  return n;
}

interface DocOwner {
  kind: "building" | "unit";
  table: "bm_buildings" | "bm_units";
  bmn: string;
  docs_page: number;
}

function isRateLimited(err: unknown): err is TransientError {
  return err instanceof TransientError && err.message.includes("svarte 429");
}

/** Bygg som allerede er i porteføljen først, så siden viser filer før resten av listene er ferdige. */
async function nextDocOwners(env: Env, orgId: string, limit: number): Promise<DocOwner[]> {
  const buildings = await all<{ bmn: string; docs_page: number }>(
    env.DB,
    `SELECT bmn, docs_page FROM bm_buildings WHERE org_id = ? AND docs_fetched_at IS NULL
     ORDER BY CASE WHEN EXISTS (
       SELECT 1 FROM buildings x WHERE x.org_id = bm_buildings.org_id AND x.boligmappa_number = bm_buildings.bmn
     ) THEN 0 ELSE 1 END, docs_page, docs_attempts, bmn LIMIT ?`,
    orgId,
    limit,
  );
  const owners: DocOwner[] = buildings.map((row) => ({ kind: "building", table: "bm_buildings", bmn: row.bmn, docs_page: row.docs_page }));
  if (owners.length >= limit) return owners;
  const units = await all<{ bmn: string; docs_page: number }>(
    env.DB,
    `SELECT bmn, docs_page FROM bm_units WHERE org_id = ? AND docs_fetched_at IS NULL ORDER BY docs_page, docs_attempts, bmn LIMIT ?`,
    orgId,
    limit - owners.length,
  );
  for (const row of units) owners.push({ kind: "unit", table: "bm_units", bmn: row.bmn, docs_page: row.docs_page });
  return owners;
}

async function storeDocPage(env: Env, orgId: string, owner: DocOwner, page: number, items: Json[], pageCount: number | null, total: number | null): Promise<void> {
  const before = await countWhere(env, `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ? AND owner_kind = ? AND owner_bmn = ?`, orgId, owner.kind, owner.bmn);
  await storeDocuments(env, orgId, owner.kind, owner.bmn, items);
  const have = await countWhere(env, `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ? AND owner_kind = ? AND owner_bmn = ?`, orgId, owner.kind, owner.bmn);
  const last = pageDone({ itemCount: items.length, page, pageCount, total, have, added: have - before });
  await env.DB.prepare(`UPDATE ${owner.table} SET docs_page = ?, docs_fetched_at = ?, docs_error = NULL, docs_attempts = 0 WHERE org_id = ? AND bmn = ?`)
    .bind(page, last ? now() : null, orgId, owner.bmn)
    .run();
}

const NOT_FOUND = { bm_buildings: "Boligmappa finner ikke bygget", bm_units: "Boligmappa finner ikke boenheten" } as const;

/** Nummeret er ukjent i Boligmappa. Lista regnes som ferdig, men bygget viser hvorfor den er tom. */
async function noteNotFound(env: Env, orgId: string, owner: DocOwner): Promise<void> {
  await env.DB.prepare(`UPDATE ${owner.table} SET docs_fetched_at = ?, docs_error = ?, docs_attempts = 0 WHERE org_id = ? AND bmn = ?`)
    .bind(now(), NOT_FOUND[owner.table], orgId, owner.bmn)
    .run();
}

/** Ett bygg som feilet. 429 telles ikke her: da venter hele steget, og bygget beholder forsøkene sine. */
async function noteListFailure(env: Env, orgId: string, owner: DocOwner, err: unknown): Promise<void> {
  const transient = isTransient(err);
  if (!transient && !(err instanceof ApiError)) throw err instanceof Error ? err : new Error("Kunne ikke hente fra Boligmappa");
  const message = err instanceof Error ? err.message : "Kunne ikke hente fra Boligmappa";
  const row = await first<{ docs_attempts: number }>(
    env.DB,
    `UPDATE ${owner.table} SET docs_attempts = docs_attempts + 1, docs_error = ? WHERE org_id = ? AND bmn = ? RETURNING docs_attempts`,
    message,
    orgId,
    owner.bmn,
  );
  if (!transient || (row?.docs_attempts ?? 0) >= MAX_LIST_ATTEMPTS[owner.table]) {
    await env.DB.prepare(`UPDATE ${owner.table} SET docs_fetched_at = ? WHERE org_id = ? AND bmn = ?`).bind(now(), orgId, owner.bmn).run();
    console.warn("Gir opp dokumentlisten", orgId, owner.bmn, message);
  }
}

interface ArchiveHit {
  byId: Map<string, string>;
  byName: Map<string, string>;
}

/** Filer som allerede ligger på bygget. Brukes så mellomlageret ikke lastes ned en gang til. */
async function archiveOnBuilding(env: Env, orgId: string, bmn: string): Promise<ArchiveHit> {
  const rows = await all<{ id: string; boligmappa_id: string | null; filename: string; title: string }>(
    env.DB,
    `SELECT d.id, d.boligmappa_id, d.filename, d.title
     FROM documents d
     JOIN buildings b ON b.id = d.building_id AND b.org_id = d.org_id
     WHERE d.org_id = ? AND b.boligmappa_number = ?`,
    orgId,
    bmn,
  );
  const byId = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const row of rows) {
    if (row.boligmappa_id && !byId.has(row.boligmappa_id)) byId.set(row.boligmappa_id, row.id);
    for (const name of canonNames(row.filename, row.title)) {
      if (!byName.has(name)) byName.set(name, row.id);
    }
  }
  return { byId, byName };
}

/** Dokument-id, ellers stien uten signatur, ellers navnet på eieren. Siste utvei er webhook-radens id. */
/** Utløpstiden står i lenka (X-Amz-Date + X-Amz-Expires). */
function presignExpired(url: string): boolean {
  try {
    const params = new URL(url).searchParams;
    const signed = params.get("X-Amz-Date")?.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    const ttl = Number(params.get("X-Amz-Expires"));
    if (!signed || !Number.isFinite(ttl) || ttl <= 0) return false;
    const [, y, mo, d, h, mi, s] = signed.map(Number);
    return Date.UTC(y!, mo! - 1, d!, h!, mi!, s!) + ttl * 1000 < Date.now();
  } catch {
    return false;
  }
}

function webhookRemoteId(doc: StashDoc, ownerKind: string, bmn: string, name: string | null): string | null {
  const url = doc.documentUrl?.trim();
  if (!url) return null;
  return documentIdFromUrl(url) ?? stableUrlId(url) ?? (name ? `name:${ownerKind}:${bmn}:${name}` : doc.id != null ? `wh:${doc.id}` : null);
}

/** Webhook-dokument fra boligmappa-ms. id er raden i pending_documents når den finnes. */
type StashDoc = Pick<MsWebhookDocument, "boligmappaNumber" | "documentUrl" | "fileName"> & { id: number | null };

interface StashLookup {
  ownerKind(bmn: string): "building" | "unit";
  held(kind: string, bmn: string): Promise<Map<string, HeldFile>>;
  archive(bmn: string): Promise<ArchiveHit>;
}

function stashLookup(env: Env, orgId: string, buildingBmns: Set<string>, unitBmns: Set<string>): StashLookup {
  const heldCache = new Map<string, Map<string, HeldFile>>();
  const archiveCache = new Map<string, ArchiveHit>();
  return {
    ownerKind: (bmn) => (unitBmns.has(bmn) && !buildingBmns.has(bmn) ? "unit" : "building"),
    async held(kind, bmn) {
      const key = `${kind}\n${bmn}`;
      const cached = heldCache.get(key);
      if (cached) return cached;
      const loaded = await filesOnOwner(env, orgId, kind, bmn);
      heldCache.set(key, loaded);
      return loaded;
    },
    async archive(bmn) {
      const cached = archiveCache.get(bmn);
      if (cached) return cached;
      const loaded = await archiveOnBuilding(env, orgId, bmn);
      archiveCache.set(bmn, loaded);
      return loaded;
    },
  };
}

/** Ett webhook-dokument inn i mellomlageret. "new" betyr at det venter på nedlasting. */
async function stashWebhookDocument(env: Env, orgId: string, doc: StashDoc, look: StashLookup): Promise<"new" | "held" | "skipped"> {
  const bmn = doc.boligmappaNumber?.trim();
  const filename = doc.fileName?.trim().slice(0, 200) || null;
  const title = (filename || "Dokument fra Boligmappa").slice(0, 200);
  const names = canonNames(filename, title);
  if (!bmn) return "skipped";
  // Webhook-lenka kan ikke fornyes. Fila står i dokumentlista under eget id og navn, så den kommer inn derfra.
  if (presignExpired(doc.documentUrl)) return "skipped";
  const ownerKind = look.ownerKind(bmn);
  const remoteId = webhookRemoteId(doc, ownerKind, bmn, names[0] ?? null);
  if (!remoteId) return "skipped";
  const known = await first<{ remote_id: string }>(env.DB, `SELECT remote_id FROM bm_documents WHERE org_id = ? AND remote_id = ?`, orgId, remoteId);
  if (known) return "held";
  const held = await look.held(ownerKind, bmn);
  if (names.some((name) => held.has(name))) return "held";
  let importedId: string | null = null;
  if (ownerKind === "building") {
    const archive = await look.archive(bmn);
    importedId = archive.byId.get(remoteId) ?? names.map((name) => archive.byName.get(name)).find((id) => id != null) ?? null;
  }
  await env.DB.prepare(
    `INSERT INTO bm_documents (org_id, remote_id, owner_kind, owner_bmn, title, filename, category, download_url, error, imported_document_id)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)
     ON CONFLICT(org_id, remote_id) DO UPDATE SET imported_document_id = excluded.imported_document_id
     WHERE imported_document_id IS NULL AND excluded.imported_document_id IS NOT NULL`,
  )
    .bind(orgId, remoteId, ownerKind, bmn, title, filename, doc.documentUrl, importedId)
    .run();
  for (const name of names) {
    if (!held.has(name)) held.set(name, { remote_id: remoteId, imported_document_id: importedId });
  }
  return importedId ? "held" : "new";
}

/**
 * Legg inn webhook-dokumenter fra boligmappa-ms. Mellomlageret overlapper ofte lista.
 * Samme fil hoppes over. Én side per steg. Når siden er tom, venter vi til listene åpnes på nytt.
 */
async function pullWebhookDocuments(env: Env, orgId: string, orgNr: string): Promise<void> {
  const state = await first<{ webhook_after: number; webhook_at: number | null }>(
    env.DB,
    `SELECT webhook_after, webhook_at FROM bm_sources WHERE org_id = ?`,
    orgId,
  );
  if (!state || state.webhook_at) return;
  if (!env.BOLIGMAPPA_MS_KEY) {
    await env.DB.prepare(`UPDATE bm_sources SET webhook_at = ? WHERE org_id = ?`).bind(now(), orgId).run();
    return;
  }
  let page: { documents: MsWebhookDocument[]; nextCursor: number | null };
  try {
    page = await fetchWebhookDocuments(env, orgNr, state.webhook_after ?? 0);
  } catch (err) {
    console.warn("Fikk ikke hentet webhook-dokumenter", orgId, err instanceof Error ? err.message : err);
    await env.DB.prepare(`UPDATE bm_sources SET webhook_at = ? WHERE org_id = ?`).bind(now(), orgId).run();
    return;
  }

  const [buildings, units] = await Promise.all([
    all<{ bmn: string }>(env.DB, `SELECT bmn FROM bm_buildings WHERE org_id = ?`, orgId),
    all<{ bmn: string }>(env.DB, `SELECT bmn FROM bm_units WHERE org_id = ?`, orgId),
  ]);
  const look = stashLookup(env, orgId, new Set(buildings.map((row) => row.bmn)), new Set(units.map((row) => row.bmn)));
  for (const doc of page.documents) await stashWebhookDocument(env, orgId, doc, look);

  await env.DB.prepare(
    `UPDATE bm_documents SET owner_kind = 'unit'
     WHERE org_id = ? AND imported_document_id IS NULL AND owner_kind = 'building'
       AND EXISTS (SELECT 1 FROM bm_units u WHERE u.org_id = bm_documents.org_id AND u.bmn = bm_documents.owner_bmn)
       AND NOT EXISTS (SELECT 1 FROM bm_buildings b WHERE b.org_id = bm_documents.org_id AND b.bmn = bm_documents.owner_bmn)`,
  )
    .bind(orgId)
    .run();

  const tail = page.documents[page.documents.length - 1];
  const last = tail ? Number(tail.id) || state.webhook_after || 0 : state.webhook_after ?? 0;
  const caughtUp = page.nextCursor == null;
  await env.DB.prepare(`UPDATE bm_sources SET webhook_after = ?, webhook_at = ? WHERE org_id = ?`)
    .bind(last, caughtUp ? now() : null, orgId)
    .run();
}

type ListOutcome = { kind: "done" } | { kind: "ok" } | { kind: "pause"; retryAfterMs: number | null };

/** Flere dokumentlister samtidig. Svarene skrives etterpå, ett bygg av gangen. */
async function listDocumentPages(env: Env, orgId: string): Promise<ListOutcome> {
  const owners = await nextDocOwners(env, orgId, LIST_CONCURRENCY);
  if (owners.length === 0) return { kind: "done" };
  const fetched = await Promise.all(
    owners.map(async (owner) => {
      const page = owner.docs_page + 1;
      const entity = owner.kind === "building" ? "buildings" : "properties";
      try {
        const data = await apiGet(env, `${entity}/${encodeURIComponent(owner.bmn)}/documents?page=${page}&pageSize=${PAGE_SIZE}`, { failFast: [429], tries: 2 });
        return { owner, page, data, error: null as unknown };
      } catch (error) {
        return { owner, page, data: null, error };
      }
    }),
  );
  let anyOk = false;
  let anyTransient = false;
  let rateLimited = false;
  let retryAfterMs: number | null = null;
  for (const row of fetched) {
    if (row.data && !row.error) {
      if (row.data.notFound && row.page === 1) await noteNotFound(env, orgId, row.owner);
      else await storeDocPage(env, orgId, row.owner, row.page, row.data.items, row.data.pageCount, row.data.total);
      anyOk = true;
      continue;
    }
    if (isRateLimited(row.error)) {
      rateLimited = true;
      if (row.error.retryAfterMs != null) retryAfterMs = Math.max(retryAfterMs ?? 0, row.error.retryAfterMs);
      continue;
    }
    if (isTransient(row.error)) anyTransient = true;
    await noteListFailure(env, orgId, row.owner, row.error);
  }
  if (rateLimited || (!anyOk && anyTransient)) return { kind: "pause", retryAfterMs };
  return { kind: "ok" };
}

async function eachLimited<T>(items: T[], concurrency: number, run: (item: T) => Promise<void>, keepGoing: () => boolean): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const lanes = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      while (keepGoing()) {
        const current = next;
        if (current >= items.length) return;
        next = current + 1;
        await run(items[current]!);
      }
    }),
  );
}

function followDelay(imported: number, retryInMs: number | null, moved: boolean): number {
  if (retryInMs != null && retryInMs > 0) return retryInMs;
  return imported > 0 || moved ? 0 : IDLE_DELAY_MS;
}

export type SyncResult = SourceRow & { waited: boolean; retryInMs: number | null };

/**
 * Ett steg mot Boligmappa. Dokumentlister for flere bygg hentes samtidig. Kalles igjen til status er ready.
 * Feil teller opp fail_count og setter retry_at. Bakgrunnskall venter til retry_at, mens force (brukeren trykket selv) prøver med en gang.
 */
export async function syncChunk(env: Env, orgId: string, restart: boolean, opts: { force?: boolean } = {}): Promise<SyncResult> {
  if (!boligmappaConfigured(env)) throw new ApiError(503, "Boligmappa er ikke konfigurert på serveren");
  let source = await sourceOf(env, orgId);
  if (!source) throw new ApiError(400, "Legg inn organisasjonsnummeret først");
  if (restart) {
    await clearCache(env, orgId);
    source = {
      ...source,
      status: "syncing",
      phase: "buildings",
      page: 1,
      building_count: 0,
      unit_count: 0,
      document_count: 0,
      error: null,
      updated_at: now(),
      fail_count: 0,
      retry_at: null,
    };
    await saveSource(env, source);
  } else {
    if (!opts.force && source.status !== "ready" && source.retry_at && source.retry_at > now()) {
      return { ...source, waited: true, retryInMs: source.retry_at - now() };
    }
    // Oppdater på en ferdig kilde skal hente sider som mangler, uten å slette bygg og filer som allerede er inne.
    if (opts.force && (source.status === "ready" || source.phase === "done")) {
      await reopenDocumentLists(env, orgId);
      const fresh = await sourceOf(env, orgId);
      source = {
        ...(fresh ?? source),
        status: "syncing",
        phase: "buildings",
        page: 1,
        error: null,
        updated_at: now(),
        fail_count: 0,
        retry_at: null,
      };
      await saveSource(env, source);
    } else if (source.status !== "syncing") {
      source = { ...source, status: "syncing", error: null, updated_at: now() };
      await saveSource(env, source);
    }
  }

  let waited = false;
  let paused = false;
  try {
    do {
      if (source.phase === "buildings" || source.phase === "properties") {
        const path = source.phase === "buildings" ? "buildings" : "properties";
        const { items, pageCount, total } = await apiGet(env, `organizations/${source.org_nr}/${path}?page=${source.page}&pageSize=${PAGE_SIZE}`);
        const countSql = source.phase === "buildings" ? `SELECT COUNT(*) AS n FROM bm_buildings WHERE org_id = ?` : `SELECT COUNT(*) AS n FROM bm_units WHERE org_id = ?`;
        const before = await countWhere(env, countSql, orgId);
        if (source.phase === "buildings") {
          const rows = items.map((item) => buildingRow(orgId, item)).filter((r) => r != null);
          await storeBuildings(env, rows);
        } else {
          const rows = items.map((item) => unitRow(orgId, item)).filter((r) => r != null);
          await storeUnits(env, rows);
        }
        const have = await countWhere(env, countSql, orgId);
        if (source.phase === "buildings") source.building_count = have;
        else source.unit_count = have;
        const last = pageDone({ itemCount: items.length, page: source.page, pageCount, total, have, added: have - before });
        // Sameier står sjelden med byggene sine under org.nr i Boligmappa. Tilgangslistene fyller på.
        if (last && source.phase === "buildings" && (await addGrantedBuildings(env, orgId, source.org_nr))) {
          source.building_count = await countWhere(env, countSql, orgId);
        }
        if (last) {
          source.phase = source.phase === "buildings" ? "properties" : "documents";
          source.page = 1;
        } else {
          source.page += 1;
        }
      } else if (source.phase === "documents") {
        await pullWebhookDocuments(env, orgId, source.org_nr);
        const outcome = await listDocumentPages(env, orgId);
        if (outcome.kind === "done") {
          const docs = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ?`, orgId);
          source.document_count = docs?.n ?? 0;
          source.status = "ready";
          source.phase = "done";
          source.error = null;
          break;
        }
        if (outcome.kind === "pause") {
          paused = true;
          waited = true;
          source.updated_at = now();
          source.status = "syncing";
          source.fail_count = (source.fail_count ?? 0) + 1;
          source.error = "Boligmappa svarer tregt. Vi prøver igjen automatisk.";
          source.retry_at = now() + retryDelay(Math.min(source.fail_count, 5), outcome.retryAfterMs);
          break;
        }
      } else {
        source.status = "ready";
        break;
      }
      source.updated_at = now();
      source.error = null;
    } while (false);
    if (!paused) {
      source.fail_count = 0;
      source.retry_at = null;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Kunne ikke hente fra Boligmappa";
    const transient = isTransient(err);
    source.updated_at = now();
    source.fail_count = (source.fail_count ?? 0) + 1;
    if (transient && source.fail_count < GIVE_UP_AFTER) {
      waited = true;
      source.status = "syncing";
      source.error = "Boligmappa svarer tregt. Vi prøver igjen automatisk.";
    } else {
      source.status = "error";
      source.error = transient ? `Boligmappa har ikke svart på lenge (${message}). Trykk Oppdater for å prøve igjen.` : message;
    }
    source.retry_at = now() + retryDelay(source.fail_count, err instanceof TransientError ? err.retryAfterMs : null);
  }
  const docs = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ?`, orgId);
  source.document_count = docs?.n ?? source.document_count;
  await saveSource(env, source);
  return { ...source, waited, retryInMs: source.retry_at ? Math.max(0, source.retry_at - now()) : null };
}

export async function disconnectBoligmappa(env: Env, orgId: string, actor: BmActor): Promise<void> {
  await env.DB.prepare(`DELETE FROM bm_sources WHERE org_id = ?`).bind(orgId).run();
  await clearCache(env, orgId);
  await activityStatement(env, { orgId, actor, action: "boligmappa.disconnected", summary: "Koblet fra Boligmappa" })
    .run()
    .catch(() => undefined);
}

async function agentCounts(env: Env, orgId: string): Promise<{ total: number; withTool: number }> {
  const rows = await all<{ tools: string }>(env.DB, `SELECT tools FROM agents WHERE org_id = ?`, orgId);
  return {
    total: rows.length,
    withTool: rows.filter((r) => parseJson<string[]>(r.tools, []).includes("boligmappa")).length,
  };
}

export async function boligmappaTree(env: Env, orgId: string): Promise<BmTree> {
  const source = await sourceOf(env, orgId);
  const [agents, imported] = await Promise.all([
    agentCounts(env, orgId),
    Promise.all([
      first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM properties WHERE org_id = ? AND boligmappa_key IS NOT NULL`, orgId),
      first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM buildings WHERE org_id = ? AND boligmappa_number IS NOT NULL`, orgId),
      first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND boligmappa_id IS NOT NULL`, orgId),
    ]).then(([properties, buildings, documents]) => ({
      properties: properties?.n ?? 0,
      buildings: buildings?.n ?? 0,
      documents: documents?.n ?? 0,
    })),
  ]);
  const empty: BmTree = {
    configured: boligmappaConfigured(env),
    orgNr: source?.org_nr ?? null,
    status: source?.status ?? "idle",
    phase: source?.phase ?? "buildings",
    page: source?.page ?? 1,
    buildingCount: source?.building_count ?? 0,
    unitCount: source?.unit_count ?? 0,
    documentCount: source?.document_count ?? 0,
    error: source?.error ?? null,
    updatedAt: source?.updated_at ?? null,
    estates: [],
    agents,
    imported,
  };
  if (!source) return empty;

  const [buildings, units, docCounts, importedProps, importedBuildings] = await Promise.all([
    all<{ bmn: string; building_number: string | null; name: string; address: string | null; postal_code: string | null; city: string | null; municipality: string | null; gnr: string | null; bnr: string | null; building_type: string | null; year_built: number | null; area_m2: number | null; estate_key: string }>(
      env.DB,
      `SELECT bmn, building_number, name, address, postal_code, city, municipality, gnr, bnr, building_type, year_built, area_m2, estate_key FROM bm_buildings WHERE org_id = ? ORDER BY name`,
      orgId,
    ),
    all<{ bmn: string; building_bmn: string | null; building_number: string | null; name: string; address: string | null; unit_number: string | null; estate_key: string }>(
      env.DB,
      `SELECT bmn, building_bmn, building_number, name, address, unit_number, estate_key FROM bm_units WHERE org_id = ? ORDER BY unit_number, name`,
      orgId,
    ),
    all<{ owner_kind: string; owner_bmn: string; n: number }>(env.DB, `SELECT owner_kind, owner_bmn, COUNT(*) AS n FROM bm_documents WHERE org_id = ? GROUP BY owner_kind, owner_bmn`, orgId),
    all<{ id: string; boligmappa_key: string }>(env.DB, `SELECT id, boligmappa_key FROM properties WHERE org_id = ? AND boligmappa_key IS NOT NULL`, orgId),
    all<{ id: string; boligmappa_number: string }>(env.DB, `SELECT id, boligmappa_number FROM buildings WHERE org_id = ? AND boligmappa_number IS NOT NULL`, orgId),
  ]);

  const docs = new Map(docCounts.map((d) => [`${d.owner_kind}:${d.owner_bmn}`, d.n]));
  const propByKey = new Map(importedProps.map((p) => [p.boligmappa_key, p.id]));
  const bldByBmn = new Map(importedBuildings.map((b) => [b.boligmappa_number, b.id]));
  const byNumber = new Map<string, string>();
  for (const b of buildings) if (b.building_number) byNumber.set(b.building_number, b.bmn);

  const unitsByBuilding = new Map<string, BmBuilding["units"]>();
  const orphans = new Map<string, { bmn: string; name: string; unitNumber: string | null; address: string | null; documentCount: number; estate: string }[]>();
  for (const u of units) {
    const parent = (u.building_bmn && buildings.some((b) => b.bmn === u.building_bmn) ? u.building_bmn : null) ?? (u.building_number ? byNumber.get(u.building_number) : null);
    const node = {
      bmn: u.bmn,
      name: u.unit_number ? `Boenhet ${u.unit_number}` : u.name,
      unitNumber: u.unit_number,
      address: u.address,
      documentCount: docs.get(`unit:${u.bmn}`) ?? 0,
    };
    if (parent) {
      const list = unitsByBuilding.get(parent) ?? [];
      list.push(node);
      unitsByBuilding.set(parent, list);
    } else {
      const list = orphans.get(u.estate_key) ?? [];
      list.push({ ...node, estate: u.estate_key });
      orphans.set(u.estate_key, list);
    }
  }

  const estates = new Map<string, BmEstate>();
  const ensure = (key: string, seed: Partial<BmEstate>): BmEstate => {
    const found = estates.get(key);
    if (found) return found;
    const created: BmEstate = {
      key,
      name: seed.name || "Eiendom",
      address: seed.address ?? null,
      postalCode: seed.postalCode ?? null,
      city: seed.city ?? null,
      municipality: seed.municipality ?? null,
      gnr: seed.gnr ?? null,
      bnr: seed.bnr ?? null,
      importedPropertyId: propByKey.get(key) ?? null,
      buildings: [],
      documents: 0,
    };
    estates.set(key, created);
    return created;
  };

  for (const b of buildings) {
    const estate = ensure(b.estate_key, {
      name: b.address || (b.gnr ? `gnr. ${b.gnr} / bnr. ${b.bnr ?? "–"}` : b.name),
      address: b.address,
      postalCode: b.postal_code,
      city: b.city,
      municipality: b.municipality,
      gnr: b.gnr,
      bnr: b.bnr,
    });
    const ownDocs = docs.get(`building:${b.bmn}`) ?? 0;
    const children = unitsByBuilding.get(b.bmn) ?? [];
    const childDocs = children.reduce((sum, u) => sum + u.documentCount, 0);
    estate.buildings.push({
      bmn: b.bmn,
      name: b.name,
      buildingNumber: b.building_number,
      buildingType: b.building_type,
      area: b.area_m2,
      yearBuilt: b.year_built,
      documentCount: ownDocs + childDocs,
      importedBuildingId: bldByBmn.get(b.bmn) ?? null,
      unitNumber: null,
      units: children,
    });
    estate.documents += ownDocs + childDocs;
  }

  for (const [key, list] of orphans) {
    const estate = ensure(key, { name: "Boenheter" });
    for (const u of list) {
      estate.buildings.push({
        bmn: `unit:${u.bmn}`,
        name: u.name,
        buildingNumber: null,
        buildingType: "Boenhet",
        area: null,
        yearBuilt: null,
        documentCount: u.documentCount,
        importedBuildingId: null,
        unitNumber: u.unitNumber,
        units: [],
      });
      estate.documents += u.documentCount;
    }
  }

  empty.estates = [...estates.values()].sort((a, b) => a.name.localeCompare(b.name, "nb"));
  return empty;
}

export async function listBmDocuments(env: Env, orgId: string, ownerBmn?: string): Promise<BmDocument[]> {
  const rows = await all<{
    remote_id: string;
    owner_kind: string;
    owner_bmn: string;
    title: string;
    filename: string | null;
    category: string | null;
    error: string | null;
    imported_document_id: string | null;
    building_name: string | null;
    unit_name: string | null;
    parent_bmn: string | null;
  }>(
    env.DB,
    `SELECT d.remote_id, d.owner_kind, d.owner_bmn, d.title, d.filename, d.category, d.error, d.imported_document_id,
            b.name AS building_name, u.name AS unit_name, u.building_bmn AS parent_bmn
     FROM bm_documents d
     LEFT JOIN bm_buildings b ON b.org_id = d.org_id AND d.owner_kind = 'building' AND b.bmn = d.owner_bmn
     LEFT JOIN bm_units u ON u.org_id = d.org_id AND d.owner_kind = 'unit' AND u.bmn = d.owner_bmn
     WHERE d.org_id = ?
     ORDER BY d.title
     LIMIT 400`,
    orgId,
  );
  return rows
    .filter((r) => {
      if (!ownerBmn) return true;
      return r.owner_bmn === ownerBmn || r.parent_bmn === ownerBmn;
    })
    .map((r) => ({
      remoteId: r.remote_id,
      title: r.title,
      filename: r.filename,
      category: r.category,
      ownerKind: r.owner_kind,
      ownerBmn: r.owner_bmn,
      ownerName: r.building_name ?? r.unit_name,
      importedDocumentId: r.imported_document_id,
      error: r.error,
    }));
}

interface CacheBuilding {
  bmn: string;
  building_number: string | null;
  name: string;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  municipality: string | null;
  gnr: string | null;
  bnr: string | null;
  building_type: string | null;
  year_built: number | null;
  area_m2: number | null;
  estate_key: string;
}

async function ensureProperty(env: Env, orgId: string, building: CacheBuilding): Promise<string> {
  const existing = await first<{ id: string }>(env.DB, `SELECT id FROM properties WHERE org_id = ? AND boligmappa_key = ?`, orgId, building.estate_key);
  if (existing) return existing.id;
  const id = newId("prp");
  const t = now();
  // Byggene fra Næringsmappa samles på én eiendom som heter som kunden. Forretningsadressen er ofte forvalterens, så den brukes ikke.
  const laft = building.estate_key.startsWith(LAFT_ESTATE) ? await first<{ name: string }>(env.DB, `SELECT name FROM orgs WHERE id = ?`, orgId) : null;
  const name = laft?.name || building.address || (building.gnr ? `gnr. ${building.gnr} / bnr. ${building.bnr ?? "–"}` : building.name);
  await insert(env.DB, "properties", {
    id,
    org_id: orgId,
    name: name.slice(0, 200),
    address: building.address,
    postal_code: building.postal_code,
    city: building.city,
    municipality: building.municipality,
    gnr: building.gnr,
    bnr: building.bnr,
    description: null,
    boligmappa_key: building.estate_key,
    created_at: t,
    updated_at: t,
  }).run();
  return id;
}

async function ensureBuilding(env: Env, orgId: string, propertyId: string, building: CacheBuilding): Promise<{ id: string; created: boolean; skipped: string | null }> {
  const realBmn = building.bmn.startsWith("unit:") ? null : building.bmn;
  if (realBmn) {
    const existing = await first<{ id: string }>(env.DB, `SELECT id FROM buildings WHERE org_id = ? AND boligmappa_number = ?`, orgId, realBmn);
    if (existing) return { id: existing.id, created: false, skipped: null };
    // Bygg lagt inn fra matrikkelen før Boligmappa hadde dem (typisk nye sameier) får nummeret i stedet for en kopi
    if (building.building_number) {
      const waiting = await first<{ id: string }>(
        env.DB,
        `SELECT id FROM buildings WHERE org_id = ? AND building_number = ? AND boligmappa_number IS NULL ORDER BY created_at LIMIT 1`,
        orgId,
        building.building_number,
      );
      if (waiting) {
        await env.DB.prepare(`UPDATE buildings SET boligmappa_number = ?, updated_at = ? WHERE id = ?`).bind(realBmn, now(), waiting.id).run();
        return { id: waiting.id, created: false, skipped: null };
      }
    }
  }
  try {
    await assertCanAddBuilding(env, orgId);
  } catch (err) {
    return { id: "", created: false, skipped: err instanceof Error ? err.message : "Kvoten er nådd" };
  }
  const id = newId("bld");
  const t = now();
  await insert(env.DB, "buildings", {
    id,
    org_id: orgId,
    property_id: propertyId,
    name: building.name,
    building_number: building.building_number,
    building_type: building.building_type,
    year_built: building.year_built,
    gross_area: building.area_m2,
    description: null,
    ifc_guid: null,
    boligmappa_number: realBmn,
    created_at: t,
    updated_at: t,
  }).run();
  return { id, created: true, skipped: null };
}

function downloadHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** API-lenker på boligmappa.no krever token. Signerte lagerlenker blir ugyldige hvis vi legger på Authorization. */
function boligmappaDownload(url: string): boolean {
  const host = downloadHost(url);
  return host === "boligmappa.no" || Boolean(host?.endsWith(".boligmappa.no"));
}

class StaleDownloadError extends Error {
  constructor() {
    super(DOWNLOAD_STALE);
    this.name = "StaleDownloadError";
  }
}

/**
 * Hent fila. Første byte har en frist. Når byte kommer, løper fristen på nytt,
 * så store tegninger får komme inn uten at en stille strøm henger.
 */
async function fetchFile(url: string, headers?: HeadersInit): Promise<Response> {
  const controller = new AbortController();
  const started = Date.now();
  let timer = setTimeout(() => controller.abort(), HEADER_MS);
  const clear = () => clearTimeout(timer);
  const armIdle = () => {
    clear();
    const left = BODY_MAX_MS - (Date.now() - started);
    if (left <= 0) {
      controller.abort();
      return;
    }
    timer = setTimeout(() => controller.abort(), Math.min(BODY_IDLE_MS, left));
  };
  try {
    const res = await fetch(url, { headers, redirect: "follow", signal: controller.signal });
    if (res.status === 429) {
      clear();
      await res.body?.cancel().catch(() => undefined);
      const retryAfter = Number(res.headers.get("retry-after"));
      throw new TransientError("Boligmappa svarte 429", Number.isFinite(retryAfter) ? retryAfter * 1000 : null);
    }
    if (!res.ok || !res.body) {
      clear();
      return res;
    }
    armIdle();
    const wrapped = res.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          armIdle();
          out.enqueue(chunk);
        },
        flush() {
          clear();
        },
        cancel() {
          clear();
        },
      }),
    );
    return new Response(wrapped, { status: res.status, headers: res.headers });
  } catch (err) {
    clear();
    if (err instanceof TransientError) throw err;
    throw new TransientError(isTimeout(err) ? DOWNLOAD_ABORTED : "Fikk ikke kontakt med Boligmappa");
  }
}

/** Boligmappa-lenker får token med en gang. Et kall uten token kan henge til fristen, og da kommer fila aldri. */
async function openDownload(env: Env, url: string): Promise<Response> {
  const onBoligmappa = boligmappaDownload(url);
  const load = async (fresh: boolean) => {
    if (!onBoligmappa) return fetchFile(url);
    if (fresh) tokenCache = null;
    return fetchFile(url, { Authorization: `Bearer ${await accessToken(env)}` });
  };
  let res = await load(false);
  if (onBoligmappa && res.status === 401) {
    await res.body?.cancel().catch(() => undefined);
    res = await load(true);
  }
  if (res.ok) return res;
  const status = res.status;
  await res.body?.cancel().catch(() => undefined);
  if (status === 408 || status === 425 || status >= 500) throw new TransientError(DOWNLOAD_ABORTED);
  if (!onBoligmappa && (status === 400 || status === 401 || status === 403)) throw new StaleDownloadError();
  throw new Error(`Klarte ikke å laste ned dokumentet (${status})`);
}

/** Brukeren ba om filene på nytt. Avbrutte kopier og utløpte lenker får et nytt forsøk. Varige feil blir stående. */
export async function reviveFailedDownloads(env: Env, orgId: string, bmns: string[]): Promise<void> {
  const wanted = [...new Set(bmns.map((b) => b.trim()).filter(Boolean))].slice(0, 200);
  if (wanted.length === 0) return;
  const owners = new Set(wanted.map((b) => (b.startsWith("unit:") ? b.slice(5) : b)));
  const buildings = wanted.filter((b) => !b.startsWith("unit:"));
  for (let i = 0; i < buildings.length; i += 40) {
    const slice = buildings.slice(i, i + 40);
    const rows = await all<{ bmn: string }>(
      env.DB,
      `SELECT bmn FROM bm_units WHERE org_id = ? AND building_bmn IN (${slice.map(() => "?").join(", ")})`,
      orgId,
      ...slice,
    );
    for (const row of rows) owners.add(row.bmn);
  }
  const list = [...owners];
  for (let i = 0; i < list.length; i += 40) {
    const slice = list.slice(i, i + 40);
    const marks = RETRYABLE_DOWNLOAD_ERRORS.map(() => "?").join(", ");
    await env.DB.prepare(
      `UPDATE bm_documents SET error = NULL, attempts = 0
       WHERE org_id = ? AND imported_document_id IS NULL AND error IN (${marks})
         AND owner_bmn IN (${slice.map(() => "?").join(", ")})`,
    )
      .bind(orgId, ...RETRYABLE_DOWNLOAD_ERRORS, ...slice)
      .run();
  }
}

async function rememberImported(env: Env, orgId: string, remoteId: string, documentId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE bm_documents SET imported_document_id = ?, error = NULL WHERE org_id = ? AND remote_id = ? AND imported_document_id IS NULL`,
  )
    .bind(documentId, orgId, remoteId)
    .run();
}

async function downloadToPlank(
  env: Env,
  orgId: string,
  actor: BmActor,
  doc: { remote_id: string; title: string; filename: string | null; category: string | null; download_url: string | null },
  loc: { property_id: string; building_id: string | null },
): Promise<boolean> {
  if (!doc.download_url) throw new Error("Dokumentet har ingen nedlastingslenke");
  const already = await first<{ imported_document_id: string | null }>(env.DB, `SELECT imported_document_id FROM bm_documents WHERE org_id = ? AND remote_id = ?`, orgId, doc.remote_id);
  if (already?.imported_document_id) return false;
  const held = await first<{ id: string }>(env.DB, `SELECT id FROM documents WHERE org_id = ? AND boligmappa_id = ? LIMIT 1`, orgId, doc.remote_id);
  if (held) {
    await rememberImported(env, orgId, doc.remote_id, held.id);
    return false;
  }
  // Bare mellomlager-rader. To ekte dokument-id med samme navn skal begge lastes ned.
  if (isStashId(doc.remote_id) && loc.building_id) {
    const names = canonNames(doc.filename, doc.title);
    if (names.length > 0) {
      const rows = await all<{ id: string; filename: string; title: string }>(
        env.DB,
        `SELECT id, filename, title FROM documents WHERE org_id = ? AND building_id = ?`,
        orgId,
        loc.building_id,
      );
      const match = rows.find((row) => canonNames(row.filename, row.title).some((name) => names.includes(name)));
      if (match) {
        await rememberImported(env, orgId, doc.remote_id, match.id);
        return false;
      }
    }
  }
  const url = doc.download_url;
  const res = await openDownload(env, url);
  const filename = (doc.filename || doc.title || "dokument").replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 180);
  const id = newId("doc");
  const key = `orgs/${orgId}/documents/${id}/${filename}`;
  const length = Number(res.headers.get("content-length") ?? NaN);
  if ((Number.isFinite(length) && (length === 0 || length > MAX_DOC_BYTES)) || !res.body) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(Number.isFinite(length) && length > MAX_DOC_BYTES ? "Dokumentet er for stort" : "Dokumentet var tomt");
  }
  const reader = res.body.getReader();
  const opened = await reader.read();
  const firstChunk = opened.value ?? new Uint8Array();
  const declared = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  const sniffed = magicMime(firstChunk.subarray(0, 16));
  const mime = sniffed || (declared && declared !== "text/plain" && declared !== "application/octet-stream" && declared !== "binary/octet-stream" ? declared : guessMime(filename));
  let sentFirst = false;
  const source = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sentFirst) {
        sentFirst = true;
        if (firstChunk.byteLength) controller.enqueue(firstChunk);
        if (opened.done) controller.close();
        return;
      }
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  // R2 tar ikke imot en strøm uten kjent lengde. Med Content-Length bruker vi den.
  // Uten lengde leser vi én fil (nedlastingen er én om gangen) og stopper ved taket.
  let size = 0;
  try {
    if (Number.isFinite(length) && length > 0) {
      const fixed = new FixedLengthStream(length);
      const pipe = source.pipeTo(fixed.writable);
      await env.FILES.put(key, fixed.readable, { httpMetadata: { contentType: mime } });
      await pipe;
      size = length;
    } else {
      const incoming = source.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const next = await incoming.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > MAX_DOC_BYTES) {
          await incoming.cancel().catch(() => undefined);
          throw new Error("Dokumentet er for stort");
        }
        chunks.push(next.value);
      }
      if (size === 0) throw new Error("Dokumentet var tomt");
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      await env.FILES.put(key, body, { httpMetadata: { contentType: mime } });
    }
  } catch (err) {
    await env.FILES.delete(key).catch(() => undefined);
    if (err instanceof Error && /tomt|for stort/.test(err.message)) throw err;
    console.warn("Lagring av dokument feilet", err instanceof Error ? err.message : err);
    throw new TransientError(DOWNLOAD_ABORTED);
  }
  const t = now();
  await insert(env.DB, "documents", {
    id,
    org_id: orgId,
    property_id: loc.property_id,
    building_id: loc.building_id,
    floor_id: null,
    room_id: null,
    component_id: null,
    title: doc.title.slice(0, 200),
    filename,
    mime,
    size,
    r2_key: key,
    kind: kindOf(doc.category, filename),
    ns3451: null,
    status: "processing",
    uploaded_by: actor.type === "user" ? actor.id : null,
    boligmappa_id: doc.remote_id,
    created_at: t,
    updated_at: t,
  }).run();
  await env.DB.prepare(`UPDATE bm_documents SET imported_document_id = ?, error = NULL WHERE org_id = ? AND remote_id = ?`).bind(id, orgId, doc.remote_id).run();
  return true;
}

async function byIds<T>(env: Env, orgId: string, ids: string[], sqlPrefix: string): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 40) {
    const slice = ids.slice(i, i + 40);
    out.push(...(await all<T>(env.DB, `${sqlPrefix}(${slice.map(() => "?").join(", ")})`, orgId, ...slice)));
  }
  return out;
}

interface PendingDoc {
  remote_id: string;
  owner_kind: string;
  owner_bmn: string;
  title: string;
  filename: string | null;
  category: string | null;
  download_url: string | null;
}

async function pendingDocuments(env: Env, orgId: string, owners: { kind: string; bmn: string }[], limit: number): Promise<PendingDoc[]> {
  const found: PendingDoc[] = [];
  for (let i = 0; i < owners.length && found.length < limit; i += 30) {
    const slice = owners.slice(i, i + 30);
    const clause = slice.map(() => `(owner_kind = ? AND owner_bmn = ?)`).join(" OR ");
    const params = slice.flatMap((o) => [o.kind, o.bmn]);
    const rows = await all<PendingDoc>(
      env.DB,
      `SELECT remote_id, owner_kind, owner_bmn, title, filename, category, download_url FROM bm_documents
       WHERE org_id = ? AND imported_document_id IS NULL AND error IS NULL AND (${clause}) ORDER BY attempts, remote_id LIMIT ?`,
      orgId,
      ...params,
      limit - found.length,
    );
    found.push(...rows);
  }
  return found;
}

async function countPending(env: Env, orgId: string, owners: { kind: string; bmn: string }[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < owners.length; i += 30) {
    const slice = owners.slice(i, i + 30);
    const clause = slice.map(() => `(owner_kind = ? AND owner_bmn = ?)`).join(" OR ");
    const params = slice.flatMap((o) => [o.kind, o.bmn]);
    const row = await first<{ n: number }>(
      env.DB,
      `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ? AND imported_document_id IS NULL AND error IS NULL AND (${clause})`,
      orgId,
      ...params,
    );
    n += row?.n ?? 0;
  }
  return n;
}

export interface ImportProgress {
  createdProperties: number;
  createdBuildings: number;
  importedDocuments: number;
  remainingDocuments: number;
  message: string | null;
  done: boolean;
  /** Satt når Boligmappa svarte 429. Neste steg bør vente så lenge. */
  retryInMs: number | null;
}

interface ImportCtx {
  waitUntil(promise: Promise<unknown>): void;
  /** Agenten skal ikke tolke PDF-er i samtalen. Køen gjør det etterpå. */
  deferProcessing?: boolean;
}

async function noteDownloadAttempt(
  env: Env,
  orgId: string,
  remoteId: string,
  message: string,
  cap: number,
): Promise<{ attempts: number; error: string | null } | null> {
  return first(
    env.DB,
    `UPDATE bm_documents SET attempts = attempts + 1, error = CASE WHEN attempts + 1 >= ? THEN ? ELSE NULL END
     WHERE org_id = ? AND remote_id = ? AND imported_document_id IS NULL
     RETURNING attempts, error`,
    cap,
    message,
    orgId,
    remoteId,
  );
}

/** Hent dokumentlista på nytt for én eier, så utløpte signaturer byttes ut. Sidene tas alle, også når fila allerede er telt. */
async function refreshOwnerLinks(env: Env, orgId: string, owner: { kind: "building" | "unit"; bmn: string }): Promise<void> {
  const entity = owner.kind === "building" ? "buildings" : "properties";
  for (let page = 1; page <= 20; page++) {
    const data = await apiGet(env, `${entity}/${encodeURIComponent(owner.bmn)}/documents?page=${page}&pageSize=${PAGE_SIZE}`, { failFast: [429], tries: 2 });
    if (data.items.length === 0) return;
    await storeDocuments(env, orgId, owner.kind, owner.bmn, data.items);
    if (data.pageCount != null && data.pageCount > 0 && page >= data.pageCount) return;
    if ((data.pageCount == null || data.pageCount <= 0) && data.items.length < PAGE_SIZE) return;
  }
}

/** Utløpte lenker får ny adresse fra lista. Etter nok forsøk blir de liggende, så hentingen ikke går i ring. */
async function refreshStaleDownloads(env: Env, orgId: string, docs: PendingDoc[]): Promise<{ retryAfterMs: number | null }> {
  // Webhook-kopier får aldri ny lenke fra lista, og fila ligger der under eget id. Raden er da bare en død kopi.
  for (const doc of docs.filter((row) => isStashId(row.remote_id))) {
    await env.DB.prepare(`DELETE FROM bm_documents WHERE org_id = ? AND remote_id = ? AND imported_document_id IS NULL`).bind(orgId, doc.remote_id).run();
  }
  const owners: { kind: "building" | "unit"; bmn: string; docs: PendingDoc[] }[] = [];
  for (const doc of docs.filter((row) => !isStashId(row.remote_id))) {
    const kind = doc.owner_kind === "unit" ? "unit" : "building";
    let owner = owners.find((row) => row.kind === kind && row.bmn === doc.owner_bmn);
    if (!owner) {
      owner = { kind, bmn: doc.owner_bmn, docs: [] };
      owners.push(owner);
    }
    owner.docs.push(doc);
  }
  let retryAfterMs: number | null = null;
  for (const owner of owners.slice(0, 4)) {
    let stillPending = false;
    for (const doc of owner.docs) {
      const row = await noteDownloadAttempt(env, orgId, doc.remote_id, DOWNLOAD_STALE, MAX_STALE_ATTEMPTS);
      if (!row?.error) stillPending = true;
    }
    if (!stillPending) continue;
    try {
      await refreshOwnerLinks(env, orgId, owner);
    } catch (err) {
      if (isRateLimited(err)) {
        retryAfterMs = Math.max(retryAfterMs ?? 0, err.retryAfterMs ?? 2_000);
        break;
      }
      console.warn("Fikk ikke ny nedlastingslenke", orgId, owner.bmn, err instanceof Error ? err.message : err);
    }
  }
  return { retryAfterMs };
}

/** Legger valgte bygg inn i porteføljen og henter noen dokumenter av gangen. */
export async function importSelection(env: Env, orgId: string, actor: BmActor, bmns: string[], ctx: ImportCtx): Promise<ImportProgress> {
  const wanted = [...new Set(bmns.map((b) => b.trim()).filter(Boolean))].slice(0, 200);
  if (wanted.length === 0) throw new ApiError(400, "Velg minst ett bygg");
  const real = wanted.filter((b) => !b.startsWith("unit:"));
  const unitIds = wanted.filter((b) => b.startsWith("unit:")).map((b) => b.slice(5));

  const buildings = await byIds<CacheBuilding>(
    env,
    orgId,
    real,
    `SELECT bmn, building_number, name, address, postal_code, city, municipality, gnr, bnr, building_type, year_built, area_m2, estate_key FROM bm_buildings WHERE org_id = ? AND bmn IN `,
  );
  const units = await byIds<CacheBuilding>(
    env,
    orgId,
    unitIds,
    `SELECT bmn, NULL AS building_number, name, address, postal_code, city, NULL AS municipality, NULL AS gnr, NULL AS bnr, 'Boenhet' AS building_type, NULL AS year_built, NULL AS area_m2, estate_key FROM bm_units WHERE org_id = ? AND bmn IN `,
  );

  let createdProperties = 0;
  let createdBuildings = 0;
  let message: string | null = null;
  const placed: { propertyId: string; buildingId: string | null; owners: { kind: string; bmn: string }[] }[] = [];

  for (const building of buildings) {
    const before = await first<{ id: string }>(env.DB, `SELECT id FROM properties WHERE org_id = ? AND boligmappa_key = ?`, orgId, building.estate_key);
    const propertyId = await ensureProperty(env, orgId, building);
    if (!before) createdProperties++;
    const result = await ensureBuilding(env, orgId, propertyId, building);
    if (result.skipped) {
      message = result.skipped;
      break;
    }
    if (result.created) createdBuildings++;
    const children = await all<{ bmn: string }>(
      env.DB,
      `SELECT bmn FROM bm_units WHERE org_id = ? AND (building_bmn = ? OR (building_number IS NOT NULL AND building_number = ?))`,
      orgId,
      building.bmn,
      building.building_number,
    );
    placed.push({
      propertyId,
      buildingId: result.id,
      owners: [{ kind: "building", bmn: building.bmn }, ...children.map((c) => ({ kind: "unit", bmn: c.bmn }))],
    });
  }

  for (const unit of units) {
    const asBuilding = { ...unit, bmn: `unit:${unit.bmn}` };
    const before = await first<{ id: string }>(env.DB, `SELECT id FROM properties WHERE org_id = ? AND boligmappa_key = ?`, orgId, unit.estate_key);
    const propertyId = await ensureProperty(env, orgId, asBuilding);
    if (!before) createdProperties++;
    placed.push({ propertyId, buildingId: null, owners: [{ kind: "unit", bmn: unit.bmn }] });
  }

  const owners = placed.flatMap((p) => p.owners);
  const pending = await pendingDocuments(env, orgId, owners, DOCS_PER_STEP);
  const importedIds: string[] = [];
  const staleDocs: PendingDoc[] = [];
  let rateLimited = false;
  let rateAfter: number | null = null;
  let sawTransient = false;
  const started = Date.now();
  // Noen filer i parallell. Strømmen går rett til R2, og vi starter ikke en ny bølge hvis den første brukte opp tiden eller fikk 429.
  await eachLimited(
    pending,
    DOWNLOAD_CONCURRENCY,
    async (doc) => {
      const home = placed.find((p) => p.owners.some((o) => o.kind === doc.owner_kind && o.bmn === doc.owner_bmn));
      if (!home) return;
      try {
        const stored = await downloadToPlank(env, orgId, actor, doc, { property_id: home.propertyId, building_id: home.buildingId });
        if (!stored) return;
        const id = await first<{ imported_document_id: string }>(env.DB, `SELECT imported_document_id FROM bm_documents WHERE org_id = ? AND remote_id = ?`, orgId, doc.remote_id);
        if (id?.imported_document_id) importedIds.push(id.imported_document_id);
      } catch (err) {
        if (isRateLimited(err)) {
          rateLimited = true;
          if (err.retryAfterMs != null) rateAfter = Math.max(rateAfter ?? 0, err.retryAfterMs);
          return;
        }
        if (err instanceof StaleDownloadError) {
          staleDocs.push(doc);
          return;
        }
        console.warn("Dokumentnedlasting feilet", orgId, doc.remote_id, err instanceof Error ? err.message : err);
        const permanent = !isTransient(err);
        if (!permanent) sawTransient = true;
        await noteDownloadAttempt(env, orgId, doc.remote_id, err instanceof Error ? err.message : "Nedlasting feilet", permanent ? 1 : MAX_DOC_ATTEMPTS);
      }
    },
    () => !rateLimited && Date.now() - started < QUEUE_WALL_MS,
  );
  if (!rateLimited && staleDocs.length > 0) {
    const refreshed = await refreshStaleDownloads(env, orgId, staleDocs);
    if (refreshed.retryAfterMs != null) {
      rateLimited = true;
      rateAfter = Math.max(rateAfter ?? 0, refreshed.retryAfterMs);
    }
  }
  const retryInMs = rateLimited ? Math.max(2_000, rateAfter ?? 0) : sawTransient && importedIds.length === 0 ? 20_000 : null;
  if (!ctx.deferProcessing) await scheduleProcessing(env, ctx, orgId, importedIds);
  const importedDocuments = importedIds.length;
  const remaining = await countPending(env, orgId, owners);

  if (createdBuildings > 0 || (importedDocuments > 0 && remaining === 0)) {
    await activityStatement(env, {
      orgId,
      actor,
      action: "boligmappa.imported",
      summary: createdBuildings > 0 ? `Hentet ${createdBuildings} bygg fra Boligmappa` : `Hentet dokumenter fra Boligmappa`,
    }).run();
  }

  return {
    createdProperties,
    createdBuildings,
    importedDocuments,
    remainingDocuments: remaining,
    message,
    done: remaining === 0,
    retryInMs,
  };
}

async function importedCounts(env: Env, orgId: string): Promise<{ buildings: number; documents: number }> {
  const [b, d] = await Promise.all([
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM buildings WHERE org_id = ? AND boligmappa_number IS NOT NULL`, orgId),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND boligmappa_id IS NOT NULL`, orgId),
  ]);
  return { buildings: b?.n ?? 0, documents: d?.n ?? 0 };
}

/** Bygg fra Næringsmappa som Boligmappa ikke viser under org.nr. Dokumentene finnes likevel per byggnummer. */
export const LAFT_ESTATE = "laft:";

export interface LaftBuilding {
  bmn: string;
  buildingNumber: string | null;
}

/**
 * Legger inn byggene fra Næringsmappa som mangler i lista fra Boligmappa. De samles på én eiendom per kunde.
 * Adressen står tom, så fillStreetNumbers kan slå den opp fra bygningsnummeret og gi bygget gatenavn.
 */
export async function addLaftBuildings(env: Env, orgId: string, orgNr: string, buildings: LaftBuilding[]): Promise<number> {
  const unique = new Map<string, string | null>();
  for (const building of buildings) {
    const bmn = building.bmn?.trim();
    if (!bmn) continue;
    const number = building.buildingNumber?.trim() || null;
    if (!unique.has(bmn) || (!unique.get(bmn) && number)) unique.set(bmn, number);
  }
  if (unique.size === 0) return 0;
  const rows = [...unique].map(([bmn, number]) => ({ bmn, number, name: `Bygg ${number ?? bmn}` }));
  const res = await env.DB.prepare(
    `INSERT INTO bm_buildings (org_id, bmn, building_number, name, estate_key, docs_fetched_at)
     SELECT ?1, json_extract(j.value, '$.bmn'), json_extract(j.value, '$.number'), json_extract(j.value, '$.name'), ?2, NULL
       FROM json_each(?3) j
      WHERE NOT EXISTS (SELECT 1 FROM bm_units u WHERE u.org_id = ?1 AND u.bmn = json_extract(j.value, '$.bmn'))
     ON CONFLICT(org_id, bmn) DO NOTHING`,
  )
    .bind(orgId, `${LAFT_ESTATE}${orgNr}`, JSON.stringify(rows))
    .run();
  return res.meta.changes ?? 0;
}

/**
 * Byggene org.nr har fått tilgang til i boligmappa-ms (sameier, tilgangslister fra Boligmappa).
 * Bygg som bare nås via en annen virksomhet med samme direktør, tas ikke med. null betyr at boligmappa-ms ikke svarte.
 */
export async function grantedLaftBuildings(env: Env, orgNr: string): Promise<LaftBuilding[] | null> {
  const granted = await fetchGrantedBuildings(env, orgNr);
  if (!granted) return null;
  return granted
    .filter((b) => b.boligmappaNumber && (b.ownerOrgNr === orgNr || b.sources.includes("custom-grant")))
    .map((b) => ({ bmn: b.boligmappaNumber!, buildingNumber: b.buildingNumber }));
}

/**
 * Legger inn byggene Boligmappa ikke viser under org.nr: tilgangslistene i boligmappa-ms, byggene kunden hadde
 * i Næringsmappa, og bygg som har fått Boligmappa-nummer for hånd på eiendommen deres.
 * En ny henting tømmer lista først, så dette kjøres hver gang. Returnerer antall nye, eller null når boligmappa-ms ikke svarte.
 */
export async function addGrantedBuildings(env: Env, orgId: string, orgNr: string): Promise<number | null> {
  const [granted, known] = await Promise.all([
    grantedLaftBuildings(env, orgNr),
    all<{ bmn: string | number; building_number: string | number | null }>(
      env.DB,
      `SELECT b.boligmappa_number AS bmn, b.building_number FROM buildings b JOIN properties p ON p.id = b.property_id
        WHERE b.org_id = ?1 AND b.boligmappa_number IS NOT NULL AND p.boligmappa_key = ?2
       UNION
       SELECT json_extract(j.value, '$.boligmappaNumber'), json_extract(j.value, '$.buildingNumber')
         FROM legacy_customers l, json_each(l.buildings) j
        WHERE l.org_nr = ?3 AND json_extract(j.value, '$.boligmappaNumber') IS NOT NULL`,
      orgId,
      `${LAFT_ESTATE}${orgNr}`,
      orgNr,
    ),
  ]);
  const buildings = [
    ...(granted ?? []),
    ...known.map((b) => ({ bmn: String(b.bmn), buildingNumber: b.building_number != null ? String(b.building_number) : null })),
  ];
  const added = buildings.length ? await addLaftBuildings(env, orgId, orgNr, buildings) : 0;
  if (!granted) return added || null;
  await env.DB.prepare(`UPDATE bm_sources SET grants_checked_at = ? WHERE org_id = ?`).bind(now(), orgId).run();
  return added;
}

/** Nye bygg der den første hentingen er ferdig. Sjekken lister dokumentene deres og laster dem ned. */
export async function fetchAddedBuildings(env: Env, orgId: string, actor: BmActor): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE bm_sources SET status = 'syncing', phase = 'documents', page = 1, error = NULL, fail_count = 0, retry_at = NULL, updated_at = ?
     WHERE org_id = ? AND auto_import = 0 AND ${TRANSFER_DONE_SQL} AND status = 'ready'`,
  )
    .bind(now(), orgId)
    .run();
  if (!res.meta.changes) return false;
  if (await enqueue(env, { kind: "watch", orgId, actor, steps: 0, refresh: false })) return true;
  await restoreSettledWatch(env, orgId);
  return false;
}

/**
 * Bygg (alias b i bm_buildings) som tas inn. Bygg fra tilgangslistene uten adresse og uten dokumenter ville blitt tomme
 * bygg uten navn. Med adresse tas de inn, så kunden ser bygget og at vi venter på dokumentene fra Boligmappa.
 */
const IMPORTABLE_BUILDING_SQL = `(b.estate_key NOT LIKE '${LAFT_ESTATE}%' OR b.address IS NOT NULL OR EXISTS (
  SELECT 1 FROM bm_documents d WHERE d.org_id = b.org_id AND d.owner_kind = 'building' AND d.owner_bmn = b.bmn
))`;

/** Bygg og løse boenheter som kan tas inn. `actionable` er hvor mange av dem som har noe nytt å hente. */
async function importableBmns(env: Env, orgId: string): Promise<{ picks: string[]; actionable: number; overQuota: number; limit: number }> {
  const buildings = await all<{ bmn: string; imported: number }>(
    env.DB,
    `SELECT b.bmn, EXISTS (SELECT 1 FROM buildings x WHERE x.org_id = b.org_id AND x.boligmappa_number = b.bmn) AS imported
     FROM bm_buildings b WHERE b.org_id = ? AND ${IMPORTABLE_BUILDING_SQL} ORDER BY b.name`,
    orgId,
  );
  const looseUnits = await all<{ bmn: string; imported: number }>(
    env.DB,
    `SELECT u.bmn, EXISTS (SELECT 1 FROM properties p WHERE p.org_id = u.org_id AND p.boligmappa_key = u.estate_key) AS imported
     FROM bm_units u WHERE u.org_id = ? AND NOT EXISTS (
       SELECT 1 FROM bm_buildings b WHERE b.org_id = u.org_id AND (b.bmn = u.building_bmn OR (u.building_number IS NOT NULL AND b.building_number = u.building_number))
     ) ORDER BY u.name`,
    orgId,
  );
  // Eiere med dokumenter som venter. Dokumenter på en boenhet hentes via bygget den hører til.
  const waiting = await all<{ pick: string }>(
    env.DB,
    `SELECT DISTINCT CASE WHEN d.owner_kind = 'building' THEN d.owner_bmn ELSE COALESCE((
       SELECT b.bmn FROM bm_buildings b WHERE b.org_id = d.org_id AND (b.bmn = u.building_bmn OR (u.building_number IS NOT NULL AND b.building_number = u.building_number)) LIMIT 1
     ), 'unit:' || d.owner_bmn) END AS pick
     FROM bm_documents d LEFT JOIN bm_units u ON d.owner_kind = 'unit' AND u.org_id = d.org_id AND u.bmn = d.owner_bmn
     WHERE d.org_id = ? AND d.imported_document_id IS NULL AND d.error IS NULL`,
    orgId,
  );
  const hasWaiting = new Set(waiting.map((w) => w.pick));
  const used = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM buildings WHERE org_id = ?`, orgId);
  const limit = await buildingLimit(env, orgId);
  const free = Math.max(0, limit - (used?.n ?? 0));
  const done = buildings.filter((b) => b.imported).map((b) => b.bmn);
  const fresh = buildings.filter((b) => !b.imported).map((b) => b.bmn);
  const units = looseUnits.map((u) => ({ pick: `unit:${u.bmn}`, imported: Boolean(u.imported) }));
  // Taket på 200 per steg må ikke fylles av bygg som allerede er inne, ellers blir resten aldri hentet.
  // Nye bygg innenfor kvoten først, så det som har dokumenter som venter, så nye boenheter og til slutt resten.
  const fresher = new Set([
    ...fresh.slice(0, free),
    ...done.filter((b) => hasWaiting.has(b)),
    ...units.filter((u) => hasWaiting.has(u.pick)).map((u) => u.pick),
    ...units.filter((u) => !u.imported).map((u) => u.pick),
  ]);
  // Bygg som allerede er inne og ikke har noe som venter, gir ingenting å gjøre. De tas bare med når det ikke er noe annet.
  return {
    picks: (fresher.size > 0 ? [...fresher] : [...new Set([...done, ...units.map((u) => u.pick)])]).slice(0, 200),
    actionable: fresher.size,
    overQuota: Math.max(0, fresh.length - free),
    limit,
  };
}

/** Ett steg i automatisk henting: først listene fra Boligmappa, så bygg og dokumenter inn i porteføljen. */
export async function autoImportStep(
  env: Env,
  orgId: string,
  actor: BmActor,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  opts: { force?: boolean } = {},
): Promise<AutoImportStep> {
  const source = await first<SourceRow & { auto_import: number }>(env.DB, `SELECT * FROM bm_sources WHERE org_id = ?`, orgId);
  const counts = await importedCounts(env, orgId);
  const base = {
    phase: source?.phase ?? "buildings",
    buildingCount: source?.building_count ?? 0,
    documentCount: source?.document_count ?? 0,
    importedBuildings: counts.buildings,
    importedDocuments: counts.documents,
    remainingDocuments: null,
    message: null,
    waited: false,
    retryInMs: null,
  };
  if (!source || !boligmappaConfigured(env)) return { ...base, stage: "off" };
  if (!source.auto_import && source.status === "ready") return { ...base, stage: "done" };

  if (source.status !== "ready") {
    // Dokumenter fra listene som alt er hentet, tas inn før neste (kanskje trege) liste, så kunden ser noe med en gang
    if (source.phase === "documents" && (await hasImportableNow(env, orgId))) {
      const step = await importStep(env, orgId, actor, ctx, base, false);
      // Ligger det som venter utenfor kvoten, går vi videre med listene i stedet for å gå i ring
      if (step.importedDocuments > base.importedDocuments || (step.remainingDocuments ?? 0) > 0) return step;
    }
    const step = await syncChunk(env, orgId, false, opts);
    if (step.status === "error" && step.fail_count >= AUTO_OFF_AFTER) {
      await env.DB.prepare(`UPDATE bm_sources SET auto_import = 0 WHERE org_id = ?`).bind(orgId).run();
    }
    return {
      ...base,
      stage: step.status === "error" ? "error" : "sync",
      phase: step.phase,
      buildingCount: step.building_count,
      documentCount: step.document_count,
      message: step.error,
      waited: step.waited,
      retryInMs: step.retryInMs,
    };
  }

  return importStep(env, orgId, actor, ctx, base, true);
}

/** Finnes det dokumenter i cachen som venter på å bli tatt inn? */
async function hasImportableNow(env: Env, orgId: string): Promise<boolean> {
  const row = await first<{ x: number }>(env.DB, `SELECT 1 AS x FROM bm_documents WHERE org_id = ? AND imported_document_id IS NULL AND error IS NULL LIMIT 1`, orgId);
  return Boolean(row);
}

async function importStep(
  env: Env,
  orgId: string,
  actor: BmActor,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  base: Omit<AutoImportStep, "stage">,
  listsReady: boolean,
): Promise<AutoImportStep> {
  const { picks, overQuota, limit } = await importableBmns(env, orgId);
  const quotaNote = overQuota > 0 ? `${overQuota} bygg venter fordi abonnementet dekker ${limit} bygg. Ta kontakt for flere.` : null;
  if (picks.length === 0) {
    if (listsReady) await env.DB.prepare(`UPDATE bm_sources SET auto_import = 0 WHERE org_id = ?`).bind(orgId).run();
    return { ...base, stage: listsReady ? "done" : "import", remainingDocuments: 0, message: quotaNote };
  }
  const result = await importSelection(env, orgId, actor, picks, ctx);
  const after = await importedCounts(env, orgId);
  const done = listsReady && result.done;
  if (done) await env.DB.prepare(`UPDATE bm_sources SET auto_import = 0 WHERE org_id = ?`).bind(orgId).run();
  return {
    ...base,
    stage: done ? "done" : "import",
    importedBuildings: after.buildings,
    importedDocuments: after.documents,
    remainingDocuments: result.remainingDocuments,
    message: result.message ?? quotaNote,
  };
}

/** Cron-kjøringen holder seg under grensen på 15 minutter. Køen tar normalt jobben før dette. */
const CRON_BUDGET_MS = 9 * 60_000;
const CRON_STEPS_PER_ORG = 24;

/** Køen oppdaterer updated_at på hvert steg. Eldre enn dette betyr at kjeden har dødd, og cron tar over. */
const TRANSFER_STALE_MS = 20 * 60_000;
/** Nye dokumenter etter den første overføringen sjekkes omtrent én gang i døgnet. */
const WATCH_INTERVAL_MS = 24 * 60 * 60_000;
/** Leie mens en sjekk pågår, så cron ikke starter en ny oppå den som går. */
const WATCH_LEASE_MS = 3 * 60 * 60_000;
/** Neste forsøk når Boligmappa ikke svarte, uten å vise hentingen som stoppet. */
const WATCH_RETRY_MS = 6 * 60 * 60_000;
/**
 * Tak på steg i én kjede, så en organisasjon ikke løper i det uendelige. Et steg går gjennom LIST_CONCURRENCY lister,
 * så taket må romme alle byggene og boenhetene til de største kundene med god margin.
 */
const MAX_CHAIN = 10_000;

interface TransferSource extends SourceRow {
  auto_import: number;
  transfer_chain: string | null;
  transfer_mail_at: number | null;
  notify_watermark: number | null;
  watch_at: number | null;
}

/** Den første overføringen er ferdig. Uten eier sendes ingen e-post, men vannmerket settes likevel. */
function transferDone(source: TransferSource | null): boolean {
  return Boolean(source && (source.transfer_mail_at || source.notify_watermark));
}

const TRANSFER_DONE_SQL = `(transfer_mail_at IS NOT NULL OR notify_watermark IS NOT NULL)`;

function transferActor(row: { user_id: string | null; name: string | null; email: string | null }): BmActor {
  return row.user_id
    ? { type: "user", id: row.user_id, name: row.name ?? row.email ?? "Bruker" }
    : { type: "agent", id: "boligmappa", name: "Boligmappa-henting" };
}

async function transferSourceOf(env: Env, orgId: string): Promise<TransferSource | null> {
  return first<TransferSource>(env.DB, `SELECT * FROM bm_sources WHERE org_id = ?`, orgId);
}

async function touchSource(env: Env, orgId: string): Promise<void> {
  await env.DB.prepare(`UPDATE bm_sources SET updated_at = ? WHERE org_id = ?`).bind(now(), orgId).run();
}

/**
 * Køen tar én organisasjon om gangen, og hver jobb kan vare et par minutter.
 * En ny kunde skal ikke vente på andres dokumentnedlasting før det første bygget vises.
 * Leien hindrer at køen gjør det samme oppslaget samtidig. Feilteksten står tom.
 */
const START_LEASE_MS = 90_000;

/** Starter overføringen. De første stegene kjøres med en gang. Køen tar resten. */
export async function startBoligmappaTransfer(
  env: Env,
  orgId: string,
  actor: BmActor,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<void> {
  await enableAutoImport(env, orgId);
  await kickTransfer(env, orgId, actor, ctx);
}

/**
 * Ny overføringskjede. Eldre kjeder for organisasjonen ser at tokenet er byttet og stopper ved neste steg.
 * refresh går gjennom alle dokumentlistene på nytt når resten er ferdig. En kjede som fortsetter der en annen stoppet,
 * skal ikke gjøre det, ellers begynner en stor kunde forfra hver gang og blir aldri ferdig.
 */
async function newTransferJob(env: Env, orgId: string, actor: BmActor, refresh = true): Promise<Extract<BoligmappaJob, { kind: "transfer" }>> {
  const chain = newId("chn");
  await env.DB.prepare(`UPDATE bm_sources SET transfer_chain = ? WHERE org_id = ?`).bind(chain, orgId).run();
  return { kind: "transfer", orgId, actor, steps: 0, refresh, chain };
}

async function kickTransfer(
  env: Env,
  orgId: string,
  actor: BmActor,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<void> {
  const job = await newTransferJob(env, orgId, actor);
  if (!ctx) {
    await enqueue(env, job);
    return;
  }
  const t = now();
  await env.DB.prepare(`UPDATE bm_sources SET status = 'syncing', error = NULL, retry_at = ?, updated_at = ? WHERE org_id = ?`).bind(t + START_LEASE_MS, t, orgId).run();
  await enqueue(env, job, START_LEASE_MS);
  ctx.waitUntil(
    (async () => {
      await env.DB.prepare(`UPDATE bm_sources SET retry_at = NULL, updated_at = ? WHERE org_id = ? AND error IS NULL`).bind(now(), orgId).run();
      const deadline = Date.now() + 25_000;
      let current = job;
      for (let i = 0; i < 4 && Date.now() < deadline; i++) {
        const follow = await runTransferStep(env, current, ctx);
        if (!follow) return;
        if (follow.delayMs > 2_000) {
          await enqueue(env, follow.job, follow.delayMs);
          return;
        }
        current = follow.job;
      }
      await enqueue(env, current);
    })().catch((err) => console.error("Oppstart av Boligmappa feilet", orgId, err)),
  );
}

/** Brukeren trykket prøv igjen. Feilede dokumenter får nye forsøk, og listene gås gjennom på nytt. */
export async function retryBoligmappaTransfer(
  env: Env,
  orgId: string,
  actor: BmActor,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<void> {
  const t = now();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE bm_sources SET auto_import = 1, status = 'syncing', error = NULL, fail_count = 0, retry_at = NULL, transfer_mail_at = NULL, notify_watermark = NULL, watch_at = NULL, updated_at = ? WHERE org_id = ?`,
    ).bind(t, orgId),
    env.DB.prepare(`UPDATE bm_documents SET error = NULL, attempts = 0 WHERE org_id = ? AND imported_document_id IS NULL`).bind(orgId),
  ]);
  await kickTransfer(env, orgId, actor, ctx);
}

/** Leser status. Gjør ingen arbeid, så siden kan spørre ofte. */
export async function transferStatus(env: Env, orgId: string): Promise<TransferStatus> {
  const source = await transferSourceOf(env, orgId);
  const listing = source?.status === "syncing" && source.phase === "documents";
  const [counts, pending, failed, agents, importable, lists] = await Promise.all([
    importedCounts(env, orgId),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ? AND imported_document_id IS NULL AND error IS NULL`, orgId),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ? AND imported_document_id IS NULL AND error IS NOT NULL`, orgId),
    agentCounts(env, orgId),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM bm_buildings b WHERE b.org_id = ? AND ${IMPORTABLE_BUILDING_SQL}`, orgId),
    listing
      ? first<{ checked: number; total: number }>(
          env.DB,
          `SELECT SUM(checked) AS checked, SUM(total) AS total FROM (
             SELECT COUNT(docs_fetched_at) AS checked, COUNT(*) AS total FROM bm_buildings WHERE org_id = ?1
             UNION ALL SELECT COUNT(docs_fetched_at), COUNT(*) FROM bm_units WHERE org_id = ?1
           )`,
          orgId,
        )
      : Promise.resolve(null),
  ]);
  // Bygg som aldri tas inn (fra tilgangslistene, uten adresse og dokumenter), skal ikke holde igjen «Legger inn bygg».
  const buildingCount = Math.min(source?.building_count ?? 0, importable?.n ?? 0);
  const base = {
    configured: boligmappaConfigured(env),
    buildingCount,
    importedBuildings: counts.buildings,
    documentCount: source?.document_count ?? 0,
    importedDocuments: counts.documents,
    remainingDocuments: pending?.n ?? 0,
    failedDocuments: failed?.n ?? 0,
    listsChecked: lists?.checked ?? 0,
    listsTotal: lists?.total ?? 0,
    message: source?.error ?? null,
    retryInMs: source?.retry_at && source.retry_at > now() ? source.retry_at - now() : null,
    mailed: Boolean(source?.transfer_mail_at),
    agentsWithTool: agents.withTool,
    agentsTotal: agents.total,
    phase: source?.phase ?? "buildings",
  };
  if (!source || !boligmappaConfigured(env)) return { ...base, active: false, stage: "off" };
  const active = source.auto_import === 1;
  const settled = !active && source.status === "ready" && source.phase === "done" && (pending?.n ?? 0) === 0;
  if ((source.transfer_mail_at || settled) && source.status !== "error") return { ...base, active, stage: "done" };
  if (source.status === "error") return { ...base, active, stage: "error" };
  if (counts.buildings === 0) return { ...base, active, stage: "buildings" };
  if (counts.buildings < buildingCount) return { ...base, active, stage: "import" };
  return { ...base, active, stage: "documents" };
}

interface BuildingLink {
  id: string;
  name: string;
  bmn: string | null;
  building_number: string | null;
}

async function buildingLink(env: Env, orgId: string, buildingId: string): Promise<BuildingLink> {
  const row = await first<BuildingLink>(
    env.DB,
    `SELECT id, name, NULLIF(TRIM(boligmappa_number), '') AS bmn, building_number FROM buildings WHERE org_id = ? AND id = ?`,
    orgId,
    buildingId,
  );
  if (!row) throw new ApiError(404, "Bygget finnes ikke");
  return row;
}

/** Dokumentlistene for bygget: bygget selv og boenhetene som hører til det. */
async function buildingListRows(env: Env, orgId: string, bmn: string) {
  const own = await first<{ building_number: string | null; docs_fetched_at: number | null; docs_error: string | null }>(
    env.DB,
    `SELECT building_number, docs_fetched_at, docs_error FROM bm_buildings WHERE org_id = ? AND bmn = ?`,
    orgId,
    bmn,
  );
  const units = await all<{ bmn: string; docs_fetched_at: number | null; docs_error: string | null }>(
    env.DB,
    `SELECT bmn, docs_fetched_at, docs_error FROM bm_units WHERE org_id = ? AND (bmn = ? OR building_bmn = ? OR (building_number IS NOT NULL AND building_number = ?))`,
    orgId,
    bmn,
    bmn,
    own?.building_number ?? null,
  );
  return { own, units };
}

/** Hva som skjer med dokumentene fra Boligmappa for ett bygg. Gjør ingen arbeid, så siden kan spørre ofte. */
export async function buildingBoligmappaStatus(env: Env, orgId: string, buildingId: string): Promise<BmBuildingStatus> {
  const building = await buildingLink(env, orgId, buildingId);
  const base: BmBuildingStatus = {
    linked: Boolean(building.bmn),
    bmn: building.bmn,
    state: "off",
    listed: 0,
    imported: 0,
    pending: 0,
    failed: 0,
    checkedAt: null,
    nextCheckAt: null,
    retryInMs: null,
    problem: null,
  };
  if (!building.bmn || !boligmappaConfigured(env)) return base;
  const source = await transferSourceOf(env, orgId);
  if (!source) return base;
  const bmn = building.bmn;
  const { own, units } = await buildingListRows(env, orgId, bmn);
  const [docs, archived] = await Promise.all([
    first<{ listed: number; pending: number | null; failed: number | null }>(
      env.DB,
      `SELECT COUNT(*) AS listed,
              SUM(CASE WHEN imported_document_id IS NULL AND error IS NULL THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN imported_document_id IS NULL AND error IS NOT NULL THEN 1 ELSE 0 END) AS failed
         FROM bm_documents d
        WHERE d.org_id = ?1 AND (
          (d.owner_kind = 'building' AND d.owner_bmn = ?2)
          OR (d.owner_kind = 'unit' AND d.owner_bmn IN (
            SELECT u.bmn FROM bm_units u WHERE u.org_id = ?1 AND (u.bmn = ?2 OR u.building_bmn = ?2 OR (u.building_number IS NOT NULL AND u.building_number = ?3))
          ))
        )`,
      orgId,
      bmn,
      own?.building_number ?? null,
    ),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND building_id = ? AND boligmappa_id IS NOT NULL`, orgId, buildingId),
  ]);
  const t = now();
  const rows = [...(own ? [own] : []), ...units];
  const imported = archived?.n ?? 0;
  const pending = docs?.pending ?? 0;
  const status: BmBuildingStatus = {
    ...base,
    listed: Math.max(docs?.listed ?? 0, imported),
    imported,
    pending,
    failed: docs?.failed ?? 0,
    checkedAt: rows.reduce<number | null>((latest, row) => (row.docs_fetched_at && row.docs_fetched_at > (latest ?? 0) ? row.docs_fetched_at : latest), null),
    nextCheckAt: !source.auto_import && source.watch_at && source.watch_at > t ? source.watch_at : null,
    retryInMs: source.retry_at && source.retry_at > t ? source.retry_at - t : null,
  };
  const slow = source.status === "syncing" && Boolean(source.error) && status.retryInMs != null;

  if (rows.length === 0) {
    if (source.status !== "ready") return { ...status, state: slow ? "waiting" : "listing", problem: slow ? source.error : null };
    return { ...status, state: "missing", problem: "Bygget står ikke i Boligmappa-listen til organisasjonen" };
  }
  if (source.status === "error") return { ...status, state: "waiting", problem: source.error, retryInMs: null };
  const open = rows.filter((row) => !row.docs_fetched_at);
  if (open.length > 0) {
    const trouble = open.find((row) => row.docs_error)?.docs_error ?? null;
    if (slow || trouble) return { ...status, state: "waiting", problem: trouble ?? source.error };
    return { ...status, state: "listing" };
  }
  if (pending > 0) return { ...status, state: slow ? "waiting" : "copying", problem: slow ? source.error : null };
  if (status.listed === 0) {
    const problem = rows.find((row) => row.docs_error)?.docs_error ?? null;
    return { ...status, state: problem ? "missing" : "empty", problem };
  }
  return { ...status, state: "done" };
}

/**
 * Brukeren ba om en ny sjekk av ett bygg. Lista åpnes på nytt, feilede filer får nye forsøk,
 * og jobben går i køen. Den daglige sjekken bruker samme løype, så nye filer varsles som vanlig.
 */
export async function checkBuildingNow(
  env: Env,
  orgId: string,
  buildingId: string,
  actor: BmActor,
  ctx: { waitUntil(promise: Promise<unknown>): void },
): Promise<BmBuildingStatus> {
  if (!boligmappaConfigured(env)) throw new ApiError(503, "Boligmappa er ikke konfigurert på serveren");
  const building = await buildingLink(env, orgId, buildingId);
  if (!building.bmn) throw new ApiError(400, "Bygget er ikke koblet til Boligmappa");
  const source = await transferSourceOf(env, orgId);
  if (!source) throw new ApiError(400, "Organisasjonen er ikke koblet til Boligmappa");
  const bmn = building.bmn;
  const { own, units } = await buildingListRows(env, orgId, bmn);
  if (!own && units.length === 0) await addLaftBuildings(env, orgId, source.org_nr, [{ bmn, buildingNumber: building.building_number }]);
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE bm_buildings SET docs_fetched_at = NULL, docs_page = 0, docs_attempts = 0, docs_error = NULL WHERE org_id = ? AND bmn = ?`).bind(orgId, bmn),
    env.DB.prepare(
      `UPDATE bm_units SET docs_fetched_at = NULL, docs_page = 0, docs_attempts = 0, docs_error = NULL
        WHERE org_id = ? AND (bmn = ? OR building_bmn = ? OR (building_number IS NOT NULL AND building_number = ?))`,
    ).bind(orgId, bmn, bmn, own?.building_number ?? null),
    // Står hentingen midt i bygg- eller boenhetslistene, tar den dokumentlistene etterpå
    env.DB.prepare(
      `UPDATE bm_sources SET status = 'syncing', phase = 'documents', page = 1, error = NULL, fail_count = 0, retry_at = NULL, updated_at = ?
        WHERE org_id = ? AND (status != 'syncing' OR phase = 'documents')`,
    ).bind(t, orgId),
  ]);
  await reviveFailedDownloads(env, orgId, [bmn]);
  await logActivity(env, { orgId, actor, action: "boligmappa.checked", entityType: "building", entityId: building.id, summary: `Sjekket Boligmappa på nytt for ${building.name}` });

  if (!source.auto_import) {
    if (transferDone(source)) {
      await holdWatch(env, orgId);
      const job: Extract<BoligmappaJob, { kind: "watch" }> = { kind: "watch", orgId, actor, steps: 0, refresh: false };
      if (!(await enqueue(env, job))) ctx.waitUntil(runWatchJob(env, job, ctx).catch((err) => console.error("Sjekk av bygg i Boligmappa feilet", orgId, err)));
    } else {
      const job: Extract<BoligmappaJob, { kind: "import" }> = { kind: "import", orgId, actor, bmns: [bmn], steps: 0, refresh: false };
      if (!(await enqueue(env, job))) ctx.waitUntil(runImportJob(env, job, ctx).catch((err) => console.error("Sjekk av bygg i Boligmappa feilet", orgId, err)));
    }
  }
  return buildingBoligmappaStatus(env, orgId, buildingId);
}

function brandFromId(id: string | null): (typeof BRANDS)[BrandId] {
  if (id === "naeringsmappa" || id === "sameie") return BRANDS[id];
  return BRANDS.plank;
}

/** Én e-post når overføringen er i mål, eller når den gir opp. Kolonnen hindrer flere utsendelser. */
async function notifyTransfer(env: Env, orgId: string, actor: BmActor, stopped: boolean): Promise<void> {
  const org = await first<{ name: string; brand: string | null }>(env.DB, `SELECT name, brand FROM orgs WHERE id = ?`, orgId);
  const owners = await all<{ email: string }>(
    env.DB,
    `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner' AND u.email IS NOT NULL`,
    orgId,
  );
  const counts = await importedCounts(env, orgId);
  const failed = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM bm_documents WHERE org_id = ? AND imported_document_id IS NULL AND error IS NOT NULL`, orgId);
  const found = await countWhere(env, `SELECT COUNT(*) AS n FROM bm_buildings WHERE org_id = ?`, orgId);
  const { overQuota, limit } = await importableBmns(env, orgId);
  const quotaNote = overQuota > 0 ? `${overQuota} bygg venter fordi abonnementet dekker ${limit} bygg.` : null;
  const failedCount = failed?.n ?? 0;
  const empty = counts.buildings === 0 && found === 0 && !stopped;
  const missed = !stopped && !empty && counts.documents === 0 && failedCount > 0;
  const halted = stopped || missed;
  const waiting = !halted && !empty && counts.documents === 0;
  const summary = halted
    ? "Hentingen fra Boligmappa fikk ikke inn dokumentene"
    : empty
      ? "Boligmappa hadde ingen bygg"
      : waiting
        ? "Boligmappa har ikke gitt oss dokumenter på byggene ennå"
        : `Overførte ${counts.documents} dokumenter fra Boligmappa`;
  if (!emailConfigured(env) || owners.length === 0 || !org) {
    await logActivity(env, { orgId, actor, action: halted ? "boligmappa.stopped" : "boligmappa.transferred", summary });
    return;
  }
  const claimed = await env.DB.prepare(`UPDATE bm_sources SET transfer_mail_at = ? WHERE org_id = ? AND transfer_mail_at IS NULL`).bind(now(), orgId).run();
  if (!claimed.meta.changes) return;
  try {
    const brand = brandFromId(org.brand);
    const url = `${brandOrigin(env, org.brand)}/o/${orgId}${halted || empty || waiting ? "" : "/documents"}`;
    const mail = boligmappaReadyEmail({
      brand: brand.name,
      orgName: org.name,
      buildings: counts.buildings,
      documents: counts.documents,
      failed: failedCount,
      empty,
      stopped,
      found,
      quotaNote,
      url,
    });
    await sendEmail(env, {
      to: owners.map((o) => o.email),
      from: emailFrom(env, brand),
      ...mail,
      idempotencyKey: stopped ? `bm-transfer-stopped-${orgId}` : missed ? `bm-transfer-missed-${orgId}` : `bm-transfer-done-${orgId}`,
    });
    await logActivity(env, { orgId, actor, action: halted ? "boligmappa.stopped" : "boligmappa.transferred", summary });
  } catch (err) {
    await env.DB.prepare(`UPDATE bm_sources SET transfer_mail_at = NULL WHERE org_id = ?`).bind(orgId).run();
    throw err;
  }
}

async function turnOffTransfer(env: Env, orgId: string): Promise<void> {
  await env.DB.prepare(`UPDATE bm_sources SET auto_import = 0, updated_at = ? WHERE org_id = ?`).bind(now(), orgId).run();
}

interface TransferFollow {
  job: Extract<BoligmappaJob, { kind: "transfer" }>;
  delayMs: number;
}

/** Ett steg: bygg inn først, deretter alle dokumentene, med samme retry som resten av Boligmappa. */
async function runTransferStep(env: Env, job: Extract<BoligmappaJob, { kind: "transfer" }>, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<TransferFollow | null> {
  if (job.steps >= MAX_CHAIN) {
    console.warn("Boligmappa-overføringen tar en pause etter mange steg", job.orgId);
    return null;
  }
  const source = await transferSourceOf(env, job.orgId);
  if (!source) return null;
  // Bare én kjede per organisasjon. Jobber fra før tokenet fantes tar det hvis ingen har det.
  if (!job.chain) {
    if (source.transfer_chain) return null;
    const chain = newId("chn");
    const claimed = await env.DB.prepare(`UPDATE bm_sources SET transfer_chain = ? WHERE org_id = ? AND transfer_chain IS NULL`).bind(chain, job.orgId).run();
    if (!claimed.meta.changes) return null;
    job = { ...job, chain };
  } else if (job.chain !== source.transfer_chain) {
    return null;
  }
  if (source.transfer_mail_at) {
    if (source.auto_import) await turnOffTransfer(env, job.orgId);
    return null;
  }
  const next = (delayMs: number, patch: Partial<Pick<typeof job, "refresh">> = {}): TransferFollow => ({
    job: { ...job, ...patch, steps: job.steps + 1 },
    delayMs,
  });
  const [counts, importable] = await Promise.all([
    importedCounts(env, job.orgId),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM bm_buildings b WHERE b.org_id = ? AND ${IMPORTABLE_BUILDING_SQL}`, job.orgId),
  ]);
  const importing = { waitUntil: (p: Promise<unknown>) => ctx.waitUntil(p), deferProcessing: true as const };

  // Bygg som aldri tas inn, må ikke telle her. Da ville hvert steg gått gjennom 200 bygg før fire nye lister.
  if (Math.min(source.building_count, importable?.n ?? 0) > counts.buildings) {
    // Uten noe nytt å hente ville et steg gått med til å gå gjennom 200 bygg som allerede er inne, og listene ville stått.
    const { picks, actionable } = await importableBmns(env, job.orgId);
    if (picks.length > 0 && actionable > 0) {
      const res = await importSelection(env, job.orgId, job.actor, picks, importing);
      const after = await importedCounts(env, job.orgId);
      // Dokumenter som venter uten at noe ble hentet eller skal prøves igjen, er ikke fremgang. Da går vi videre med listene.
      const progressed = after.buildings > counts.buildings || res.importedDocuments > 0 || (res.remainingDocuments > 0 && res.retryInMs != null);
      if (progressed && !res.message) {
        await touchSource(env, job.orgId);
        return next(followDelay(res.importedDocuments, res.retryInMs, after.buildings > counts.buildings));
      }
      if (progressed && res.message && res.remainingDocuments > 0) {
        await touchSource(env, job.orgId);
        return next(0);
      }
      if (source.status === "ready" && res.remainingDocuments === 0 && !job.refresh) {
        await finishTransfer(env, job);
        return null;
      }
    } else if (source.status === "ready" && !job.refresh) {
      await finishTransfer(env, job);
      return null;
    }
  }

  if (source.status !== "ready") {
    if (source.phase === "documents" && counts.buildings > 0 && (await hasImportableNow(env, job.orgId))) {
      const { picks, actionable } = await importableBmns(env, job.orgId);
      if (picks.length > 0 && actionable > 0) {
        const res = await importSelection(env, job.orgId, job.actor, picks, importing);
        if (res.importedDocuments > 0 || res.retryInMs != null) {
          await touchSource(env, job.orgId);
          return next(followDelay(res.importedDocuments, res.retryInMs, false));
        }
      }
    }
    const step = await syncChunk(env, job.orgId, false);
    if (step.status === "error" && !step.waited) {
      await turnOffTransfer(env, job.orgId);
      await notifyTransfer(env, job.orgId, job.actor, true);
      return null;
    }
    return next(step.waited ? (step.retryInMs ?? 0) : 0);
  }

  const { picks } = await importableBmns(env, job.orgId);
  if (picks.length > 0) {
    const res = await importSelection(env, job.orgId, job.actor, picks, importing);
    if (res.remainingDocuments > 0) {
      await touchSource(env, job.orgId);
      return next(followDelay(res.importedDocuments, res.retryInMs, false));
    }
    if (res.message && !job.refresh) {
      await finishTransfer(env, job);
      return null;
    }
  }

  if (job.refresh) {
    await reopenDocumentLists(env, job.orgId);
    return next(0, { refresh: false });
  }

  await finishTransfer(env, job);
  return null;
}

async function finishTransfer(env: Env, job: Extract<BoligmappaJob, { kind: "transfer" }>): Promise<void> {
  await notifyTransfer(env, job.orgId, job.actor, false);
  const t = now();
  await env.DB.prepare(
    `UPDATE bm_sources SET auto_import = 0, notify_watermark = COALESCE(notify_watermark, ?), watch_at = ?, updated_at = ? WHERE org_id = ?`,
  )
    .bind(t, t + WATCH_INTERVAL_MS, t, job.orgId)
    .run();
  await enqueue(env, { kind: "drain", orgId: job.orgId, steps: 0 });
}

async function runTransferJob(env: Env, job: Extract<BoligmappaJob, { kind: "transfer" }>, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
  const wall = Date.now() + QUEUE_WALL_MS;
  let follow = await runTransferStep(env, job, ctx);
  for (let round = 1; round < QUEUE_ROUNDS && follow && follow.delayMs === 0 && Date.now() < wall; round++) {
    follow = await runTransferStep(env, follow.job, ctx);
  }
  if (!follow) return;
  const queued = await enqueue(env, follow.job, follow.delayMs);
  if (!queued) await enableAutoImport(env, job.orgId);
}

/** Neste sjekk etter nye dokumenter. Alle får den. E-posten går bare til dem som har sagt ja. */
async function armWatch(env: Env, orgId: string, when: number): Promise<void> {
  await env.DB.prepare(`UPDATE bm_sources SET watch_at = ? WHERE org_id = ?`).bind(when, orgId).run();
}

/** Holder leien mens sjekken går, så cron ikke starter en ny oppå den. */
async function holdWatch(env: Env, orgId: string): Promise<void> {
  const until = now() + WATCH_LEASE_MS;
  await env.DB.prepare(`UPDATE bm_sources SET watch_at = ?, updated_at = ? WHERE org_id = ?`).bind(until, now(), orgId).run();
}

/** En feilet sjekk skal ikke se ut som den første hentingen stoppet. */
async function restoreSettledWatch(env: Env, orgId: string): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE bm_sources SET status = 'ready', phase = 'done', error = NULL, fail_count = 0, retry_at = NULL, updated_at = ?
     WHERE org_id = ? AND ${TRANSFER_DONE_SQL} AND auto_import = 0`,
  )
    .bind(now(), orgId)
    .run();
  return Boolean(res.meta.changes);
}

/** Lagrer valget, og setter i gang en sjekk når den første overføringen allerede er ferdig. */
export async function setBoligmappaNotify(env: Env, orgId: string, userId: string, on: boolean): Promise<void> {
  await env.DB.prepare(`UPDATE memberships SET bm_notify = ? WHERE org_id = ? AND user_id = ?`).bind(on ? 1 : 0, orgId, userId).run();
  if (!on) return;
  const t = now();
  // Ferdig overføring, også der den gamle e-posten aldri ble stemplet. Vannmerket
  // settes nå, så dokumentene som allerede ligger inne ikke blir et varsel.
  await env.DB.prepare(
    `UPDATE bm_sources SET notify_watermark = COALESCE(notify_watermark, ?), watch_at = COALESCE(watch_at, ?)
     WHERE org_id = ? AND auto_import = 0 AND status = 'ready' AND phase = 'done'`,
  )
    .bind(t, t, orgId)
    .run();
}

/** E-post om dokumenter som kom inn etter vannmerket. Den første overføringen har sin egen e-post. */
async function notifyNewDocuments(env: Env, orgId: string, actor: BmActor): Promise<void> {
  const source = await first<{ notify_watermark: number | null }>(env.DB, `SELECT notify_watermark FROM bm_sources WHERE org_id = ?`, orgId);
  if (!source) return;
  const watermark = source.notify_watermark ?? 0;
  const fresh = await first<{ n: number }>(
    env.DB,
    `SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND boligmappa_id IS NOT NULL AND created_at > ?`,
    orgId,
    watermark,
  );
  const count = Number(fresh?.n ?? 0);
  if (count === 0) {
    await env.DB.prepare(`UPDATE bm_sources SET notify_watermark = ? WHERE org_id = ? AND COALESCE(notify_watermark, 0) = ?`).bind(now(), orgId, watermark).run();
    return;
  }
  const org = await first<{ name: string; brand: string | null }>(env.DB, `SELECT name, brand FROM orgs WHERE id = ?`, orgId);
  const people = await all<{ email: string }>(
    env.DB,
    `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.org_id = ? AND m.bm_notify = 1 AND u.email IS NOT NULL
       AND (m.role != 'member' OR m.expires_at IS NULL OR m.expires_at > ?)`,
    orgId,
    now(),
  );
  if (!org || people.length === 0 || !emailConfigured(env)) {
    // Ingen skal ha e-post. Vannmerket flyttes, så den som slår på varsel senere ikke får alt som kom før.
    await env.DB.prepare(`UPDATE bm_sources SET notify_watermark = ? WHERE org_id = ? AND COALESCE(notify_watermark, 0) = ?`).bind(now(), orgId, watermark).run();
    return;
  }
  const titles = await all<{ title: string }>(
    env.DB,
    `SELECT title FROM documents WHERE org_id = ? AND boligmappa_id IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 8`,
    orgId,
    watermark,
  );
  const stamp = now();
  const claimed = await env.DB.prepare(`UPDATE bm_sources SET notify_watermark = ? WHERE org_id = ? AND COALESCE(notify_watermark, 0) = ?`)
    .bind(stamp, orgId, watermark)
    .run();
  if (!claimed.meta.changes) return;
  try {
    const brand = brandFromId(org.brand);
    const url = `${brandOrigin(env, org.brand)}/o/${orgId}/documents`;
    const mail = boligmappaNewDocumentsEmail({
      brand: brand.name,
      orgName: org.name,
      documents: count,
      titles: titles.map((row) => row.title),
      url,
    });
    await sendEmail(env, {
      to: people.map((person) => person.email),
      from: emailFrom(env, brand),
      ...mail,
      idempotencyKey: `bm-new-docs-${orgId}-${watermark}`,
    });
    await logActivity(env, {
      orgId,
      actor,
      action: "boligmappa.documents_arrived",
      summary: count === 1 ? "Varslet om ett nytt dokument fra Boligmappa" : `Varslet om ${count} nye dokumenter fra Boligmappa`,
    });
  } catch (err) {
    await env.DB.prepare(`UPDATE bm_sources SET notify_watermark = ? WHERE org_id = ? AND notify_watermark = ?`).bind(source.notify_watermark, orgId, stamp).run();
    throw err;
  }
}

interface WatchFollow {
  job: Extract<BoligmappaJob, { kind: "watch" }>;
  delayMs: number;
}

/** Ett steg i den stille sjekken. Sender ikke e-posten om at den første overføringen er ferdig. */
async function runWatchStep(env: Env, job: Extract<BoligmappaJob, { kind: "watch" }>, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<WatchFollow | null> {
  if (job.steps >= MAX_CHAIN) {
    await armWatch(env, job.orgId, now() + WATCH_RETRY_MS);
    return null;
  }
  const source = await transferSourceOf(env, job.orgId);
  if (!source || !transferDone(source) || source.auto_import) return null;
  await holdWatch(env, job.orgId);

  const next = (delayMs: number): WatchFollow => ({ job: { ...job, refresh: false, steps: job.steps + 1 }, delayMs });
  const importing = { waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise), deferProcessing: true as const };

  if (source.status !== "ready" || job.refresh) {
    const step = await syncChunk(env, job.orgId, false, { force: job.refresh && source.status === "ready" });
    if (step.status === "error") {
      if (await restoreSettledWatch(env, job.orgId)) await armWatch(env, job.orgId, now() + WATCH_RETRY_MS);
      return null;
    }
    if (step.status !== "ready") return next(step.waited ? (step.retryInMs ?? 0) : 0);
  }

  const { picks } = await importableBmns(env, job.orgId);
  if (picks.length > 0) {
    const res = await importSelection(env, job.orgId, job.actor, picks, importing);
    const blocked = Boolean(res.message) && res.importedDocuments === 0;
    if (res.remainingDocuments > 0 && !blocked) {
      await touchSource(env, job.orgId);
      return next(followDelay(res.importedDocuments, res.retryInMs, false));
    }
  }

  await notifyNewDocuments(env, job.orgId, job.actor);
  await armWatch(env, job.orgId, now() + WATCH_INTERVAL_MS);
  return null;
}

async function runWatchJob(env: Env, job: Extract<BoligmappaJob, { kind: "watch" }>, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
  const wall = Date.now() + QUEUE_WALL_MS;
  let follow = await runWatchStep(env, job, ctx);
  for (let round = 1; round < QUEUE_ROUNDS && follow && follow.delayMs === 0 && Date.now() < wall; round++) {
    follow = await runWatchStep(env, follow.job, ctx);
  }
  if (!follow) return;
  const queued = await enqueue(env, follow.job, follow.delayMs);
  if (!queued) await env.DB.prepare(`UPDATE bm_sources SET watch_at = ? WHERE org_id = ? AND watch_at IS NOT NULL`).bind(now(), job.orgId).run();
}

/** Cron: tar over hvis køen har stilnet, og kjører selv når køen ikke finnes. */
export async function runAutoImports(env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
  if (!boligmappaConfigured(env)) return;
  const rows = await all<{ org_id: string; user_id: string | null; name: string | null; email: string | null }>(
    env.DB,
    `SELECT s.org_id, u.id AS user_id, u.name, u.email FROM bm_sources s
     LEFT JOIN memberships m ON m.org_id = s.org_id AND m.role = 'owner'
     LEFT JOIN users u ON u.id = m.user_id
     WHERE s.auto_import = 1 AND (s.retry_at IS NULL OR s.retry_at <= ?) AND s.updated_at <= ? GROUP BY s.org_id ORDER BY s.updated_at LIMIT 5`,
    now(),
    now() - TRANSFER_STALE_MS,
  );
  for (const row of rows) {
    const actor = transferActor(row);
    let job = await newTransferJob(env, row.org_id, actor, false);
    if (env.BOLIGMAPPA_QUEUE) {
      const queued = await enqueue(env, job);
      if (queued) await touchSource(env, row.org_id);
      continue;
    }
    const deadline = Date.now() + CRON_BUDGET_MS;
    for (let i = 0; i < CRON_STEPS_PER_ORG && Date.now() < deadline; i++) {
      try {
        const follow = await runTransferStep(env, job, ctx);
        if (!follow) break;
        if (follow.delayMs > 60_000 || Date.now() + follow.delayMs > deadline) break;
        if (follow.delayMs > 0) await sleep(follow.delayMs);
        job = follow.job;
      } catch (err) {
        console.error("Automatisk Boligmappa-henting feilet", row.org_id, err);
        break;
      }
    }
  }
}

/**
 * Daglig sjekk etter nye bygg og dokumenter for alle der den første overføringen er ferdig. Uten watch_at er den på tur nå.
 * Hver cron-kjøring tar noen få, så Boligmappa ikke får alt på én gang.
 */
const WATCHES_PER_CRON = 4;

export async function runBoligmappaWatches(env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
  if (!boligmappaConfigured(env)) return;
  const due = now();
  const rows = await all<{ org_id: string; user_id: string | null; name: string | null; email: string | null }>(
    env.DB,
    `SELECT s.org_id, u.id AS user_id, u.name, u.email FROM bm_sources s
     JOIN orgs o ON o.id = s.org_id AND o.suspended_at IS NULL
     LEFT JOIN memberships m ON m.org_id = s.org_id AND m.role = 'owner'
     LEFT JOIN users u ON u.id = m.user_id
     WHERE (s.watch_at IS NULL OR s.watch_at <= ?)
       AND s.auto_import = 0
       AND (s.transfer_mail_at IS NOT NULL OR s.notify_watermark IS NOT NULL)
       AND s.status != 'error'
       AND (s.status = 'ready' OR s.updated_at <= ?)
     GROUP BY s.org_id ORDER BY s.watch_at LIMIT ${WATCHES_PER_CRON}`,
    due,
    due - TRANSFER_STALE_MS,
  );
  const deadline = Date.now() + CRON_BUDGET_MS;
  for (const row of rows) {
    if (!env.BOLIGMAPPA_QUEUE && Date.now() >= deadline) break;
    const lease = now() + WATCH_LEASE_MS;
    const claimed = await env.DB.prepare(`UPDATE bm_sources SET watch_at = ? WHERE org_id = ? AND (watch_at IS NULL OR watch_at <= ?)`).bind(lease, row.org_id, due).run();
    if (!claimed.meta.changes) continue;
    const source = await transferSourceOf(env, row.org_id);
    if (!source) continue;
    const pending = await first<{ x: number }>(
      env.DB,
      `SELECT 1 AS x FROM bm_documents WHERE org_id = ? AND imported_document_id IS NULL AND error IS NULL LIMIT 1`,
      row.org_id,
    );
    const job: Extract<BoligmappaJob, { kind: "watch" }> = {
      kind: "watch",
      orgId: row.org_id,
      actor: transferActor(row),
      steps: 0,
      refresh: source.status === "ready" && source.phase === "done" && !pending,
    };
    if (env.BOLIGMAPPA_QUEUE) {
      const queued = await enqueue(env, job);
      if (!queued) await env.DB.prepare(`UPDATE bm_sources SET watch_at = ? WHERE org_id = ?`).bind(now(), row.org_id).run();
      continue;
    }
    let current = job;
    for (let i = 0; i < CRON_STEPS_PER_ORG && Date.now() < deadline; i++) {
      try {
        const follow = await runWatchStep(env, current, ctx);
        if (!follow) break;
        if (follow.delayMs > 60_000 || Date.now() + follow.delayMs > deadline) break;
        if (follow.delayMs > 0) await sleep(follow.delayMs);
        current = follow.job;
      } catch (err) {
        console.error("Sjekk etter nye Boligmappa-dokumenter feilet", row.org_id, err);
        break;
      }
    }
  }
}

export type BoligmappaJob =
  | { kind: "sync"; orgId: string; steps: number }
  | { kind: "import"; orgId: string; actor: BmActor; bmns: string[]; steps: number; refresh: boolean }
  | { kind: "drain"; orgId: string; steps: number }
  | { kind: "transfer"; orgId: string; actor: BmActor; steps: number; refresh: boolean; chain?: string }
  | { kind: "watch"; orgId: string; actor: BmActor; steps: number; refresh: boolean }
  | { kind: "hook"; orgId: string; steps: number };

/** Dokumentlistene merkes ferdige selv om en kort side skjulte resten. Gå gjennom dem på nytt uten å slette det som er lagret. */
async function reopenDocumentLists(env: Env, orgId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`UPDATE bm_buildings SET docs_fetched_at = NULL, docs_page = 0, docs_attempts = 0, docs_error = NULL WHERE org_id = ?`).bind(orgId),
    env.DB.prepare(`UPDATE bm_units SET docs_fetched_at = NULL, docs_page = 0, docs_attempts = 0, docs_error = NULL WHERE org_id = ?`).bind(orgId),
    env.DB.prepare(`UPDATE bm_sources SET status = 'syncing', phase = 'documents', page = 1, error = NULL, fail_count = 0, retry_at = NULL, webhook_at = NULL, updated_at = ? WHERE org_id = ?`).bind(now(), orgId),
  ]);
}

function delaySeconds(ms: number | null | undefined): number {
  if (!ms || ms <= 0) return 0;
  return Math.min(900, Math.ceil(ms / 1000));
}

async function enqueue(env: Env, job: BoligmappaJob, delayMs = 0): Promise<boolean> {
  if (!env.BOLIGMAPPA_QUEUE) return false;
  const delay = delaySeconds(delayMs);
  try {
    await env.BOLIGMAPPA_QUEUE.send(job, delay > 0 ? { delaySeconds: delay } : undefined);
    return true;
  } catch (err) {
    console.error("Klarte ikke å legge Boligmappa i kø", err);
    return false;
  }
}

/** Tolking av PDF skjer i køen. Uten kø gjør HTTP-kallet det i waitUntil, mens agenten lar være. */
async function scheduleProcessing(env: Env, ctx: ImportCtx, orgId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  if (await enqueue(env, { kind: "drain", orgId, steps: 0 })) return;
  for (const id of ids) ctx.waitUntil(processDocument(env, id));
}

async function enableAutoImport(env: Env, orgId: string): Promise<void> {
  await env.DB.prepare(`UPDATE bm_sources SET auto_import = 1, retry_at = NULL WHERE org_id = ?`).bind(orgId).run();
}

/** Listene er ikke ferdige. Ett steg er kjørt; resten går i kø eller tas av cron. */
export async function continueBoligmappaSync(env: Env, orgId: string, actor: BmActor, delayMs: number | null): Promise<boolean> {
  const queued = await enqueue(env, { kind: "sync", orgId, steps: 0 }, delayMs ?? 0);
  if (!queued) await enableAutoImport(env, orgId);
  await logActivity(env, { orgId, actor, action: "boligmappa.continue", summary: "Fortsetter å hente lister fra Boligmappa" });
  return true;
}

/**
 * Ett importsteg er kjørt. Er det flere dokumenter eller lister igjen, fortsetter køen.
 * Returnerer false når det ikke er mer å hente (eller kvoten stoppet oss).
 */
export async function continueBoligmappaImport(env: Env, orgId: string, actor: BmActor, bmns: string[], res: ImportProgress): Promise<boolean> {
  if (res.message) return false;
  const needsDocs = res.remainingDocuments > 0;
  // refresh går gjennom dokumentlistene på nytt. En kort side kan ha blitt lagret som om den var den siste.
  const queued = await enqueue(env, { kind: "import", orgId, actor, bmns: bmns.slice(0, 200), steps: 0, refresh: true }, res.retryInMs ?? 0);
  if (!queued) {
    if (needsDocs) await enableAutoImport(env, orgId);
    return needsDocs;
  }
  const summary = needsDocs
    ? `Fortsetter å hente dokumenter fra Boligmappa (${res.remainingDocuments} igjen)`
    : "Sjekker dokumentlistene i Boligmappa på nytt";
  await logActivity(env, { orgId, actor, action: "boligmappa.continue", summary });
  return true;
}

async function runSyncJob(env: Env, job: Extract<BoligmappaJob, { kind: "sync" }>): Promise<void> {
  const wall = Date.now() + QUEUE_WALL_MS;
  let current = job;
  for (let round = 0; round < QUEUE_ROUNDS; round++) {
    if (current.steps >= MAX_CHAIN) return;
    if (round > 0 && Date.now() >= wall) {
      await enqueue(env, current);
      return;
    }
    const source = await sourceOf(env, current.orgId);
    if (!source || source.status === "ready") return;
    const step = await syncChunk(env, current.orgId, false);
    if (step.status === "ready" || (step.status === "error" && !step.waited)) return;
    const delay = step.waited ? (step.retryInMs ?? 0) : 0;
    current = { ...current, steps: current.steps + 1 };
    if (delay > 0 || Date.now() >= wall || round === QUEUE_ROUNDS - 1) {
      await enqueue(env, current, delay);
      return;
    }
  }
}

async function runImportJob(env: Env, job: Extract<BoligmappaJob, { kind: "import" }>, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
  const wall = Date.now() + QUEUE_WALL_MS;
  let current = job;
  for (let round = 0; round < QUEUE_ROUNDS; round++) {
    if (current.steps >= MAX_CHAIN) {
      console.warn("Stopper Boligmappa-import, for mange steg", current.orgId);
      return;
    }
    if (round > 0 && Date.now() >= wall) {
      await enqueue(env, current);
      return;
    }
    const source = await sourceOf(env, current.orgId);
    if (!source) return;
    if (source.status !== "ready") {
      const step = await syncChunk(env, current.orgId, false);
      if (step.status === "error" && !step.waited) return;
      const delay = step.waited ? (step.retryInMs ?? 0) : 0;
      current = { ...current, steps: current.steps + 1 };
      if (delay > 0 || Date.now() >= wall || round === QUEUE_ROUNDS - 1) {
        await enqueue(env, current, delay);
        return;
      }
      continue;
    }
    let bmns = current.bmns;
    if (bmns.length === 0) bmns = (await importableBmns(env, current.orgId)).picks;
    if (bmns.length === 0) {
      await enqueue(env, { kind: "drain", orgId: current.orgId, steps: 0 });
      return;
    }
    const res = await importSelection(env, current.orgId, current.actor, bmns, { waitUntil: (p) => ctx.waitUntil(p), deferProcessing: true });
    if (res.message) return;
    if (res.remainingDocuments > 0) {
      const delay = followDelay(res.importedDocuments, res.retryInMs, false);
      current = { ...current, bmns, steps: current.steps + 1 };
      if (delay > 0 || Date.now() >= wall || round === QUEUE_ROUNDS - 1) {
        await enqueue(env, current, delay);
        return;
      }
      continue;
    }
    // Alt som var listet er inne. Gå gjennom listene én gang til, i tilfelle en kort side skjulte resten.
    if (current.refresh) {
      await reopenDocumentLists(env, current.orgId);
      current = { ...current, bmns, refresh: false, steps: current.steps + 1 };
      if (Date.now() >= wall || round === QUEUE_ROUNDS - 1) {
        await enqueue(env, current);
        return;
      }
      continue;
    }
    await enqueue(env, { kind: "drain", orgId: current.orgId, steps: 0 });
    return;
  }
}

/** En bunke webhooks fra Boligmappa blir én jobb per organisasjon. */
const HOOK_DELAY_MS = 30_000;
/** hook_at eldre enn dette betyr at jobben aldri kom fram, og neste webhook legger en ny. */
const HOOK_LEASE_MS = 15 * 60_000;
const HOOK_ACTOR: BmActor = { type: "agent", id: "boligmappa", name: "Boligmappa" };

export interface HookDocument {
  orgNr: string;
  boligmappaNumber: string;
  documentUrl: string;
  fileName: string | null;
  pendingId: number | null;
}

export interface HookDelivery {
  orgId: string;
  status: "new" | "held" | "skipped" | "unknown";
}

/**
 * boligmappa-ms sender webhook-dokumenter hit med en gang de kommer. Organisasjoner med samme org.nr
 * får fila når bygget eller boenheten står i Boligmappa-lista deres.
 */
export async function receiveHookDocument(env: Env, doc: HookDocument): Promise<HookDelivery[]> {
  const orgNr = doc.orgNr.replace(/\D/g, "");
  const bmn = doc.boligmappaNumber.trim();
  if (!orgNr || !bmn) return [];
  const orgs = await all<{ id: string }>(
    env.DB,
    `SELECT o.id FROM orgs o JOIN bm_sources s ON s.org_id = o.id WHERE o.org_nr = ? AND o.suspended_at IS NULL`,
    orgNr,
  );
  const out: HookDelivery[] = [];
  for (const org of orgs) {
    const [building, unit] = await Promise.all([
      first<{ x: number }>(env.DB, `SELECT 1 AS x FROM bm_buildings WHERE org_id = ? AND bmn = ?`, org.id, bmn),
      first<{ x: number }>(env.DB, `SELECT 1 AS x FROM bm_units WHERE org_id = ? AND bmn = ?`, org.id, bmn),
    ]);
    // Et ukjent nummer ville stått som ventende for alltid. Fila kommer med lista når bygget dukker opp der.
    if (!building && !unit) {
      out.push({ orgId: org.id, status: "unknown" });
      continue;
    }
    const look = stashLookup(env, org.id, new Set(building ? [bmn] : []), new Set(unit ? [bmn] : []));
    const status = await stashWebhookDocument(env, org.id, { id: doc.pendingId, boligmappaNumber: bmn, documentUrl: doc.documentUrl, fileName: doc.fileName }, look);
    if (status === "new") await scheduleHookImport(env, org.id);
    out.push({ orgId: org.id, status });
  }
  return out;
}

async function scheduleHookImport(env: Env, orgId: string): Promise<void> {
  if (!env.BOLIGMAPPA_QUEUE) return;
  const t = now();
  const claimed = await env.DB.prepare(`UPDATE bm_sources SET hook_at = ? WHERE org_id = ? AND (hook_at IS NULL OR hook_at < ?)`)
    .bind(t, orgId, t - HOOK_LEASE_MS)
    .run();
  if (!claimed.meta.changes) return;
  if (!(await enqueue(env, { kind: "hook", orgId, steps: 0 }, HOOK_DELAY_MS))) {
    await env.DB.prepare(`UPDATE bm_sources SET hook_at = NULL WHERE org_id = ?`).bind(orgId).run();
  }
}

/** Bygg i porteføljen med ventende dokumenter. Bygg kunden ikke har tatt inn, blir stående. */
async function portfolioPicks(env: Env, orgId: string): Promise<string[]> {
  const owners = await all<{ owner_kind: string; owner_bmn: string }>(
    env.DB,
    `SELECT DISTINCT owner_kind, owner_bmn FROM bm_documents WHERE org_id = ? AND imported_document_id IS NULL AND error IS NULL LIMIT 500`,
    orgId,
  );
  if (owners.length === 0) return [];
  const [buildings, units, properties] = await Promise.all([
    all<{ bmn: string }>(env.DB, `SELECT boligmappa_number AS bmn FROM buildings WHERE org_id = ? AND boligmappa_number IS NOT NULL`, orgId),
    all<{ bmn: string; estate_key: string; parent: string | null }>(
      env.DB,
      `SELECT u.bmn, u.estate_key, (
         SELECT b.bmn FROM bm_buildings b WHERE b.org_id = u.org_id AND (b.bmn = u.building_bmn OR (u.building_number IS NOT NULL AND b.building_number = u.building_number)) LIMIT 1
       ) AS parent
       FROM bm_units u WHERE u.org_id = ? AND u.bmn IN (
         SELECT owner_bmn FROM bm_documents WHERE org_id = ? AND owner_kind = 'unit' AND imported_document_id IS NULL AND error IS NULL
       )`,
      orgId,
      orgId,
    ),
    all<{ key: string }>(env.DB, `SELECT boligmappa_key AS key FROM properties WHERE org_id = ? AND boligmappa_key IS NOT NULL`, orgId),
  ]);
  const placed = new Set(buildings.map((row) => row.bmn));
  const keys = new Set(properties.map((row) => row.key));
  const unitRows = new Map(units.map((row) => [row.bmn, row]));
  const picks = new Set<string>();
  for (const owner of owners) {
    if (owner.owner_kind === "building") {
      if (placed.has(owner.owner_bmn)) picks.add(owner.owner_bmn);
      continue;
    }
    const unit = unitRows.get(owner.owner_bmn);
    if (!unit) continue;
    if (unit.parent) {
      if (placed.has(unit.parent)) picks.add(unit.parent);
    } else if (keys.has(unit.estate_key)) {
      picks.add(`unit:${unit.bmn}`);
    }
  }
  return [...picks].slice(0, 200);
}

/** Laster ned webhook-dokumentene. Går den første hentingen eller en sjekk, tar den dem selv. */
async function runHookJob(env: Env, job: Extract<BoligmappaJob, { kind: "hook" }>, ctx: ExecutionContext): Promise<void> {
  await env.DB.prepare(`UPDATE bm_sources SET hook_at = NULL WHERE org_id = ?`).bind(job.orgId).run();
  const source = await transferSourceOf(env, job.orgId);
  if (!source || source.auto_import || source.status !== "ready") return;
  const picks = await portfolioPicks(env, job.orgId);
  if (picks.length === 0) return;
  await runImportJob(env, { kind: "import", orgId: job.orgId, actor: HOOK_ACTOR, bmns: picks, steps: job.steps, refresh: false }, ctx);
}

/** Køen tar én melding om gangen, så en levende kjede kan vente lenge på tur når mange organisasjoner hentes samtidig. */
const DRAIN_STALL_MS = 60 * 60 * 1000;

/**
 * En lesekjede stopper etter MAX_CHAIN filer, eller hvis en kø-melding går tapt. Da blir resten stående i «behandles».
 * Cron starter en ny kjede for organisasjoner der ingen fil er rørt på en stund.
 */
export async function resumeStalledDrains(env: Env): Promise<number> {
  if (!env.BOLIGMAPPA_QUEUE) return 0;
  const rows = await all<{ org_id: string }>(
    env.DB,
    `SELECT org_id FROM documents WHERE status = 'processing'
     GROUP BY org_id HAVING MAX(updated_at) < ? LIMIT 20`,
    now() - DRAIN_STALL_MS,
  );
  for (const row of rows) await enqueue(env, { kind: "drain", orgId: row.org_id, steps: 0 });
  return rows.length;
}

/**
 * Dokumenter som venter på abonnement, settes tilbake i kø så langt kvoten rekker.
 * updated_at settes så gammel at cron tar dem hvis kø-meldingen går tapt.
 */
export async function releaseHeldDocuments(env: Env, orgId: string): Promise<number> {
  const left = await freeDocumentsLeft(env, orgId);
  if (left <= 0) return 0;
  const res = await env.DB.prepare(
    `UPDATE documents SET status = 'processing', held_at = NULL, updated_at = ?
     WHERE id IN (SELECT id FROM documents WHERE org_id = ? AND held_at IS NOT NULL AND status = 'stored' ORDER BY created_at LIMIT ?)`,
  )
    .bind(now() - DRAIN_STALL_MS - 1, orgId, Number.isFinite(left) ? left : -1)
    .run();
  const released = res.meta.changes ?? 0;
  if (released > 0) await enqueue(env, { kind: "drain", orgId, steps: 0 });
  return released;
}

/** Cron: organisasjoner som har fått abonnement (Stripe, avtale eller plattformadmin), får resten lest */
export async function releasePaidHolds(env: Env): Promise<number> {
  const rows = await all<{ org_id: string }>(
    env.DB,
    `SELECT DISTINCT d.org_id FROM documents d JOIN orgs o ON o.id = d.org_id
     WHERE d.held_at IS NOT NULL AND d.status = 'stored' AND o.billing_status IN ${PAID_STATUSES_SQL} LIMIT 10`,
  );
  let released = 0;
  for (const row of rows) released += await releaseHeldDocuments(env, row.org_id);
  return released;
}

async function runDrainJob(env: Env, job: Extract<BoligmappaJob, { kind: "drain" }>): Promise<void> {
  if (job.steps >= MAX_CHAIN) return;
  const wall = Date.now() + QUEUE_WALL_MS;
  let done = 0;
  // Flere filer i samme kjøring, men ikke en som nettopp ble åpnet. Den leses av forespørselen.
  while (job.steps + done < MAX_CHAIN && Date.now() < wall) {
    const row = await first<{ id: string }>(
      env.DB,
      `SELECT id FROM documents
       WHERE org_id = ? AND status = 'processing' AND updated_at < ?
       ORDER BY created_at LIMIT 1`,
      job.orgId,
      now() - EXTRACT_CLAIM_MS,
    );
    if (!row) break;
    if (!(await claimDocumentExtract(env, job.orgId, row.id))) continue;
    await processDocument(env, row.id);
    done += 1;
  }
  const pending = await first<{ id: string }>(
    env.DB,
    `SELECT id FROM documents WHERE org_id = ? AND status = 'processing' LIMIT 1`,
    job.orgId,
  );
  if (!pending) return;
  await enqueue(env, { ...job, steps: job.steps + done }, done === 0 ? 15_000 : 0);
}

function isActor(actor: BmActor | undefined): actor is BmActor {
  return Boolean(actor && (actor.type === "user" || actor.type === "agent") && typeof actor.id === "string" && typeof actor.name === "string");
}

function asJob(value: unknown): BoligmappaJob | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { kind?: string; orgId?: string; steps?: number; actor?: BmActor; bmns?: unknown; refresh?: boolean; chain?: unknown };
  if (typeof row.orgId !== "string" || typeof row.steps !== "number") return null;
  if (row.kind === "sync" || row.kind === "drain" || row.kind === "hook") return { kind: row.kind, orgId: row.orgId, steps: row.steps };
  if (row.kind === "transfer" && isActor(row.actor)) {
    return {
      kind: "transfer",
      orgId: row.orgId,
      steps: row.steps,
      actor: { type: row.actor.type, id: row.actor.id, name: row.actor.name },
      refresh: row.refresh !== false,
      chain: typeof row.chain === "string" ? row.chain : undefined,
    };
  }
  if (row.kind === "watch" && isActor(row.actor)) {
    return { kind: "watch", orgId: row.orgId, steps: row.steps, actor: { type: row.actor.type, id: row.actor.id, name: row.actor.name }, refresh: row.refresh === true };
  }
  if (
    row.kind === "import" &&
    isActor(row.actor) &&
    Array.isArray(row.bmns)
  ) {
    return {
      kind: "import",
      orgId: row.orgId,
      steps: row.steps,
      actor: { type: row.actor.type, id: row.actor.id, name: row.actor.name },
      bmns: row.bmns.map(String).slice(0, 200),
      refresh: row.refresh === true,
    };
  }
  return null;
}

export async function handleBoligmappaQueue(batch: MessageBatch, env: Env, ctx: ExecutionContext): Promise<void> {
  for (const msg of batch.messages) {
    const job = asJob(msg.body);
    if (!job || (job.kind !== "drain" && !boligmappaConfigured(env))) {
      msg.ack();
      continue;
    }
    try {
      if (job.kind === "sync") await runSyncJob(env, job);
      else if (job.kind === "import") await runImportJob(env, job, ctx);
      else if (job.kind === "drain") await runDrainJob(env, job);
      else if (job.kind === "watch") await runWatchJob(env, job, ctx);
      else if (job.kind === "hook") await runHookJob(env, job, ctx);
      else await runTransferJob(env, job, ctx);
      msg.ack();
    } catch (err) {
      console.error("Boligmappa-kø feilet", job.orgId, err);
      if (err instanceof ApiError && err.status < 500) msg.ack();
      else msg.retry();
    }
  }
}
