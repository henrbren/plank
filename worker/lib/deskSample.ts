import type { Env } from "../env";
import { all } from "./db";
import { DEMO_PROPERTY_NAMES } from "./demo";
import { deleteDocument } from "../services/documents";

/** Navn fra utleieeksempelet, så eldre rader uten sample-flagg også kan fjernes. */
const UNIT_KEYS = new Set([
  "2. etasje nord|Sagbruksveien 4",
  "3. etasje|Sagbruksveien 4",
  "Butikk 1. etasje|Sagbruksveien 4",
  "2. etasje sør|Sagbruksveien 4",
  "Kontorfløy vest|Sagbruksveien 4",
  "Hjørnelokalet|Sagbruksveien 4",
  "Møteromfløyen|Sagbruksveien 4",
  "Arkiv kjeller|Sagbruksveien 4",
  "1. etasje helse|Sagbruksveien 4",
  "Hall A|Sagbruksveien 4",
  "Hall B|Sagbruksveien 4",
  "H0301|Elvebakken 10",
  "H0204|Elvebakken 10",
  "H0402|Elvebakken 10",
  "H0102|Elvebakken 10",
  "H0101|Elvebakken 10",
  "H0302|Elvebakken 10",
  "H0201|Elvebakken 10",
  "H0401|Elvebakken 10",
]);

const TENANTS = new Set([
  "Kontorpartner AS",
  "Regnskapshuset Øst AS",
  "Atelier Søm AS",
  "Nordlys Regnskap AS",
  "Advokatfellesskapet Borg",
  "Pop-up Studio AS",
  "Studio Nord AS",
  "Byrået Linje AS",
  "Helsepartnere AS",
  "Fjordfrakt AS",
  "Kari Nilsen",
  "Ahmed Hassan",
  "Lene Berg",
  "Marte Solberg",
  "Jonas Viken",
  "Per Olsen",
  "Ola Pedersen",
  "Mariam Reza",
  "Eva Holm",
]);

const NEEDS = new Set(["Tilgjengelig 2-rom", "4 rom", "2 rom"]);

export interface SampleUnit {
  id: string;
  name: string;
  address: string | null;
  sample: number;
}

export interface SampleLease {
  id: string;
  unit_id: string | null;
  tenant_name: string;
  need: string | null;
  sample: number;
}

export function pickSampleIds(units: SampleUnit[], leases: SampleLease[]): { leaseIds: string[]; unitIds: string[] } {
  const demoUnits = new Set(units.filter((u) => u.sample === 1 || UNIT_KEYS.has(`${u.name}|${u.address ?? ""}`)).map((u) => u.id));
  const leaseIds = leases
    .filter((l) => {
      if (l.sample === 1) return true;
      if (!TENANTS.has(l.tenant_name)) return false;
      if (l.unit_id && demoUnits.has(l.unit_id)) return true;
      return !l.unit_id && !!l.need && NEEDS.has(l.need);
    })
    .map((l) => l.id);
  const demoLeases = new Set(leaseIds);
  const kept = new Set(leases.filter((l) => l.unit_id && !demoLeases.has(l.id)).map((l) => l.unit_id as string));
  const unitIds = [...demoUnits].filter((id) => !kept.has(id));
  return { leaseIds, unitIds };
}

async function ids(env: Env, orgId: string) {
  const units = await all<SampleUnit>(env.DB, `SELECT id, name, address, sample FROM lease_units WHERE org_id = ?`, orgId);
  const leases = await all<SampleLease>(env.DB, `SELECT id, unit_id, tenant_name, need, sample FROM leases WHERE org_id = ?`, orgId);
  const marks = DEMO_PROPERTY_NAMES.map(() => "?").join(", ");
  const properties = await all<{ id: string }>(
    env.DB,
    `SELECT id FROM properties WHERE org_id = ? AND name IN (${marks})`,
    orgId,
    ...DEMO_PROPERTY_NAMES,
  );
  return { ...pickSampleIds(units, leases), propertyIds: properties.map((p) => p.id) };
}

export async function deskHasSample(env: Env, orgId: string): Promise<boolean> {
  const found = await ids(env, orgId);
  return found.leaseIds.length > 0 || found.unitIds.length > 0 || found.propertyIds.length > 0;
}

export async function clearDeskSample(env: Env, orgId: string): Promise<{ removed: boolean; leases: number; units: number; properties: number }> {
  const found = await ids(env, orgId);
  const { leaseIds, unitIds, propertyIds } = found;
  const stmts: D1PreparedStatement[] = [];
  const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");
  if (leaseIds.length || unitIds.length) {
    const where: string[] = [];
    const params: string[] = [orgId];
    if (leaseIds.length) {
      where.push(`lease_id IN (${marks(leaseIds.length)})`);
      params.push(...leaseIds);
    }
    if (unitIds.length) {
      where.push(`unit_id IN (${marks(unitIds.length)})`);
      params.push(...unitIds);
    }
    stmts.push(env.DB.prepare(`DELETE FROM lease_letters WHERE org_id = ? AND (${where.join(" OR ")})`).bind(...params));
  }
  if (leaseIds.length) stmts.push(env.DB.prepare(`DELETE FROM leases WHERE org_id = ? AND id IN (${marks(leaseIds.length)})`).bind(orgId, ...leaseIds));
  if (unitIds.length) stmts.push(env.DB.prepare(`DELETE FROM lease_units WHERE org_id = ? AND id IN (${marks(unitIds.length)})`).bind(orgId, ...unitIds));
  if (stmts.length) await env.DB.batch(stmts);

  if (propertyIds.length) {
    const docs = await all<{ id: string }>(
      env.DB,
      `SELECT id FROM documents WHERE org_id = ? AND property_id IN (${marks(propertyIds.length)})`,
      orgId,
      ...propertyIds,
    );
    for (const doc of docs) await deleteDocument(env, orgId, doc.id);
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM artifacts WHERE org_id = ? AND property_id IN (${marks(propertyIds.length)})`).bind(orgId, ...propertyIds),
      env.DB.prepare(`DELETE FROM properties WHERE org_id = ? AND id IN (${marks(propertyIds.length)})`).bind(orgId, ...propertyIds),
    ]);
  }

  return {
    removed: leaseIds.length + unitIds.length + propertyIds.length > 0,
    leases: leaseIds.length,
    units: unitIds.length,
    properties: propertyIds.length,
  };
}
