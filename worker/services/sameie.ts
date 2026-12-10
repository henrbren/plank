/**
 * Sameier og borettslag, satt opp slik boligmappa-ms gjør det: org.nr og bygningsnumrene sameiet eier.
 *
 * Boligmappa viser sjelden byggene under sameiets org.nr. Byggene legges derfor inn fra matrikkelen med en gang,
 * med adresse fra resolvar. Når tilgangslistene i boligmappa-ms har Boligmappa-nummeret (eller det skrives inn her),
 * hentes dokumentene, og importen kobler seg på bygget med samme bygningsnummer.
 * Første person med rolle i Brønnøysund som logger inn, blir eier (se joinByOrgNr).
 */
import type { Env } from "../env";
import { logActivity } from "../lib/activity";
import { assertCanAddBuilding } from "../lib/billing";
import {
  addGrantedBuildings,
  addLaftBuildings,
  boligmappaConfigured,
  connectBoligmappa,
  fetchAddedBuildings,
  grantedLaftBuildings,
  LAFT_ESTATE,
  startBoligmappaTransfer,
  type BmActor,
} from "../lib/boligmappa";
import { lookupBrreg, normalizeOrgNr } from "../lib/brreg";
import { all, first, insert } from "../lib/db";
import { badRequest } from "../lib/http";
import { resolveBuildingNumber } from "../lib/resolvar";
import { newId, now } from "../lib/util";
import type { AdminSameie, SameieSetupBuilding, SameieSetupResult } from "../../shared/types";
import { createOrg } from "../routes/orgs";
import { grantAgents } from "./laft";

const IMPORT_ACTOR: BmActor = { type: "agent", id: "boligmappa", name: "Boligmappa-henting" };
/** Tilgangslistene i boligmappa-ms endrer seg sjelden. To sjekker i døgnet holder. */
const GRANTS_TTL_MS = 12 * 60 * 60 * 1000;
const GRANTS_PER_TICK = 6;

export interface SameieInput {
  orgNr: string;
  matrikkel?: string | null;
  buildings: { number: string; bmn?: string | null }[];
}

interface Cadastre {
  knr: string;
  gnr: string;
  bnr: string;
  text: string;
  label: string | null;
}

/** «1804-138/4405 - Sulitjelmaveien 22-26» eller «1804-138/4405/0/0» */
export function parseMatrikkel(raw: string): Cadastre | null {
  const match = raw.trim().match(/^(\d{4})\s*[-/ ]\s*(\d+)\s*\/\s*(\d+)((?:\s*\/\s*\d+){0,2})\s*(?:[-–—:,]\s*(.*))?$/);
  if (!match) return null;
  const [, knr, gnr, bnr, rest, label] = match;
  const extra = (rest ?? "").replace(/\s/g, "");
  return { knr: knr!, gnr: gnr!, bnr: bnr!, text: `${knr}-${gnr}/${bnr}${extra}`, label: label?.trim() || null };
}

// ─── Oversikt ────────────────────────────────────────────────────────────────

export async function listSameier(env: Env): Promise<AdminSameie[]> {
  const rows = await all<{
    id: string;
    name: string;
    org_nr: string | null;
    created_at: number;
    legacy_source: string | null;
    claimed_at: number | null;
    members: number;
    buildings: number;
    waiting: number;
    bm_buildings: number;
    documents: number;
    import_status: string | null;
    grants_checked_at: number | null;
  }>(
    env.DB,
    `SELECT o.id, o.name, o.org_nr, o.created_at, o.legacy_source, o.claimed_at,
            (SELECT COUNT(*) FROM memberships m WHERE m.org_id = o.id) AS members,
            (SELECT COUNT(*) FROM buildings b WHERE b.org_id = o.id) AS buildings,
            (SELECT COUNT(*) FROM buildings b WHERE b.org_id = o.id AND b.building_number IS NOT NULL AND b.boligmappa_number IS NULL) AS waiting,
            (SELECT COUNT(*) FROM bm_buildings x WHERE x.org_id = o.id) AS bm_buildings,
            (SELECT COUNT(*) FROM documents d WHERE d.org_id = o.id) AS documents,
            s.status AS import_status, s.grants_checked_at
       FROM orgs o LEFT JOIN bm_sources s ON s.org_id = o.id
      WHERE o.brand = 'sameie'
      ORDER BY o.name`,
  );
  return rows.map((r) => ({
    orgId: r.id,
    name: r.name,
    orgNr: r.org_nr,
    createdAt: r.created_at,
    fromNaeringsmappa: Boolean(r.legacy_source),
    claimed: Boolean(r.claimed_at) || r.members > 0,
    members: r.members,
    buildings: r.buildings,
    waiting: r.waiting,
    boligmappaBuildings: r.bm_buildings,
    documents: r.documents,
    importStatus: r.import_status,
    grantsCheckedAt: r.grants_checked_at,
  }));
}

// ─── Nytt sameie ─────────────────────────────────────────────────────────────

export async function setupSameie(env: Env, input: SameieInput, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<SameieSetupResult> {
  const orgNr = normalizeOrgNr(input.orgNr);
  const cadastre = input.matrikkel?.trim() ? parseMatrikkel(input.matrikkel) : null;
  if (input.matrikkel?.trim() && !cadastre) throw badRequest("Skriv matrikkelen som kommunenr-gnr/bnr, f.eks. 1804-138/4405");
  const wanted = new Map<string, string | null>();
  for (const b of input.buildings) {
    const number = b.number.replace(/\D/g, "");
    if (!number) continue;
    const bmn = b.bmn?.trim() || null;
    if (!wanted.has(number) || (bmn && !wanted.get(number))) wanted.set(number, bmn);
  }
  if (wanted.size === 0) throw badRequest("Legg inn minst ett bygningsnummer");

  const company = await lookupBrreg(orgNr);
  if (company.municipal) throw badRequest("Dette er en kommune, ikke et sameie. Kommunen registrerer seg selv på mappa.laft.io.");

  const estateKey = `${LAFT_ESTATE}${orgNr}`;
  const [existingOrg, granted, addresses] = await Promise.all([
    first<{ id: string; name: string }>(env.DB, `SELECT id, name FROM orgs WHERE org_nr = ? ORDER BY created_at LIMIT 1`, orgNr),
    boligmappaConfigured(env) ? grantedLaftBuildings(env, orgNr) : Promise.resolve(null),
    Promise.all([...wanted.keys()].map(async (number) => [number, await resolveBuildingNumber(env, number)] as const)),
  ]);
  const grantedBmn = new Map((granted ?? []).filter((g) => g.buildingNumber).map((g) => [g.buildingNumber!, g.bmn]));
  const address = new Map(addresses);

  let orgId: string;
  let orgName: string;
  if (existingOrg) {
    orgId = existingOrg.id;
    orgName = existingOrg.name;
  } else {
    const org = await createOrg(env, company.name.slice(0, 100), null);
    orgId = org.id;
    orgName = org.name;
    await env.DB.prepare(`UPDATE orgs SET org_nr = ?, brand = 'sameie', building_limit = MAX(building_limit, ?) WHERE id = ?`).bind(orgNr, wanted.size, orgId).run();
    await logActivity(env, {
      orgId,
      actor: { type: "system", name: "Plattformadministrator" },
      action: "org.created",
      entityType: "org",
      entityId: orgId,
      summary: `Satt opp som sameie med ${wanted.size} bygg fra matrikkelen`,
    });
  }

  const propertyId = await ensureSameieProperty(env, orgId, orgName, estateKey, cadastre, [...wanted.keys()].map((n) => address.get(n) ?? null));

  const result: SameieSetupBuilding[] = [];
  for (const [number, typed] of wanted) {
    const line = address.get(number)?.line ?? null;
    const bmn = typed ?? grantedBmn.get(number) ?? null;
    const existing = await first<{ id: string; boligmappa_number: string | null }>(
      env.DB,
      `SELECT id, boligmappa_number FROM buildings WHERE org_id = ? AND building_number = ? ORDER BY created_at LIMIT 1`,
      orgId,
      number,
    );
    const taken = bmn ? await first<{ id: string }>(env.DB, `SELECT id FROM buildings WHERE org_id = ? AND boligmappa_number = ?`, orgId, bmn) : null;
    if (existing) {
      if (bmn && !existing.boligmappa_number && !taken) {
        await env.DB.prepare(`UPDATE buildings SET boligmappa_number = ?, updated_at = ? WHERE id = ?`).bind(bmn, now(), existing.id).run();
      }
      result.push({ number, address: line, boligmappaNumber: existing.boligmappa_number ?? (taken ? null : bmn), status: "existing", note: null });
      continue;
    }
    try {
      await assertCanAddBuilding(env, orgId);
    } catch (err) {
      result.push({ number, address: line, boligmappaNumber: bmn, status: "skipped", note: err instanceof Error ? err.message : "Kvoten er nådd" });
      continue;
    }
    const id = newId("bld");
    const t = now();
    await insert(env.DB, "buildings", {
      id,
      org_id: orgId,
      property_id: propertyId,
      name: (line ?? `Bygg ${number}`).slice(0, 200),
      building_number: number,
      building_type: null,
      year_built: null,
      gross_area: null,
      description: null,
      ifc_guid: null,
      boligmappa_number: taken ? null : bmn,
      created_at: t,
      updated_at: t,
    }).run();
    result.push({ number, address: line, boligmappaNumber: taken ? null : bmn, status: "created", note: null });
  }

  const created = result.filter((b) => b.status === "created").length;
  if (created > 0 && existingOrg) {
    await logActivity(env, {
      orgId,
      actor: { type: "system", name: "Plattformadministrator" },
      action: "building.created",
      summary: `La inn ${created} bygg fra matrikkelen`,
    });
  }

  let boligmappa: SameieSetupResult["boligmappa"] = "off";
  if (boligmappaConfigured(env)) {
    const source = await first<{ org_nr: string }>(env.DB, `SELECT org_nr FROM bm_sources WHERE org_id = ?`, orgId);
    if (!source) {
      // Hentingen begynner med å tømme lista. Byggene kommer inn igjen fra tilgangslistene og eiendommen underveis.
      await connectBoligmappa(env, orgId, orgNr, { autoImport: true });
      await grantAgents(env, orgId, ["boligmappa"]);
      await startBoligmappaTransfer(env, orgId, IMPORT_ACTOR, ctx);
      boligmappa = "started";
    } else if (source.org_nr === orgNr) {
      const linked = result.filter((b) => b.boligmappaNumber).map((b) => ({ bmn: b.boligmappaNumber!, buildingNumber: b.number }));
      const added = (linked.length ? await addLaftBuildings(env, orgId, orgNr, linked) : 0) + ((await addGrantedBuildings(env, orgId, orgNr)) ?? 0);
      if (added > 0) await fetchAddedBuildings(env, orgId, IMPORT_ACTOR);
      boligmappa = "refreshed";
    }
  }

  return { orgId, name: orgName, created: !existingOrg, buildings: result, boligmappa };
}

/** Én eiendom per sameie. Den deler nøkkel med byggene fra tilgangslistene, så importen legger dem samme sted. */
async function ensureSameieProperty(
  env: Env,
  orgId: string,
  orgName: string,
  estateKey: string,
  cadastre: Cadastre | null,
  addresses: ({ line: string; postalCode: string | null; city: string | null } | null)[],
): Promise<string> {
  const byKey = await first<{ id: string }>(env.DB, `SELECT id FROM properties WHERE org_id = ? AND boligmappa_key = ?`, orgId, estateKey);
  if (byKey) return byKey.id;
  if (cadastre) {
    const byCadastre = await first<{ id: string; boligmappa_key: string | null }>(
      env.DB,
      `SELECT id, boligmappa_key FROM properties WHERE org_id = ? AND gnr = ? AND bnr = ? ORDER BY created_at LIMIT 1`,
      orgId,
      cadastre.gnr,
      cadastre.bnr,
    );
    if (byCadastre) {
      if (!byCadastre.boligmappa_key) await env.DB.prepare(`UPDATE properties SET boligmappa_key = ?, updated_at = ? WHERE id = ?`).bind(estateKey, now(), byCadastre.id).run();
      return byCadastre.id;
    }
  }
  const known = addresses.find((a) => a) ?? null;
  const single = addresses.length === 1 ? known : null;
  const id = newId("prp");
  const t = now();
  await insert(env.DB, "properties", {
    id,
    org_id: orgId,
    name: (cadastre?.label || single?.line || orgName).slice(0, 200),
    address: single?.line ?? null,
    postal_code: known?.postalCode ?? null,
    city: known?.city ?? null,
    municipality: null,
    gnr: cadastre?.gnr ?? null,
    bnr: cadastre?.bnr ?? null,
    description: cadastre ? `Matrikkel ${cadastre.text}` : null,
    boligmappa_key: estateKey,
    created_at: t,
    updated_at: t,
  }).run();
  return id;
}

// ─── Tilgangslistene ─────────────────────────────────────────────────────────

/**
 * Kjøres fra cron. Organisasjoner som er ferdig hentet får nye bygg fra tilgangslistene i boligmappa-ms,
 * f.eks. når Boligmappa har gitt et nytt sameie tilgang. Kunder som fikk hele lista ved overføringen, laster dem ned.
 */
export async function refreshGrantedBuildings(env: Env): Promise<number> {
  if (!boligmappaConfigured(env)) return 0;
  const t = now();
  const rows = await all<{ org_id: string; org_nr: string }>(
    env.DB,
    `SELECT s.org_id, s.org_nr FROM bm_sources s JOIN orgs o ON o.id = s.org_id
      WHERE o.suspended_at IS NULL AND s.status = 'ready' AND s.auto_import = 0
        AND (s.grants_checked_at IS NULL OR s.grants_checked_at < ?)
      ORDER BY s.grants_checked_at IS NOT NULL, s.grants_checked_at LIMIT ?`,
    t - GRANTS_TTL_MS,
    GRANTS_PER_TICK,
  );
  let started = 0;
  for (const row of rows) {
    // Stemples før kallet, så en treg boligmappa-ms ikke gir samme organisasjon hver gang
    await env.DB.prepare(`UPDATE bm_sources SET grants_checked_at = ? WHERE org_id = ?`).bind(t, row.org_id).run();
    try {
      const added = await addGrantedBuildings(env, row.org_id, row.org_nr);
      if (added && (await fetchAddedBuildings(env, row.org_id, IMPORT_ACTOR))) started += 1;
    } catch (err) {
      console.warn("Kunne ikke sjekke tilgangslistene", row.org_nr, err instanceof Error ? err.message : err);
    }
  }
  return started;
}
