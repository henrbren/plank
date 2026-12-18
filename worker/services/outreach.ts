import type { Env, SessionUser } from "../env";
import { brandById, brandOrigin } from "../lib/brand";
import { msBase } from "../lib/boligmappaMs";
import { all, first } from "../lib/db";
import { emailConfigured, emailLayout, sendEmail, sendEmailBatch, type SendEmailInput } from "../lib/email";
import { badRequest, notFound } from "../lib/http";
import { fetchRetry } from "../lib/retry";
import { escapeHtml, newId, now, randomToken, sha256 } from "../lib/util";
import type {
  OutreachAudience,
  OutreachAudiencePreview,
  OutreachCampaign,
  OutreachCampaignDetail,
  OutreachCampaignInput,
  OutreachExcludedOrg,
  OutreachFunnel,
  OutreachLead,
  OutreachOverview,
  OutreachRecipient,
  OutreachStage,
  OutreachSuppression,
  OutreachVariant,
  OutreachVariantStats,
} from "../../shared/types";
import { mergeOutreach, type OutreachMergeData } from "../../shared/outreach";
import { lockLaftCustomers, unlockLaftCustomer } from "./laftCustomers";
import { adminLog } from "./admin";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Samme organisasjon får ikke ny første-e-post fra en annen kampanje før det har gått så lenge */
const COOLDOWN_DAYS = 30;
/** Én batch hos Resend */
const PER_TICK = 100;
/** Tak for alle kampanjer samlet per døgn. De første dagene trappes det opp fra 100, så domenet bygger tillit. */
const GLOBAL_MAX = 500;
const RAMP_START = 100;
const RAMP_STEP = 100;
const MAX_ATTEMPTS = 3;
/** Organisasjonsformer som aldri får e-post: personer, og enheter som er borte eller avvikles */
const SKIP_FORMS = ["ENK", "SLETTET", "AVVIKLES", "UKJENT"];
const BOT_UA = /bot|crawl|spider|preview|scan|safelinks|proofpoint|mimecast|barracuda|symantec|trendmicro|fortinet|sophos|forcepoint|python|curl|wget|headless|go-http|okhttp|java\//i;

// ─── Leads fra boligmappa-ms ─────────────────────────────────────────────────

interface MsLead {
  orgNr: string;
  name: string | null;
  segment: string | null;
  campaignLevel: string | null;
  excludeReason: string | null;
  priority: number | null;
  highVolume: boolean;
  crmStatus: string | null;
  documents: number;
  buildings: number;
  firstSeen: string | null;
  lastSeen: string | null;
  registered: boolean;
  suppliers: string[];
  contacts: { email: string; name: string | null; source: string }[];
}

interface MsEmail {
  id: number;
  orgNr: string | null;
  email: string;
  subject: string | null;
  sentAt: string;
  openedAt: string | null;
  clickedAt: string | null;
}

async function msPost<T>(env: Env, path: string, body: unknown): Promise<T> {
  if (!env.BOLIGMAPPA_MS_KEY) throw badRequest("BOLIGMAPPA_MS_KEY er ikke satt, så leadsene kan ikke hentes");
  const res = await fetchRetry(
    `${msBase(env)}${path}`,
    { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.BOLIGMAPPA_MS_KEY}` }, body: JSON.stringify(body) },
    { label: "boligmappa-ms", timeoutMs: 25_000, budgetMs: 40_000, tries: 2 },
  );
  if (!res.ok) throw new Error(`boligmappa-ms svarte ${res.status} på ${path}`);
  return (await res.json()) as T;
}

const ms = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

function chunks<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

const cleanEmail = (raw: unknown) => {
  const email = String(raw ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) ? email : null;
};

/** Henter inntil `pages` sider à 1000 leads. Kall igjen med `next` til den er null. */
export async function syncLeads(env: Env, after: string | null, pages = 3): Promise<{ synced: number; next: string | null }> {
  let cursor = after ?? "";
  let synced = 0;
  const t = now();
  for (let p = 0; p < pages; p++) {
    const page = await msPost<{ leads: MsLead[]; next: string | null }>(env, "/plank/leads", { after: cursor, limit: 1000 });
    const leads = page.leads ?? [];
    for (const part of chunks(leads, 250)) {
      const rows = part.map((l) => ({
        o: l.orgNr,
        n: l.name,
        s: l.segment,
        cl: l.campaignLevel,
        x: l.excludeReason,
        p: l.priority,
        hv: l.highVolume ? 1 : 0,
        cs: l.crmStatus,
        d: l.documents | 0,
        b: l.buildings | 0,
        sp: JSON.stringify((l.suppliers ?? []).slice(0, 3)),
        fs: ms(l.firstSeen),
        ls: ms(l.lastSeen),
        r: l.registered ? 1 : 0,
      }));
      const contacts = part.flatMap((l) =>
        (l.contacts ?? []).map((c) => ({ o: l.orgNr, e: cleanEmail(c.email), n: c.name, s: c.source === "CRM" ? "CRM" : "Commercial" })).filter((c) => c.e),
      );
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO outreach_leads (org_nr, name, segment, campaign_level, exclude_reason, priority, high_volume, crm_status, documents, buildings, suppliers, first_seen, last_seen, registered, synced_at)
           SELECT json_extract(j.value, '$.o'), json_extract(j.value, '$.n'), json_extract(j.value, '$.s'), json_extract(j.value, '$.cl'), json_extract(j.value, '$.x'),
                  json_extract(j.value, '$.p'), json_extract(j.value, '$.hv'), json_extract(j.value, '$.cs'), json_extract(j.value, '$.d'), json_extract(j.value, '$.b'),
                  json_extract(j.value, '$.sp'), json_extract(j.value, '$.fs'), json_extract(j.value, '$.ls'), json_extract(j.value, '$.r'), ?2
           FROM json_each(?1) j WHERE true
           ON CONFLICT (org_nr) DO UPDATE SET
             name = COALESCE(excluded.name, outreach_leads.name), segment = excluded.segment, campaign_level = excluded.campaign_level,
             exclude_reason = excluded.exclude_reason, priority = excluded.priority, high_volume = excluded.high_volume, crm_status = excluded.crm_status,
             documents = excluded.documents, buildings = excluded.buildings, suppliers = excluded.suppliers, first_seen = excluded.first_seen,
             last_seen = excluded.last_seen, registered = excluded.registered, synced_at = excluded.synced_at`,
        ).bind(JSON.stringify(rows), t),
        env.DB.prepare(
          `INSERT OR IGNORE INTO outreach_contacts (org_nr, email, name, source, created_at)
           SELECT json_extract(j.value, '$.o'), json_extract(j.value, '$.e'), json_extract(j.value, '$.n'), json_extract(j.value, '$.s'), ?2 FROM json_each(?1) j`,
        ).bind(JSON.stringify(contacts), t),
      ]);
    }
    synced += leads.length;
    if (!page.next) return { synced, next: null };
    cursor = page.next;
  }
  return { synced, next: cursor };
}

/** E-posthistorikken fra boligmappa-ms. Liten, så alt hentes på én gang. */
export async function syncHistory(env: Env): Promise<number> {
  let after = "0";
  let total = 0;
  for (let i = 0; i < 20; i++) {
    const page = await msPost<{ emails: MsEmail[]; next: string | null }>(env, "/plank/email-history", { after, limit: 1000 });
    const rows = (page.emails ?? [])
      .map((e) => ({ id: `ms:${e.id}`, o: e.orgNr, e: cleanEmail(e.email), s: e.subject, t: ms(e.sentAt), op: ms(e.openedAt), cl: ms(e.clickedAt) }))
      .filter((r) => r.e && r.t);
    for (const part of chunks(rows, 250)) {
      await env.DB.prepare(
        `INSERT OR REPLACE INTO outreach_history (id, org_nr, email, subject, sent_at, opened_at, clicked_at)
         SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.o'), json_extract(j.value, '$.e'), json_extract(j.value, '$.s'),
                json_extract(j.value, '$.t'), json_extract(j.value, '$.op'), json_extract(j.value, '$.cl')
         FROM json_each(?1) j`,
      )
        .bind(JSON.stringify(part))
        .run();
    }
    total += rows.length;
    if (!page.next) break;
    after = page.next;
  }
  return total;
}

interface BrregEntity {
  organisasjonsnummer: string;
  navn?: string;
  organisasjonsform?: { kode?: string };
  epostadresse?: string;
  konkurs?: boolean;
  underAvvikling?: boolean;
  underTvangsavviklingEllerTvangsopplosning?: boolean;
}

/**
 * Slår opp leads i Enhetsregisteret, 100 om gangen: organisasjonsform (ENK hoppes over), om enheten avvikles,
 * og e-postadressen virksomheten selv har registrert. De med dokumenter og uten e-post tas først.
 */
export async function enrichFromBrreg(env: Env, limit = 500): Promise<{ checked: number; found: number; left: number }> {
  const rows = await all<{ org_nr: string }>(
    env.DB,
    `SELECT org_nr FROM outreach_leads WHERE brreg_checked_at IS NULL
     ORDER BY EXISTS (SELECT 1 FROM outreach_contacts c WHERE c.org_nr = outreach_leads.org_nr) DESC, documents DESC LIMIT ?`,
    limit,
  );
  let found = 0;
  const t = now();
  for (const part of chunks(rows, 100)) {
    const nrs = part.map((r) => r.org_nr).filter((n) => /^\d{9}$/.test(n));
    let entities: BrregEntity[] = [];
    if (nrs.length) {
      const res = await fetchRetry(
        `https://data.brreg.no/enhetsregisteret/api/enheter?size=100&organisasjonsnummer=${nrs.join(",")}`,
        { headers: { Accept: "application/json" } },
        { label: "Brønnøysundregistrene", timeoutMs: 15_000, budgetMs: 25_000, tries: 2 },
      );
      if (!res.ok) throw new Error(`Brønnøysundregistrene svarte ${res.status}`);
      entities = ((await res.json()) as { _embedded?: { enheter?: BrregEntity[] } })._embedded?.enheter ?? [];
    }
    const byNr = new Map(entities.map((e) => [e.organisasjonsnummer, e]));
    const updates = part.map((r) => {
      const e = byNr.get(r.org_nr);
      const form = !e ? "UKJENT" : e.konkurs || e.underAvvikling || e.underTvangsavviklingEllerTvangsopplosning ? "AVVIKLES" : (e.organisasjonsform?.kode ?? "UKJENT");
      return { o: r.org_nr, f: form, n: e?.navn ?? null, e: e ? cleanEmail(e.epostadresse) : null };
    });
    found += updates.filter((u) => u.e).length;
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE outreach_leads SET org_form = json_extract(j.value, '$.f'), name = COALESCE(name, json_extract(j.value, '$.n')), brreg_checked_at = ?2
         FROM json_each(?1) j WHERE outreach_leads.org_nr = json_extract(j.value, '$.o')`,
      ).bind(JSON.stringify(updates), t),
      env.DB.prepare(
        `INSERT OR IGNORE INTO outreach_contacts (org_nr, email, name, source, created_at)
         SELECT json_extract(j.value, '$.o'), json_extract(j.value, '$.e'), NULL, 'Brønnøysund', ?2 FROM json_each(?1) j WHERE json_extract(j.value, '$.e') IS NOT NULL`,
      ).bind(JSON.stringify(updates), t),
    ]);
  }
  const left = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM outreach_leads WHERE brreg_checked_at IS NULL`);
  return { checked: rows.length, found, left: left?.n ?? 0 };
}

// ─── Hvem kampanjen går til ──────────────────────────────────────────────────

/**
 * Én adresse per organisasjon (CRM foran Commercial foran Brønnøysund). Hopper over kunder, registrerte i Næringsmappa,
 * personer (ENK), enheter som avvikles, sperrede adresser og domener, og organisasjoner boligmappa-ms selv har utelatt.
 */
function audienceCte(a: OutreachAudience): { sql: string; params: unknown[] } {
  return {
    sql: `cand AS (
      SELECT l.org_nr, l.name AS org_name, l.segment, l.documents, l.buildings, l.suppliers, l.priority,
             c.email, c.name AS contact, c.source,
             ROW_NUMBER() OVER (PARTITION BY l.org_nr ORDER BY CASE c.source WHEN 'CRM' THEN 0 WHEN 'Commercial' THEN 1 ELSE 2 END, c.email) AS rn
      FROM outreach_leads l JOIN outreach_contacts c ON c.org_nr = l.org_nr
      WHERE l.registered = 0 AND l.exclude_reason IS NULL
        AND l.brreg_checked_at IS NOT NULL AND l.org_form NOT IN (SELECT value FROM json_each(?1))
        AND l.documents >= ?2
        AND (json_array_length(?3) = 0 OR l.segment IN (SELECT value FROM json_each(?3)))
        AND (json_array_length(?4) = 0 OR c.source IN (SELECT value FROM json_each(?4)))
        AND (?5 = 0 OR (l.suppliers IS NOT NULL AND l.suppliers != '[]'))
        AND (?6 = 0 OR (SELECT COUNT(DISTINCT c2.org_nr) FROM outreach_contacts c2 WHERE c2.email = c.email) = 1)
        AND NOT EXISTS (SELECT 1 FROM orgs o WHERE o.org_nr = l.org_nr)
        AND NOT EXISTS (SELECT 1 FROM outreach_excluded_orgs x WHERE x.org_nr = l.org_nr)
        AND NOT EXISTS (SELECT 1 FROM outreach_suppressions s WHERE s.email = c.email OR s.email = '@' || substr(c.email, instr(c.email, '@') + 1))
        AND NOT EXISTS (SELECT 1 FROM outreach_messages m WHERE m.org_nr = l.org_nr AND m.status = 'sent' AND m.sent_at > ?7)
        AND NOT EXISTS (SELECT 1 FROM outreach_history h WHERE h.org_nr = l.org_nr AND h.sent_at > ?7)
        AND NOT EXISTS (SELECT 1 FROM outreach_recipients r WHERE r.org_nr = l.org_nr AND r.status IN ('queued', 'waiting', 'sending'))
    ),
    picked AS (SELECT * FROM cand WHERE rn = 1)`,
    params: [
      JSON.stringify(SKIP_FORMS),
      Math.max(0, a.minDocuments | 0),
      JSON.stringify(a.segments ?? []),
      JSON.stringify(a.sources ?? []),
      a.onlyWithSuppliers ? 1 : 0,
      a.skipShared ? 1 : 0,
      now() - COOLDOWN_DAYS * DAY,
    ],
  };
}

const parseList = (raw: string | null): string[] => {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

export async function previewAudience(env: Env, a: OutreachAudience, max: number | null): Promise<OutreachAudiencePreview> {
  const { sql, params } = audienceCte(a);
  const [count, segments, sample, skipped] = await Promise.all([
    first<{ n: number }>(env.DB, `WITH ${sql} SELECT COUNT(*) AS n FROM picked`, ...params),
    all<{ segment: string | null; count: number }>(env.DB, `WITH ${sql} SELECT segment, COUNT(*) AS count FROM picked GROUP BY segment ORDER BY count DESC`, ...params),
    all<{ org_nr: string; org_name: string | null; email: string; contact: string | null; source: string; documents: number; buildings: number; suppliers: string | null }>(
      env.DB,
      `WITH ${sql} SELECT org_nr, org_name, email, contact, source, documents, buildings, suppliers FROM picked ORDER BY documents DESC LIMIT 8`,
      ...params,
    ),
    first<{ customers: number; suppressed: number; shared: number; persons: number; unchecked: number; recent: number; other: number }>(
      env.DB,
      `SELECT
         SUM(EXISTS (SELECT 1 FROM orgs o WHERE o.org_nr = l.org_nr) OR l.registered = 1 OR EXISTS (SELECT 1 FROM outreach_excluded_orgs x WHERE x.org_nr = l.org_nr)) AS customers,
         SUM(EXISTS (SELECT 1 FROM outreach_contacts c JOIN outreach_suppressions s ON s.email = c.email OR s.email = '@' || substr(c.email, instr(c.email, '@') + 1) WHERE c.org_nr = l.org_nr)) AS suppressed,
         SUM(EXISTS (SELECT 1 FROM outreach_contacts c WHERE c.org_nr = l.org_nr AND (SELECT COUNT(DISTINCT c2.org_nr) FROM outreach_contacts c2 WHERE c2.email = c.email) > 1)) AS shared,
         SUM(l.org_form = 'ENK') AS persons,
         SUM(l.brreg_checked_at IS NULL) AS unchecked,
         SUM(EXISTS (SELECT 1 FROM outreach_messages m WHERE m.org_nr = l.org_nr AND m.status = 'sent' AND m.sent_at > ?1)
             OR EXISTS (SELECT 1 FROM outreach_history h WHERE h.org_nr = l.org_nr AND h.sent_at > ?1)) AS recent,
         SUM(EXISTS (SELECT 1 FROM outreach_recipients r WHERE r.org_nr = l.org_nr AND r.status IN ('queued', 'waiting', 'sending'))) AS other
       FROM outreach_leads l WHERE EXISTS (SELECT 1 FROM outreach_contacts c WHERE c.org_nr = l.org_nr)`,
      now() - COOLDOWN_DAYS * DAY,
    ),
  ]);
  const n = count?.n ?? 0;
  return {
    count: max ? Math.min(n, max) : n,
    segments: segments.map((s) => ({ segment: s.segment ?? "Uten segment", count: s.count })),
    sample: sample.map((s) => ({
      org_nr: s.org_nr,
      name: s.org_name,
      email: s.email,
      contact: s.contact,
      source: s.source,
      documents: s.documents,
      buildings: s.buildings,
      suppliers: parseList(s.suppliers),
    })),
    skipped: {
      customers: skipped?.customers ?? 0,
      suppressed: skipped?.suppressed ?? 0,
      shared: a.skipShared ? (skipped?.shared ?? 0) : 0,
      persons: skipped?.persons ?? 0,
      unchecked: skipped?.unchecked ?? 0,
      recent: skipped?.recent ?? 0,
      other: skipped?.other ?? 0,
    },
  };
}

// ─── Kampanjer ───────────────────────────────────────────────────────────────

type CampaignRow = {
  id: string;
  name: string;
  status: OutreachCampaign["status"];
  brand: string;
  from_name: string;
  from_email: string;
  reply_to: string | null;
  sender_info: string;
  audience: string;
  max_recipients: number | null;
  test_share: number;
  decide_after_hours: number;
  metric: "click" | "open";
  daily_cap: number;
  weekdays_only: number;
  winner: string | null;
  decided_at: number | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
};

const DEFAULT_AUDIENCE: OutreachAudience = { segments: [], minDocuments: 1, sources: [], skipShared: true, onlyWithSuppliers: false };

function parseAudience(raw: string): OutreachAudience {
  try {
    return { ...DEFAULT_AUDIENCE, ...(JSON.parse(raw) as Partial<OutreachAudience>) };
  } catch {
    return DEFAULT_AUDIENCE;
  }
}

async function campaignRow(env: Env, id: string): Promise<CampaignRow> {
  const row = await first<CampaignRow>(env.DB, `SELECT * FROM outreach_campaigns WHERE id = ?`, id);
  if (!row) throw notFound("Kampanjen");
  return row;
}

async function variantsOf(env: Env, id: string): Promise<OutreachVariant[]> {
  return all<OutreachVariant>(env.DB, `SELECT step, label, delay_days, subject, body, cta FROM outreach_variants WHERE campaign_id = ? ORDER BY step, label`, id);
}

function validate(input: OutreachCampaignInput) {
  const first = input.variants.filter((v) => v.step === 0);
  if (!first.length) throw badRequest("Kampanjen trenger minst én variant av første e-post");
  if (first.length > 3) throw badRequest("Maks tre varianter i testen");
  for (const v of input.variants) {
    if (!v.subject.trim() || !v.body.trim() || !v.cta.trim()) throw badRequest(`Variant ${v.label}${v.step ? ` i oppfølging ${v.step}` : ""} mangler emne, tekst eller knapp`);
    if (v.step > 0 && v.delay_days < 2) throw badRequest("Oppfølginger må komme minst to dager etter forrige e-post");
  }
  const steps = [...new Set(input.variants.map((v) => v.step))].sort();
  if (steps.some((s, i) => s !== i)) throw badRequest("Oppfølgingene må komme i rekkefølge");
  if (!input.sender_info.trim()) throw badRequest("Skriv hvem som sender e-posten. Det skal stå i bunnteksten.");
}

export async function saveCampaign(env: Env, user: SessionUser, input: OutreachCampaignInput, id?: string): Promise<string> {
  validate(input);
  const t = now();
  if (id) {
    const row = await campaignRow(env, id);
    if (row.status !== "draft") throw badRequest("Bare utkast kan endres. Sett tempo og hverdager med egne knapper.");
  }
  const cid = id ?? newId("ocp");
  const fields = [
    input.name.trim() || "Ny kampanje",
    input.brand,
    input.from_name.trim(),
    input.from_email.trim().toLowerCase(),
    input.reply_to?.trim() || null,
    input.sender_info.trim(),
    JSON.stringify(input.audience),
    input.max_recipients || null,
    input.test_share,
    input.decide_after_hours,
    input.metric,
    input.daily_cap,
    input.weekdays_only ? 1 : 0,
  ];
  await env.DB.batch([
    id
      ? env.DB.prepare(
          `UPDATE outreach_campaigns SET name = ?, brand = ?, from_name = ?, from_email = ?, reply_to = ?, sender_info = ?, audience = ?, max_recipients = ?,
             test_share = ?, decide_after_hours = ?, metric = ?, daily_cap = ?, weekdays_only = ?, updated_at = ? WHERE id = ?`,
        ).bind(...fields, t, cid)
      : env.DB.prepare(
          `INSERT INTO outreach_campaigns (name, brand, from_name, from_email, reply_to, sender_info, audience, max_recipients, test_share, decide_after_hours, metric,
             daily_cap, weekdays_only, id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(...fields, cid, user.id, t, t),
    env.DB.prepare(`DELETE FROM outreach_variants WHERE campaign_id = ?`).bind(cid),
    env.DB.prepare(
      `INSERT INTO outreach_variants (campaign_id, step, label, delay_days, subject, body, cta)
       SELECT ?1, json_extract(j.value, '$.step'), json_extract(j.value, '$.label'), json_extract(j.value, '$.delay_days'),
              json_extract(j.value, '$.subject'), json_extract(j.value, '$.body'), json_extract(j.value, '$.cta') FROM json_each(?2) j`,
    ).bind(
      cid,
      JSON.stringify(
        input.variants.map((v) => ({ step: v.step, label: v.step ? "A" : v.label, delay_days: v.step ? v.delay_days : 0, subject: v.subject.trim(), body: v.body.trim(), cta: v.cta.trim() })),
      ),
    ),
  ]);
  if (!id) await adminLog(env, user, { action: "outreach.created", summary: `Laget kampanjen «${input.name.trim()}»`, targetType: "campaign", targetId: cid });
  return cid;
}

export async function setPace(env: Env, user: SessionUser, id: string, pace: { daily_cap: number; weekdays_only: boolean }) {
  const row = await campaignRow(env, id);
  await env.DB.prepare(`UPDATE outreach_campaigns SET daily_cap = ?, weekdays_only = ?, updated_at = ? WHERE id = ?`)
    .bind(pace.daily_cap, pace.weekdays_only ? 1 : 0, now(), id)
    .run();
  await adminLog(env, user, { action: "outreach.paced", summary: `«${row.name}»: ${pace.daily_cap} per døgn${pace.weekdays_only ? ", hverdager 8–16" : ""}`, targetType: "campaign", targetId: id });
}

export async function deleteCampaign(env: Env, user: SessionUser, id: string) {
  const row = await campaignRow(env, id);
  const sent = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM outreach_messages WHERE campaign_id = ?`, id);
  if (sent?.n) throw badRequest("Kampanjen har sendt e-post og må ligge igjen for historikken. Stopp den i stedet.");
  await env.DB.prepare(`DELETE FROM outreach_campaigns WHERE id = ?`).bind(id).run();
  await adminLog(env, user, { action: "outreach.deleted", summary: `Slettet kampanjen «${row.name}»`, targetType: "campaign", targetId: id });
}

export async function copyCampaign(env: Env, user: SessionUser, id: string): Promise<string> {
  const row = await campaignRow(env, id);
  return saveCampaign(env, user, { ...toInput(row, await variantsOf(env, id)), name: `${row.name} (kopi)` });
}

function toInput(row: CampaignRow, variants: OutreachVariant[]): OutreachCampaignInput {
  return {
    name: row.name,
    brand: row.brand,
    from_name: row.from_name,
    from_email: row.from_email,
    reply_to: row.reply_to,
    sender_info: row.sender_info,
    audience: parseAudience(row.audience),
    max_recipients: row.max_recipients,
    test_share: row.test_share,
    decide_after_hours: row.decide_after_hours,
    metric: row.metric,
    daily_cap: row.daily_cap,
    weekdays_only: row.weekdays_only === 1,
    variants,
  };
}

/** Velger mottakerne, deler ut testvariantene og setter i gang */
export async function startCampaign(env: Env, user: SessionUser, id: string): Promise<{ recipients: number; test: number }> {
  if (!emailConfigured(env)) throw badRequest("E-post er ikke satt opp (RESEND_API_KEY mangler)");
  const row = await campaignRow(env, id);
  if (row.status !== "draft") throw badRequest("Kampanjen er allerede startet");
  const variants = await variantsOf(env, id);
  validate(toInput(row, variants));
  const labels = variants.filter((v) => v.step === 0).map((v) => v.label);
  const { sql, params } = audienceCte(parseAudience(row.audience));
  const count = (await first<{ n: number }>(env.DB, `WITH ${sql} SELECT COUNT(*) AS n FROM picked`, ...params))?.n ?? 0;
  const total = row.max_recipients ? Math.min(count, row.max_recipients) : count;
  if (!total) throw badRequest("Ingen mottakere passer utvalget");
  const ab = labels.length > 1;
  const testCount = ab ? Math.min(total, Math.max(labels.length * 10, Math.round((total * row.test_share) / 100))) : total;
  const t = now();
  const n = params.length;
  await env.DB.batch([
    env.DB.prepare(
      `WITH ${sql},
       limited AS (SELECT * FROM picked ORDER BY priority DESC, documents DESC LIMIT ?${n + 1}),
       ordered AS (SELECT *, ROW_NUMBER() OVER (ORDER BY random()) AS r FROM limited)
       INSERT INTO outreach_recipients (id, campaign_id, org_nr, email, name, test, variant, status, next_at, created_at)
       SELECT 'orc_' || lower(hex(randomblob(10))), ?${n + 2}, org_nr, email, contact,
              CASE WHEN ?${n + 5} = 1 AND r <= ?${n + 3} THEN 1 ELSE 0 END,
              CASE WHEN r <= ?${n + 3} THEN json_extract(?${n + 4}, '$[' || (r % json_array_length(?${n + 4})) || ']') END,
              CASE WHEN r <= ?${n + 3} THEN 'queued' ELSE 'waiting' END,
              ?${n + 6}, ?${n + 6}
       FROM ordered`,
    ).bind(...params, total, id, testCount, JSON.stringify(labels), ab ? 1 : 0, t),
    env.DB.prepare(`UPDATE outreach_campaigns SET status = 'running', started_at = ?, winner = ?, decided_at = ?, updated_at = ? WHERE id = ?`).bind(
      t,
      ab ? null : labels[0],
      ab ? null : t,
      t,
      id,
    ),
  ]);
  await adminLog(env, user, {
    action: "outreach.started",
    summary: `Startet «${row.name}» til ${total} mottakere${ab ? ` (${testCount} i testen)` : ""}`,
    targetType: "campaign",
    targetId: id,
  });
  return { recipients: total, test: ab ? testCount : 0 };
}

export async function setCampaignStatus(env: Env, user: SessionUser, id: string, action: "pause" | "resume" | "stop") {
  const row = await campaignRow(env, id);
  const t = now();
  if (action === "pause") {
    if (row.status !== "running") throw badRequest("Kampanjen går ikke");
    await env.DB.prepare(`UPDATE outreach_campaigns SET status = 'paused', updated_at = ? WHERE id = ?`).bind(t, id).run();
  } else if (action === "resume") {
    if (row.status !== "paused") throw badRequest("Kampanjen er ikke satt på pause");
    await env.DB.prepare(`UPDATE outreach_campaigns SET status = 'running', updated_at = ? WHERE id = ?`).bind(t, id).run();
  } else {
    if (row.status === "draft" || row.status === "done") throw badRequest("Kampanjen går ikke");
    await env.DB.batch([
      env.DB.prepare(`UPDATE outreach_campaigns SET status = 'done', finished_at = ?, updated_at = ? WHERE id = ?`).bind(t, t, id),
      env.DB.prepare(`UPDATE outreach_recipients SET status = 'stopped', stop_reason = 'Kampanjen ble stoppet' WHERE campaign_id = ? AND status IN ('queued', 'waiting')`).bind(id),
    ]);
  }
  const verb = action === "pause" ? "Satte «%» på pause" : action === "resume" ? "Startet «%» igjen" : "Stoppet «%»";
  await adminLog(env, user, { action: `outreach.${action}`, summary: verb.replace("%", row.name), targetType: "campaign", targetId: id });
}

export async function chooseWinner(env: Env, user: SessionUser | null, id: string, label: string) {
  const row = await campaignRow(env, id);
  const variant = await first(env.DB, `SELECT 1 FROM outreach_variants WHERE campaign_id = ? AND step = 0 AND label = ?`, id, label);
  if (!variant) throw notFound("Varianten");
  if (row.winner) throw badRequest(`Variant ${row.winner} er allerede valgt`);
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE outreach_campaigns SET winner = ?, decided_at = ?, updated_at = ? WHERE id = ?`).bind(label, t, t, id),
    env.DB.prepare(`UPDATE outreach_recipients SET variant = ?, status = 'queued', next_at = ? WHERE campaign_id = ? AND status = 'waiting'`).bind(label, t, id),
  ]);
  if (user) await adminLog(env, user, { action: "outreach.winner", summary: `Valgte variant ${label} i «${row.name}»`, targetType: "campaign", targetId: id });
}

// ─── Sending ─────────────────────────────────────────────────────────────────

type MergeData = OutreachMergeData;
const merge = mergeOutreach;

function render(
  c: Pick<CampaignRow, "brand" | "sender_info">,
  v: OutreachVariant,
  d: MergeData,
  links: { cta: string; unsubscribe: string; pixel: string | null },
): { subject: string; html: string; text: string } {
  const brand = brandById(c.brand);
  const subject = merge(v.subject, d);
  const paragraphs = merge(v.body, d)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const why = `Du får denne e-posten fordi ${d.name?.trim() || "virksomheten"} har dokumenter som venter i ${brand.name}.`;
  const footer = `${escapeHtml(c.sender_info)}. ${escapeHtml(why)} <a href="${escapeHtml(links.unsubscribe)}" style="color:#7a7368">Meld deg av</a>.`;
  const pixel = links.pixel ? `<img src="${escapeHtml(links.pixel)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : "";
  return {
    subject,
    html: emailLayout({
      brand: brand.name,
      mark: brand.accent,
      title: subject,
      bodyHtml: paragraphs.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("") + pixel,
      cta: { label: merge(v.cta, d), url: links.cta },
      footer,
    }),
    text: [paragraphs.join("\n\n"), "", `${merge(v.cta, d)}: ${links.cta}`, "", `${c.sender_info}. ${why}`, `Meld deg av: ${links.unsubscribe}`].join("\n"),
  };
}

function osloClock(t: number): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date(t));
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 12);
  return { weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd), hour };
}

const inSendWindow = (t: number) => {
  const { weekday, hour } = osloClock(t);
  return weekday >= 1 && weekday <= 5 && hour >= 8 && hour < 16;
};

export async function dailyLimit(env: Env, t = now()): Promise<number> {
  const firstSend = await first<{ t: number | null }>(env.DB, `SELECT MIN(sent_at) AS t FROM outreach_messages WHERE status = 'sent'`);
  if (!firstSend?.t) return RAMP_START;
  const days = Math.floor((t - firstSend.t) / DAY);
  return Math.min(GLOBAL_MAX, RAMP_START + RAMP_STEP * days);
}

async function sentSince(env: Env, since: number, campaignId?: string): Promise<number> {
  const row = campaignId
    ? await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM outreach_messages WHERE campaign_id = ? AND sent_at > ? AND status != 'failed'`, campaignId, since)
    : await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM outreach_messages WHERE sent_at > ? AND status != 'failed'`, since);
  return row?.n ?? 0;
}

/** Testen er ferdig når alle i testgruppen har fått første e-post og fristen har gått */
async function maybeDecide(env: Env, c: CampaignRow, t: number) {
  if (c.winner) return;
  // De som er utsatt av karantenen (kontaktet nylig fra før), venter ikke testen på
  const pending = await first<{ n: number }>(
    env.DB,
    `SELECT COUNT(*) AS n FROM outreach_recipients WHERE campaign_id = ? AND test = 1 AND step = 0 AND status IN ('queued', 'sending') AND next_at <= ?`,
    c.id,
    t + DAY,
  );
  if (pending?.n) return;
  const last = await first<{ t: number | null }>(env.DB, `SELECT MAX(sent_at) AS t FROM outreach_messages WHERE campaign_id = ? AND step = 0 AND status = 'sent'`, c.id);
  if (!last?.t || t - last.t < c.decide_after_hours * HOUR) return;
  const stats = await variantStats(env, c.id);
  const score = (s: OutreachVariantStats) => (s.sent ? (c.metric === "open" ? s.opened : s.clicked + s.landed * 0.5) / s.sent : 0);
  const best = [...stats].sort((a, b) => score(b) - score(a) || b.org - a.org || a.label.localeCompare(b.label))[0];
  if (best) await chooseWinner(env, null, c.id, best.label);
}

type DueRow = { id: string; org_nr: string; email: string; name: string | null; variant: string | null; step: number; attempts: number };

/**
 * Sender det som er klart i kampanjen, innenfor døgntaket. Sjekker alt på nytt rett før sending:
 * sperreliste, om de er blitt kunde, og om de allerede har klikket eller meldt seg av (da stopper oppfølgingen).
 */
async function sendDue(env: Env, c: CampaignRow, allowance: number, t: number): Promise<number> {
  await env.DB.prepare(`UPDATE outreach_recipients SET status = 'queued' WHERE campaign_id = ? AND status = 'sending' AND next_at < ?`).bind(c.id, t - 30 * 60_000).run();
  const due = (
    await env.DB.prepare(
      `UPDATE outreach_recipients SET status = 'sending', next_at = ?1
       WHERE id IN (SELECT id FROM outreach_recipients WHERE campaign_id = ?2 AND status = 'queued' AND next_at <= ?1 ORDER BY next_at LIMIT ?3)
       RETURNING id, org_nr, email, name, variant, step, attempts`,
    )
      .bind(t, c.id, allowance)
      .all<DueRow>()
  ).results;
  if (!due.length) return 0;

  const ids = JSON.stringify(due.map((d) => d.id));
  const orgs = JSON.stringify(due.map((d) => d.org_nr));
  const [variants, leads, suppressed, customers, requests, engaged, recent] = await Promise.all([
    variantsOf(env, c.id),
    all<{ org_nr: string; name: string | null; documents: number; buildings: number; suppliers: string | null }>(
      env.DB,
      `SELECT org_nr, name, documents, buildings, suppliers FROM outreach_leads WHERE org_nr IN (SELECT value FROM json_each(?))`,
      orgs,
    ),
    all<{ email: string }>(
      env.DB,
      `SELECT r.email FROM outreach_recipients r JOIN outreach_suppressions s ON s.email = r.email OR s.email = '@' || substr(r.email, instr(r.email, '@') + 1)
       WHERE r.id IN (SELECT value FROM json_each(?))`,
      ids,
    ),
    all<{ org_nr: string }>(
      env.DB,
      `SELECT org_nr FROM orgs WHERE org_nr IN (SELECT value FROM json_each(?1))
       UNION SELECT org_nr FROM outreach_excluded_orgs WHERE org_nr IN (SELECT value FROM json_each(?1))`,
      orgs,
    ),
    all<{ org_nr: string }>(env.DB, `SELECT DISTINCT org_nr FROM access_requests WHERE org_nr IN (SELECT value FROM json_each(?)) AND status != 'rejected'`, orgs),
    all<{ recipient_id: string }>(
      env.DB,
      `SELECT DISTINCT recipient_id FROM outreach_messages WHERE recipient_id IN (SELECT value FROM json_each(?))
         AND (clicked_at IS NOT NULL OR landed_at IS NOT NULL OR unsubscribed_at IS NOT NULL OR bounced_at IS NOT NULL OR complained_at IS NOT NULL)`,
      ids,
    ),
    all<{ org_nr: string; t: number }>(
      env.DB,
      `SELECT org_nr, MAX(t) AS t FROM (
         SELECT org_nr, sent_at AS t FROM outreach_messages WHERE org_nr IN (SELECT value FROM json_each(?1)) AND campaign_id != ?2 AND status = 'sent' AND sent_at > ?3
         UNION ALL
         SELECT org_nr, sent_at AS t FROM outreach_history WHERE org_nr IN (SELECT value FROM json_each(?1)) AND sent_at > ?3
       ) GROUP BY org_nr`,
      orgs,
      c.id,
      t - COOLDOWN_DAYS * DAY,
    ),
  ]);
  const leadBy = new Map(leads.map((l) => [l.org_nr, l]));
  const blocked = new Set(suppressed.map((s) => s.email));
  const customer = new Set(customers.map((o) => o.org_nr));
  const asked = new Set(requests.map((o) => o.org_nr));
  const done = new Set(engaged.map((e) => e.recipient_id));
  const cooling = new Map(recent.map((r) => [r.org_nr, r.t]));
  const lastStep = Math.max(...variants.map((v) => v.step));

  const stops: D1PreparedStatement[] = [];
  const stop = (id: string, reason: string) =>
    stops.push(env.DB.prepare(`UPDATE outreach_recipients SET status = 'stopped', stop_reason = ? WHERE id = ?`).bind(reason, id));
  const outgoing: { row: DueRow; msgId: string; token: string; variant: OutreachVariant; email: SendEmailInput }[] = [];
  const origin = brandOrigin(env, c.brand);
  const from = `${c.from_name.replace(/[<>"]/g, "")} <${c.from_email}>`;

  for (const row of due) {
    if (blocked.has(row.email)) stop(row.id, "Adressen er sperret");
    else if (customer.has(row.org_nr)) stop(row.id, "Er blitt kunde");
    else if (asked.has(row.org_nr)) stop(row.id, "Har bedt om tilgang");
    else if (row.step > 0 && done.has(row.id)) stop(row.id, "Har svart på e-posten");
    else if (row.step === 0 && cooling.has(row.org_nr)) {
      const until = cooling.get(row.org_nr)! + COOLDOWN_DAYS * DAY;
      stops.push(env.DB.prepare(`UPDATE outreach_recipients SET status = 'queued', next_at = ? WHERE id = ?`).bind(until, row.id));
    } else {
      const variant = variants.find((v) => v.step === row.step && v.label === (row.step === 0 ? row.variant : "A"));
      if (!variant) {
        stop(row.id, "Fant ikke teksten");
        continue;
      }
      const lead = leadBy.get(row.org_nr);
      const token = randomToken(18);
      const msgId = newId("oms");
      const { subject, html, text } = render(
        c,
        variant,
        { name: lead?.name ?? null, contact: row.name, documents: lead?.documents ?? 0, buildings: lead?.buildings ?? 0, suppliers: parseList(lead?.suppliers ?? null) },
        { cta: `${origin}/api/hooks/ut/c/${token}`, unsubscribe: `${origin}/api/hooks/ut/a/${token}`, pixel: `${origin}/api/hooks/ut/o/${token}` },
      );
      outgoing.push({
        row,
        msgId,
        token,
        variant,
        email: {
          to: row.email,
          from,
          replyTo: c.reply_to ?? undefined,
          subject,
          html,
          text,
          headers: { "List-Unsubscribe": `<${origin}/api/hooks/ut/a/${token}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        },
      });
    }
  }
  if (stops.length) await env.DB.batch(stops);
  if (!outgoing.length) return 0;

  await env.DB.batch(
    outgoing.map((o) =>
      env.DB.prepare(
        `INSERT INTO outreach_messages (id, token, campaign_id, recipient_id, org_nr, email, step, variant, subject, status, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?)`,
      ).bind(o.msgId, o.token, c.id, o.row.id, o.row.org_nr, o.row.email, o.row.step, o.variant.label, o.email.subject, t),
    ),
  );
  try {
    const resendIds = await sendEmailBatch(
      env,
      outgoing.map((o) => o.email),
      `outreach-${await sha256(outgoing.map((o) => o.msgId).join(","))}`,
    );
    await env.DB.batch(
      outgoing.flatMap((o, i) => {
        const next = variants.find((v) => v.step === o.row.step + 1);
        return [
          env.DB.prepare(`UPDATE outreach_messages SET status = 'sent', resend_id = ? WHERE id = ?`).bind(resendIds[i] ?? null, o.msgId),
          o.row.step >= lastStep || !next
            ? env.DB.prepare(`UPDATE outreach_recipients SET status = 'done', step = step + 1, attempts = 0 WHERE id = ?`).bind(o.row.id)
            : env.DB.prepare(`UPDATE outreach_recipients SET status = 'queued', step = step + 1, attempts = 0, next_at = ? WHERE id = ?`).bind(t + next.delay_days * DAY, o.row.id),
        ];
      }),
    );
    return outgoing.length;
  } catch (err) {
    const error = String(err instanceof Error ? err.message : err).slice(0, 300);
    console.error("Salgs-e-post feilet", c.id, error);
    await env.DB.batch(
      outgoing.flatMap((o) => [
        env.DB.prepare(`UPDATE outreach_messages SET status = 'failed', error = ? WHERE id = ?`).bind(error, o.msgId),
        o.row.attempts + 1 >= MAX_ATTEMPTS
          ? env.DB.prepare(`UPDATE outreach_recipients SET status = 'stopped', stop_reason = 'Sendingen feilet', attempts = attempts + 1 WHERE id = ?`).bind(o.row.id)
          : env.DB.prepare(`UPDATE outreach_recipients SET status = 'queued', attempts = attempts + 1, next_at = ? WHERE id = ?`).bind(t + HOUR, o.row.id),
      ]),
    );
    return 0;
  }
}

/** Fra cron hvert kvarter, og rett etter at en kampanje startes */
export async function runOutreach(env: Env): Promise<number> {
  if (!emailConfigured(env)) return 0;
  const campaigns = await all<CampaignRow>(env.DB, `SELECT * FROM outreach_campaigns WHERE status = 'running' ORDER BY started_at`);
  if (!campaigns.length) return 0;
  const t = now();
  let room = Math.max(0, (await dailyLimit(env, t)) - (await sentSince(env, t - DAY)));
  let sent = 0;
  for (const c of campaigns) {
    await maybeDecide(env, c, t);
    if (room > 0 && (!c.weekdays_only || inSendWindow(t))) {
      const allowance = Math.min(room, PER_TICK, Math.max(0, c.daily_cap - (await sentSince(env, t - DAY, c.id))));
      if (allowance > 0) {
        const n = await sendDue(env, c, allowance, now());
        room -= n;
        sent += n;
      }
    }
    const open = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM outreach_recipients WHERE campaign_id = ? AND status IN ('queued', 'waiting', 'sending')`, c.id);
    if (!open?.n) await env.DB.prepare(`UPDATE outreach_campaigns SET status = 'done', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'running'`).bind(t, t, c.id).run();
  }
  return sent;
}

/** Testutsending til administratoren, med et ekte lead fra utvalget som eksempel. Ingen sporing. */
export async function sendTest(env: Env, user: SessionUser, input: OutreachCampaignInput, step: number, label: string) {
  if (!emailConfigured(env)) throw badRequest("E-post er ikke satt opp (RESEND_API_KEY mangler)");
  const variant = input.variants.find((v) => v.step === step && v.label === label);
  if (!variant) throw notFound("Varianten");
  const sample = await previewAudience(env, input.audience, 1);
  const s = sample.sample[0];
  const origin = brandOrigin(env, input.brand);
  const mail = render(
    { brand: input.brand, sender_info: input.sender_info || "Avsender" },
    variant,
    s
      ? { name: s.name, contact: s.contact ?? user.name, documents: s.documents, buildings: s.buildings, suppliers: s.suppliers }
      : { name: "Eksempel Eiendom AS", contact: user.name, documents: 128, buildings: 3, suppliers: ["Rørlegger AS", "Elektro AS"] },
    { cta: `${origin}/`, unsubscribe: `${origin}/`, pixel: null },
  );
  await sendEmail(env, {
    to: user.email,
    from: `${input.from_name.replace(/[<>"]/g, "")} <${input.from_email}>`,
    replyTo: input.reply_to ?? undefined,
    subject: `[Test] ${mail.subject}`,
    html: mail.html,
    text: mail.text,
  });
}

// ─── Sporing ─────────────────────────────────────────────────────────────────

type MessageRow = { id: string; recipient_id: string; campaign_id: string; org_nr: string; email: string; sent_at: number; brand: string };

async function messageByToken(env: Env, token: string): Promise<MessageRow | null> {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return null;
  return first<MessageRow>(
    env.DB,
    `SELECT m.id, m.recipient_id, m.campaign_id, m.org_nr, m.email, m.sent_at, c.brand FROM outreach_messages m JOIN outreach_campaigns c ON c.id = m.campaign_id WHERE m.token = ?`,
    token,
  );
}

/** Lenkesjekkere i e-postsystemer åpner lenker sekunder etter levering, og bruker ofte HEAD */
function looksLikeBot(req: { method: string; ua: string }, sentAt: number, t: number, minDelayMs: number) {
  return req.method === "HEAD" || !req.ua || BOT_UA.test(req.ua) || t - sentAt < minDelayMs;
}

export async function trackOpen(env: Env, token: string, req: { method: string; ua: string }) {
  const m = await messageByToken(env, token);
  if (!m) return;
  const t = now();
  const bot = looksLikeBot(req, m.sent_at, t, 0);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO outreach_events (message_id, type, bot, detail, created_at) VALUES (?, 'open', ?, ?, ?)`).bind(m.id, bot ? 1 : 0, req.ua.slice(0, 200), t),
    ...(bot ? [] : [env.DB.prepare(`UPDATE outreach_messages SET opened_at = COALESCE(opened_at, ?), opens = opens + 1 WHERE id = ?`).bind(t, m.id)]),
  ]);
}

/** Klikk går alltid videre til landingssiden for merkevaren, aldri til en adresse fra lenken */
export async function trackClick(env: Env, token: string, req: { method: string; ua: string }): Promise<string | null> {
  const m = await messageByToken(env, token);
  if (!m) return null;
  const t = now();
  const bot = looksLikeBot(req, m.sent_at, t, 20_000);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO outreach_events (message_id, type, bot, detail, created_at) VALUES (?, 'click', ?, ?, ?)`).bind(m.id, bot ? 1 : 0, req.ua.slice(0, 200), t),
    ...(bot ? [] : [env.DB.prepare(`UPDATE outreach_messages SET clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?), clicks = clicks + 1 WHERE id = ?`).bind(t, t, m.id)]),
  ]);
  return `${brandOrigin(env, m.brand)}/?ut=${encodeURIComponent(token)}`;
}

/** Landingssiden ble lastet i en nettleser. Gir org.nr tilbake, så det kan fylles inn. */
export async function trackLanding(env: Env, token: string, ua: string): Promise<{ org_nr: string; name: string | null; documents: number } | null> {
  const m = await messageByToken(env, token);
  if (!m) return null;
  const t = now();
  const bot = !ua || BOT_UA.test(ua);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO outreach_events (message_id, type, bot, detail, created_at) VALUES (?, 'land', ?, ?, ?)`).bind(m.id, bot ? 1 : 0, ua.slice(0, 200), t),
    ...(bot ? [] : [env.DB.prepare(`UPDATE outreach_messages SET landed_at = COALESCE(landed_at, ?), clicked_at = COALESCE(clicked_at, ?) WHERE id = ?`).bind(t, t, m.id)]),
  ]);
  const lead = await first<{ name: string | null; documents: number }>(env.DB, `SELECT name, documents FROM outreach_leads WHERE org_nr = ?`, m.org_nr);
  return { org_nr: m.org_nr, name: lead?.name ?? null, documents: lead?.documents ?? 0 };
}

export async function unsubscribe(env: Env, token: string): Promise<boolean> {
  const m = await messageByToken(env, token);
  if (!m) return false;
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO outreach_suppressions (email, reason, detail, created_at) VALUES (?, 'unsubscribed', ?, ?)`).bind(m.email, `Lenken i e-posten (${m.org_nr})`, t),
    env.DB.prepare(`UPDATE outreach_messages SET unsubscribed_at = COALESCE(unsubscribed_at, ?) WHERE id = ?`).bind(t, m.id),
    env.DB.prepare(`UPDATE outreach_recipients SET status = 'stopped', stop_reason = 'Meldte seg av' WHERE email = ? AND status IN ('queued', 'waiting')`).bind(m.email),
    env.DB.prepare(`INSERT INTO outreach_events (message_id, type, created_at) VALUES (?, 'unsubscribe', ?)`).bind(m.id, t),
  ]);
  return true;
}

// ─── Resend-webhook ──────────────────────────────────────────────────────────

function b64(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}

/** Svix-signaturen Resend bruker: base64(HMAC-SHA256(nøkkel, «id.tid.body»)) */
export async function verifyResendSignature(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, body: string): Promise<boolean> {
  if (!headers.id || !headers.timestamp || !headers.signature) return false;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const raw = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = b64(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${headers.id}.${headers.timestamp}.${body}`)));
  const enc = new TextEncoder();
  for (const part of headers.signature.split(" ")) {
    const sig = part.split(",")[1];
    if (!sig || sig.length !== expected.length) continue;
    if (crypto.subtle.timingSafeEqual(enc.encode(sig), enc.encode(expected))) return true;
  }
  return false;
}

/** Levert, bounce og klage. Gjelder bare salgs-e-post; andre e-poster finnes ikke i tabellen og hoppes over. */
export async function handleResendEvent(env: Env, event: { type?: string; data?: { email_id?: string; bounce?: { type?: string; message?: string } } }) {
  const resendId = event.data?.email_id;
  if (!resendId) return;
  const m = await first<{ id: string; email: string; org_nr: string }>(env.DB, `SELECT id, email, org_nr FROM outreach_messages WHERE resend_id = ?`, resendId);
  if (!m) return;
  const t = now();
  if (event.type === "email.delivered") {
    await env.DB.batch([
      env.DB.prepare(`UPDATE outreach_messages SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ?`).bind(t, m.id),
      env.DB.prepare(`INSERT INTO outreach_events (message_id, type, created_at) VALUES (?, 'delivered', ?)`).bind(m.id, t),
    ]);
  } else if (event.type === "email.bounced" || event.type === "email.complained") {
    const bounce = event.type === "email.bounced";
    const permanent = !bounce || (event.data?.bounce?.type ?? "").toLowerCase() !== "transient";
    await env.DB.batch([
      env.DB.prepare(`UPDATE outreach_messages SET ${bounce ? "bounced_at" : "complained_at"} = COALESCE(${bounce ? "bounced_at" : "complained_at"}, ?) WHERE id = ?`).bind(t, m.id),
      env.DB.prepare(`INSERT INTO outreach_events (message_id, type, detail, created_at) VALUES (?, ?, ?, ?)`).bind(
        m.id,
        bounce ? "bounce" : "complaint",
        event.data?.bounce?.message?.slice(0, 300) ?? null,
        t,
      ),
      ...(permanent
        ? [
            env.DB.prepare(`INSERT OR IGNORE INTO outreach_suppressions (email, reason, detail, created_at) VALUES (?, ?, ?, ?)`).bind(
              m.email,
              bounce ? "bounced" : "complained",
              bounce ? (event.data?.bounce?.message?.slice(0, 200) ?? "Kom i retur") : "Merket som søppelpost",
              t,
            ),
            env.DB.prepare(`UPDATE outreach_recipients SET status = 'stopped', stop_reason = ? WHERE email = ? AND status IN ('queued', 'waiting')`).bind(
              bounce ? "Kom i retur" : "Merket som søppelpost",
              m.email,
            ),
          ]
        : []),
    ]);
  }
}

// ─── Visning i admin ─────────────────────────────────────────────────────────

type RecipientRow = {
  id: string;
  org_nr: string;
  email: string;
  contact: string | null;
  test: number;
  variant: string | null;
  step: number;
  status: string;
  stop_reason: string | null;
  next_at: number | null;
  org_name: string | null;
  messages: number;
  first_sent_at: number | null;
  last_sent_at: number | null;
  delivered_at: number | null;
  opened_at: number | null;
  clicked_at: number | null;
  landed_at: number | null;
  unsubscribed_at: number | null;
  bounced_at: number | null;
  user_created_at: number | null;
  requested_at: number | null;
  approved_at: number | null;
  org_id: string | null;
  org_created_at: number | null;
  org_documents: number;
  paid: number;
};

const RECIPIENTS_SQL = `
  SELECT r.id, r.org_nr, r.email, r.name AS contact, r.test, r.variant, r.step, r.status, r.stop_reason, r.next_at, l.name AS org_name,
         COUNT(m.id) AS messages, MIN(m.sent_at) AS first_sent_at, MAX(m.sent_at) AS last_sent_at,
         MIN(m.delivered_at) AS delivered_at, MIN(m.opened_at) AS opened_at, MIN(m.clicked_at) AS clicked_at, MIN(m.landed_at) AS landed_at,
         MIN(m.unsubscribed_at) AS unsubscribed_at, MIN(COALESCE(m.bounced_at, m.complained_at)) AS bounced_at,
         (SELECT MAX(u.created_at) FROM users u
           WHERE u.email = r.email OR u.email IN (SELECT a.email FROM access_requests a WHERE a.org_nr = r.org_nr)
              OR u.id IN (SELECT a.user_id FROM access_requests a WHERE a.org_nr = r.org_nr)) AS user_created_at,
         (SELECT MAX(a.created_at) FROM access_requests a WHERE a.org_nr = r.org_nr) AS requested_at,
         (SELECT MAX(a.decided_at) FROM access_requests a WHERE a.org_nr = r.org_nr AND a.status = 'approved') AS approved_at,
         o.id AS org_id, o.created_at AS org_created_at,
         EXISTS (SELECT 1 FROM documents d WHERE d.org_id = o.id) AS org_documents,
         (o.billing_status = 'active' OR o.invoiced = 1) AS paid
  FROM outreach_recipients r
  LEFT JOIN outreach_leads l ON l.org_nr = r.org_nr
  LEFT JOIN outreach_messages m ON m.recipient_id = r.id AND m.status = 'sent'
  LEFT JOIN orgs o ON o.id = (SELECT o2.id FROM orgs o2 WHERE o2.org_nr = r.org_nr ORDER BY o2.created_at LIMIT 1)
  WHERE r.campaign_id = ?
  GROUP BY r.id`;

function stageOf(r: RecipientRow): OutreachStage {
  if (r.bounced_at) return "bounced";
  if (r.unsubscribed_at) return "unsubscribed";
  const contacted = r.first_sent_at;
  const after = (at: number | null) => Boolean(contacted && at && at >= contacted);
  // En godkjent forespørsel kan gi plass i en organisasjon som fantes fra før
  if (r.org_id && (after(r.org_created_at) || after(r.approved_at))) {
    if (r.paid) return "paid";
    if (r.org_documents) return "documents";
    return "org";
  }
  if (after(r.requested_at)) return "requested";
  if (after(r.user_created_at)) return "signed_up";
  if (r.landed_at) return "landed";
  if (r.clicked_at) return "clicked";
  if (r.opened_at) return "opened";
  if (r.delivered_at) return "delivered";
  if (contacted) return "sent";
  if (r.status === "stopped") return "stopped";
  return r.status === "waiting" ? "waiting" : "queued";
}

const ORDER: OutreachStage[] = ["sent", "delivered", "opened", "clicked", "landed", "signed_up", "requested", "org", "documents", "paid"];

function funnelOf(rows: RecipientRow[]): OutreachFunnel {
  const f: OutreachFunnel = { recipients: rows.length, sent: 0, delivered: 0, opened: 0, clicked: 0, landed: 0, signed_up: 0, requested: 0, org: 0, documents: 0, paid: 0, unsubscribed: 0, bounced: 0 };
  for (const r of rows) {
    if (!r.first_sent_at) continue;
    const stage = stageOf(r);
    if (stage === "unsubscribed") f.unsubscribed++;
    if (stage === "bounced") f.bounced++;
    // Den som er kommet lenger, har også passert de tidligere stegene (åpning registreres ikke alltid)
    const reached = ORDER.indexOf(stage);
    f.sent++;
    if (r.delivered_at || reached >= ORDER.indexOf("delivered")) f.delivered++;
    if (r.opened_at || reached >= ORDER.indexOf("opened")) f.opened++;
    if (r.clicked_at || reached >= ORDER.indexOf("clicked")) f.clicked++;
    if (r.landed_at || reached >= ORDER.indexOf("landed")) f.landed++;
    if (reached >= ORDER.indexOf("signed_up")) f.signed_up++;
    if (reached >= ORDER.indexOf("requested")) f.requested++;
    if (reached >= ORDER.indexOf("org")) f.org++;
    if (reached >= ORDER.indexOf("documents")) f.documents++;
    if (reached >= ORDER.indexOf("paid")) f.paid++;
  }
  return f;
}

/** Bare testgruppen, så vinnerens utsending til resten ikke blander seg inn. Klikk teller som åpning (bilder blokkeres ofte). */
async function variantStats(env: Env, id: string): Promise<OutreachVariantStats[]> {
  return all<OutreachVariantStats>(
    env.DB,
    `SELECT m.variant AS label, COUNT(*) AS sent, COUNT(COALESCE(m.opened_at, m.clicked_at)) AS opened, COUNT(m.clicked_at) AS clicked, COUNT(m.landed_at) AS landed,
            SUM(EXISTS (SELECT 1 FROM access_requests a WHERE a.org_nr = m.org_nr AND a.created_at >= m.sent_at)) AS requested,
            SUM(EXISTS (SELECT 1 FROM orgs o WHERE o.org_nr = m.org_nr AND o.created_at >= m.sent_at)) AS org
     FROM outreach_messages m JOIN outreach_recipients r ON r.id = m.recipient_id
     WHERE m.campaign_id = ? AND m.step = 0 AND m.status = 'sent' AND r.test = 1 GROUP BY m.variant ORDER BY m.variant`,
    id,
  );
}

async function summarize(env: Env, row: CampaignRow, rows: RecipientRow[]): Promise<OutreachCampaign> {
  const variants = await variantsOf(env, row.id);
  return {
    ...toInput(row, variants),
    id: row.id,
    status: row.status,
    winner: row.winner,
    decided_at: row.decided_at,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    funnel: funnelOf(rows),
    waiting: rows.filter((r) => r.status === "waiting").length,
    queued: rows.filter((r) => r.status === "queued" || r.status === "sending").length,
    sent_24h: await sentSince(env, now() - DAY, row.id),
  };
}

export async function campaignDetail(env: Env, id: string): Promise<OutreachCampaignDetail> {
  const row = await campaignRow(env, id);
  const rows = await all<RecipientRow>(env.DB, RECIPIENTS_SQL, id);
  const summary = await summarize(env, row, rows);
  const recipients: OutreachRecipient[] = rows.map((r) => ({
    id: r.id,
    org_nr: r.org_nr,
    org_name: r.org_name,
    email: r.email,
    contact: r.contact,
    test: r.test === 1,
    variant: r.variant,
    step: r.step,
    status: r.status,
    stop_reason: r.stop_reason,
    next_at: r.next_at,
    messages: r.messages,
    first_sent_at: r.first_sent_at,
    last_sent_at: r.last_sent_at,
    opened_at: r.opened_at,
    clicked_at: r.clicked_at,
    landed_at: r.landed_at,
    org_id: r.org_id,
    stage: stageOf(r),
  }));
  return { ...summary, variant_stats: await variantStats(env, id), recipients };
}

export async function outreachOverview(env: Env): Promise<OutreachOverview> {
  const t = now();
  const [leads, segments, suppressions, history, campaigns] = await Promise.all([
    first<{ total: number; with_email: number; brreg_pending: number; last_sync: number | null }>(
      env.DB,
      `SELECT COUNT(*) AS total, SUM(EXISTS (SELECT 1 FROM outreach_contacts c WHERE c.org_nr = l.org_nr)) AS with_email,
              SUM(brreg_checked_at IS NULL) AS brreg_pending, MAX(synced_at) AS last_sync FROM outreach_leads l`,
    ),
    all<{ segment: string | null; leads: number; with_email: number }>(
      env.DB,
      `SELECT segment, COUNT(*) AS leads, SUM(EXISTS (SELECT 1 FROM outreach_contacts c WHERE c.org_nr = l.org_nr)) AS with_email
       FROM outreach_leads l GROUP BY segment ORDER BY leads DESC`,
    ),
    first<{ n: number; orgs: number }>(env.DB, `SELECT COUNT(*) AS n, (SELECT COUNT(*) FROM outreach_excluded_orgs) AS orgs FROM outreach_suppressions`),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM outreach_history`),
    all<CampaignRow>(env.DB, `SELECT * FROM outreach_campaigns ORDER BY created_at DESC`),
  ]);
  const eligible = await previewAudience(env, { ...DEFAULT_AUDIENCE, minDocuments: 0, skipShared: false }, null);
  const fromEmail = (env.OUTREACH_FROM || env.EMAIL_FROM || "").replace(/^.*</, "").replace(/>.*$/, "").trim();
  const loginDomain = (env.EMAIL_FROM || "").replace(/^.*@/, "").replace(/>.*$/, "").trim();
  return {
    leads: {
      total: leads?.total ?? 0,
      with_email: leads?.with_email ?? 0,
      eligible: eligible.count,
      brreg_pending: leads?.brreg_pending ?? 0,
      last_sync: leads?.last_sync ?? null,
      history: history?.n ?? 0,
      segments: segments.map((s) => ({ segment: s.segment ?? "Uten segment", leads: s.leads, with_email: s.with_email })),
    },
    suppressions: suppressions?.n ?? 0,
    excluded_orgs: suppressions?.orgs ?? 0,
    sent_24h: await sentSince(env, t - DAY),
    daily_limit: await dailyLimit(env, t),
    sender: {
      from_email: fromEmail,
      shared_with_login: fromEmail.endsWith(`@${loginDomain}`),
      webhook: Boolean(env.RESEND_WEBHOOK_SECRET),
      email: emailConfigured(env),
    },
    campaigns: await Promise.all(campaigns.map(async (c) => summarize(env, c, await all<RecipientRow>(env.DB, RECIPIENTS_SQL, c.id)))),
  };
}

export async function listLeads(env: Env, q: string, filter: string): Promise<OutreachLead[]> {
  const term = q.trim();
  const rows = await all<{
    org_nr: string;
    name: string | null;
    org_form: string | null;
    segment: string | null;
    documents: number;
    buildings: number;
    suppliers: string | null;
    emails: string | null;
    registered: number;
    customer_org_id: string | null;
    excluded: string | null;
    last_contacted_at: number | null;
    opened: number;
    clicked: number;
  }>(
    env.DB,
    `SELECT * FROM (
       SELECT l.org_nr, l.name, l.org_form, l.segment, l.documents, l.buildings, l.suppliers, l.registered,
              (SELECT json_group_array(json_object('email', c.email, 'source', c.source)) FROM outreach_contacts c WHERE c.org_nr = l.org_nr) AS emails,
              (SELECT o.id FROM orgs o WHERE o.org_nr = l.org_nr ORDER BY o.created_at LIMIT 1) AS customer_org_id,
              (SELECT x.reason FROM outreach_excluded_orgs x WHERE x.org_nr = l.org_nr) AS excluded,
              MAX(COALESCE((SELECT MAX(m.sent_at) FROM outreach_messages m WHERE m.org_nr = l.org_nr AND m.status = 'sent'), 0),
                  COALESCE((SELECT MAX(h.sent_at) FROM outreach_history h WHERE h.org_nr = l.org_nr), 0)) AS last_contacted_at,
              (EXISTS (SELECT 1 FROM outreach_messages m WHERE m.org_nr = l.org_nr AND m.opened_at IS NOT NULL)
                OR EXISTS (SELECT 1 FROM outreach_history h WHERE h.org_nr = l.org_nr AND h.opened_at IS NOT NULL)) AS opened,
              (EXISTS (SELECT 1 FROM outreach_messages m WHERE m.org_nr = l.org_nr AND m.clicked_at IS NOT NULL)
                OR EXISTS (SELECT 1 FROM outreach_history h WHERE h.org_nr = l.org_nr AND h.clicked_at IS NOT NULL)) AS clicked
       FROM outreach_leads l
       WHERE (?1 = '' OR l.org_nr LIKE ?1 || '%' OR l.name LIKE '%' || ?1 || '%'
              OR EXISTS (SELECT 1 FROM outreach_contacts c WHERE c.org_nr = l.org_nr AND c.email LIKE '%' || ?1 || '%'))
     ) x
     WHERE ?2 = 'all'
        OR (?2 = 'email' AND emails != '[]')
        OR (?2 = 'contacted' AND last_contacted_at > 0)
        OR (?2 = 'clicked' AND clicked = 1)
        OR (?2 = 'customers' AND (customer_org_id IS NOT NULL OR registered = 1 OR excluded IS NOT NULL))
     ORDER BY documents DESC LIMIT 300`,
    term,
    filter,
  );
  return rows.map((r) => ({
    org_nr: r.org_nr,
    name: r.name,
    org_form: r.org_form,
    segment: r.segment,
    documents: r.documents,
    buildings: r.buildings,
    suppliers: parseList(r.suppliers),
    emails: (() => {
      try {
        return (JSON.parse(r.emails ?? "[]") as { email: string; source: string }[]).filter((e) => e.email);
      } catch {
        return [];
      }
    })(),
    registered: r.registered === 1,
    customer_org_id: r.customer_org_id,
    excluded: r.excluded,
    last_contacted_at: r.last_contacted_at || null,
    opened: r.opened === 1,
    clicked: r.clicked === 1,
  }));
}

export async function listSuppressions(env: Env): Promise<OutreachSuppression[]> {
  return all<OutreachSuppression>(env.DB, `SELECT email, reason, detail, created_at FROM outreach_suppressions ORDER BY created_at DESC LIMIT 1000`);
}

export async function addSuppression(env: Env, user: SessionUser, raw: string, detail: string | null) {
  const value = raw.trim().toLowerCase();
  const email = value.startsWith("@") ? (/^@[a-z0-9.-]+\.[a-z]{2,}$/.test(value) ? value : null) : cleanEmail(value);
  if (!email) throw badRequest("Skriv en e-postadresse, eller @domene.no for hele domenet");
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO outreach_suppressions (email, reason, detail, created_at) VALUES (?, 'manual', ?, ?)`).bind(email, detail || `Lagt inn av ${user.email}`, t),
    env.DB.prepare(
      `UPDATE outreach_recipients SET status = 'stopped', stop_reason = 'Adressen er sperret'
       WHERE status IN ('queued', 'waiting') AND (email = ?1 OR '@' || substr(email, instr(email, '@') + 1) = ?1)`,
    ).bind(email),
  ]);
  await adminLog(env, user, { action: "outreach.suppressed", summary: `Sperret ${email} for salgs-e-post` });
}

export async function removeSuppression(env: Env, user: SessionUser, email: string) {
  const row = await first<{ reason: string }>(env.DB, `SELECT reason FROM outreach_suppressions WHERE email = ?`, email);
  if (!row) throw notFound("Sperren");
  if (row.reason === "unsubscribed" || row.reason === "complained") throw badRequest("Den som har meldt seg av eller klaget, kan bare melde seg på igjen selv.");
  await env.DB.prepare(`DELETE FROM outreach_suppressions WHERE email = ?`).bind(email).run();
  await adminLog(env, user, { action: "outreach.unsuppressed", summary: `Fjernet sperren for ${email}` });
}

export async function listExcludedOrgs(env: Env): Promise<OutreachExcludedOrg[]> {
  return all<OutreachExcludedOrg>(env.DB, `SELECT org_nr, name, reason, created_by, created_at FROM outreach_excluded_orgs ORDER BY name COLLATE NOCASE LIMIT 5000`);
}

/** Tar imot org.nr i fritekst (ett eller mange, med eller uten mellomrom) og stopper det som står i kø til dem */
export async function addExcludedOrgs(env: Env, user: SessionUser, raw: string, reason: string): Promise<{ added: number; stopped: number; locked: number }> {
  const nrs = [...new Set((raw.match(/(?<!\d)\d{3} ?\d{3} ?\d{3}(?!\d)/g) ?? []).map((s) => s.replace(/\s/g, "")))];
  if (!nrs.length) throw badRequest("Fant ingen organisasjonsnumre (9 siffer)");
  if (nrs.length > 2000) throw badRequest("Maks 2000 om gangen");
  const t = now();
  let added = 0;
  let stopped = 0;
  for (const part of chunks(nrs, 500)) {
    const json = JSON.stringify(part);
    const [ins, stop] = await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO outreach_excluded_orgs (org_nr, name, reason, created_by, created_at)
         SELECT j.value, (SELECT l.name FROM outreach_leads l WHERE l.org_nr = j.value), ?2, ?3, ?4 FROM json_each(?1) j`,
      ).bind(json, reason, user.email, t),
      env.DB.prepare(
        `UPDATE outreach_recipients SET status = 'stopped', stop_reason = ?2, next_at = NULL
         WHERE status IN ('queued', 'waiting') AND org_nr IN (SELECT value FROM json_each(?1))`,
      ).bind(json, `Kunde fra før: ${reason}`),
    ]);
    added += ins?.meta.changes ?? 0;
    stopped += stop?.meta.changes ?? 0;
  }
  const locked = await lockLaftCustomers(env, nrs);
  await adminLog(env, user, {
    action: "outreach.excluded",
    summary:
      `La ${added} virksomheter på listen over kunder fra før (${reason})` +
      `${stopped ? `, stoppet ${stopped} i kø` : ""}${locked ? `, stengte ${locked} ${locked === 1 ? "konto" : "kontoer"}` : ""}`,
  });
  return { added, stopped, locked };
}

export async function removeExcludedOrg(env: Env, user: SessionUser, orgNr: string) {
  const row = await first<{ name: string | null }>(env.DB, `SELECT name FROM outreach_excluded_orgs WHERE org_nr = ?`, orgNr);
  if (!row) throw notFound("Virksomheten");
  await env.DB.prepare(`DELETE FROM outreach_excluded_orgs WHERE org_nr = ?`).bind(orgNr).run();
  const reopened = await unlockLaftCustomer(env, orgNr);
  await adminLog(env, user, {
    action: "outreach.unexcluded",
    summary: `Fjernet ${row.name ?? orgNr} fra listen over kunder fra før${reopened ? `, og åpnet ${reopened === 1 ? "kontoen" : `${reopened} kontoer`} igjen` : ""}`,
  });
}

export function defaultCampaign(env: Env, user: SessionUser): OutreachCampaignInput {
  const from = env.OUTREACH_FROM || env.EMAIL_FROM || "";
  return {
    name: "Dokumenter som venter",
    brand: "naeringsmappa",
    from_name: "Næringsmappa",
    from_email: from.replace(/^.*</, "").replace(/>.*$/, "").trim(),
    reply_to: user.email,
    sender_info: "Næringsmappa fra LAFT",
    audience: DEFAULT_AUDIENCE,
    max_recipients: 200,
    test_share: 30,
    decide_after_hours: 48,
    metric: "click",
    daily_cap: 100,
    weekdays_only: true,
    variants: [
      {
        step: 0,
        label: "A",
        delay_days: 0,
        subject: "{dokumenter} om byggene til {navn} venter på dere",
        body:
          "Hei {kontakt},\n\nBoligmappa har {dokumenter} fra {leverandører} om byggene til {navn}. De ligger klare i Næringsmappa, men ingen hos dere har hentet dem ennå.\n\nI Næringsmappa ligger dokumentene samlet per bygg, og AI leser dem for dere: hva som er gjort, garantier, vedlikehold og hvem som utførte arbeidet.\n\nDet tar et par minutter med organisasjonsnummeret.",
        cta: "Hent dokumentene",
      },
      {
        step: 0,
        label: "B",
        delay_days: 0,
        subject: "Dokumentasjon fra {leverandører} ligger klar for {navn}",
        body:
          "Hei {kontakt},\n\n{leverandører} har levert dokumentasjon på byggene til {navn} gjennom Boligmappa – {dokumenter} til sammen.\n\nDere kan hente alt inn i Næringsmappa og få det sortert per bygg, med AI som svarer på spørsmål om innholdet.",
        cta: "Se dokumentene",
      },
      {
        step: 1,
        label: "A",
        delay_days: 5,
        subject: "Dokumentene til {navn} ligger fortsatt klare",
        body: "Hei {kontakt},\n\nEn kort påminnelse: {dokumenter} om byggene til {navn} ligger fortsatt i Næringsmappa og venter på å bli hentet.\n\nSkal noen andre hos dere ha denne e-posten, kan du bare videresende den.",
        cta: "Hent dokumentene",
      },
    ],
  };
}

/** Kampanjeinnstillinger som kan brukes direkte fra en rad (for testutsending fra et lagret utkast) */
export async function campaignInput(env: Env, id: string): Promise<OutreachCampaignInput> {
  return toInput(await campaignRow(env, id), await variantsOf(env, id));
}
