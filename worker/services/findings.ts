import type { Env } from "../env";
import { all, first } from "../lib/db";
import { todayIso } from "../lib/util";
import type { Focus } from "../../shared/focus";
import type { DocumentKind, Findings } from "../../shared/types";

/** NS 3451 hovedgrupper. 7 (utendørs) regnes ikke som mangel. */
const SYSTEMS: Record<string, string> = {
  "2": "Bygning",
  "3": "VVS",
  "4": "Elkraft",
  "5": "Tele og automatisering",
  "6": "Andre installasjoner",
  "7": "Utendørs",
};
const EXPECTED = ["2", "3", "4", "5"];

/** Dokumenttypene som vises først i utdragene, etter hva organisasjonen bruker verktøyet til */
const HIGHLIGHT_KINDS: Record<Focus, DocumentKind[]> = {
  compliance: ["kontroll", "sertifikat", "rapport"],
  fdv: ["brukermanual", "fdv", "produktdatablad"],
  utleie: ["rapport", "kontroll", "fdv"],
  styre: ["rapport", "fdv", "kontroll"],
};

const READ = `org_id = ?1 AND status = 'ready' AND extracted LIKE '{%'`;

/** Det agentene fant i dokumentene. Bare SQL over det som alt er lest. */
export async function orgFindings(env: Env, orgId: string, focus: Focus): Promise<Findings> {
  const today = todayIso();
  const yearAhead = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const kinds = HIGHLIGHT_KINDS[focus];

  const [counts, extract, suppliers, systems, kindRows, highlights, register, sample] = await Promise.all([
    first<{ documents: number; read: number; waiting: number; buildings: number }>(
      env.DB,
      `SELECT (SELECT COUNT(*) FROM documents WHERE org_id = ?1) AS documents,
              (SELECT COUNT(*) FROM documents WHERE org_id = ?1 AND status = 'ready') AS read,
              (SELECT COUNT(*) FROM documents WHERE org_id = ?1 AND held_at IS NOT NULL AND status = 'stored') AS waiting,
              (SELECT COUNT(*) FROM buildings WHERE org_id = ?1) AS buildings`,
      orgId,
    ),
    first<{ components: number; suppliers: number; manufacturers: number; intervals: number; warranty_active: number; warranty_expiring: number }>(
      env.DB,
      `SELECT COUNT(DISTINCT lower(NULLIF(trim(json_extract(extracted, '$.component')), ''))) AS components,
              COUNT(DISTINCT lower(NULLIF(trim(json_extract(extracted, '$.supplier')), ''))) AS suppliers,
              COUNT(DISTINCT lower(NULLIF(trim(json_extract(extracted, '$.manufacturer')), ''))) AS manufacturers,
              SUM(json_extract(extracted, '$.service_interval_months') IS NOT NULL) AS intervals,
              SUM(json_extract(extracted, '$.warranty_until') >= ?2) AS warranty_active,
              SUM(json_extract(extracted, '$.warranty_until') >= ?2 AND json_extract(extracted, '$.warranty_until') <= ?3) AS warranty_expiring
       FROM documents WHERE ${READ}`,
      orgId,
      today,
      yearAhead,
    ),
    all<{ name: string; documents: number }>(
      env.DB,
      `SELECT MAX(trim(json_extract(extracted, '$.supplier'))) AS name, COUNT(*) AS documents
       FROM documents WHERE ${READ} AND COALESCE(trim(json_extract(extracted, '$.supplier')), '') != ''
       GROUP BY lower(trim(json_extract(extracted, '$.supplier'))) ORDER BY documents DESC LIMIT 6`,
      orgId,
    ),
    all<{ code: string; documents: number }>(
      env.DB,
      `SELECT substr(COALESCE(ns3451, json_extract(extracted, '$.ns3451')), 1, 1) AS code, COUNT(*) AS documents
       FROM documents WHERE org_id = ?1 AND COALESCE(ns3451, json_extract(extracted, '$.ns3451')) IS NOT NULL
       GROUP BY code ORDER BY code`,
      orgId,
    ),
    all<{ kind: DocumentKind; documents: number }>(env.DB, `SELECT kind, COUNT(*) AS documents FROM documents WHERE org_id = ?1 GROUP BY kind ORDER BY documents DESC`, orgId),
    all<{ document_id: string; title: string; summary: string; kind: DocumentKind; building_name: string | null }>(
      env.DB,
      `SELECT d.id AS document_id, d.title, d.summary, d.kind, b.name AS building_name
       FROM documents d LEFT JOIN buildings b ON b.id = d.building_id
       WHERE d.org_id = ?1 AND d.status = 'ready' AND length(COALESCE(d.summary, '')) > 60
         AND d.summary NOT LIKE '%ikke tilgjengelig%' AND d.summary NOT LIKE '%kan derfor ikke%'
       ORDER BY d.kind IN (${kinds.map((k) => `'${k}'`).join(", ")}) DESC,
                json_extract(d.extracted, '$.component') IS NOT NULL DESC, d.created_at DESC
       LIMIT 3`,
      orgId,
    ),
    first<{ overdue: number; soon: number; tasks: number }>(
      env.DB,
      `SELECT (SELECT COUNT(*) FROM components WHERE org_id = ?1 AND next_service_at IS NOT NULL AND next_service_at < ?2) AS overdue,
              (SELECT COUNT(*) FROM components WHERE org_id = ?1 AND next_service_at >= ?2 AND next_service_at <= ?3) AS soon,
              (SELECT COUNT(*) FROM tasks WHERE org_id = ?1 AND status IN ('open', 'in_progress')) AS tasks`,
      orgId,
      today,
      soon,
    ),
    first<{ building: string | null; component: string | null }>(
      env.DB,
      `SELECT (SELECT name FROM buildings WHERE org_id = ?1 ORDER BY created_at LIMIT 1) AS building,
              (SELECT trim(json_extract(extracted, '$.component')) FROM documents
                WHERE ${READ} AND COALESCE(trim(json_extract(extracted, '$.component')), '') != ''
                ORDER BY json_extract(extracted, '$.service_interval_months') IS NOT NULL DESC, length(json_extract(extracted, '$.component')) LIMIT 1) AS component`,
      orgId,
    ),
  ]);

  const read = counts?.read ?? 0;
  const waiting = counts?.waiting ?? 0;
  const components = extract?.components ?? 0;
  const supplierCount = extract?.suppliers ?? 0;
  const ratio = read >= 5 && waiting > 0 ? (read + waiting) / read : null;
  const present = new Set(systems.map((s) => s.code));

  return {
    documents: counts?.documents ?? 0,
    read,
    waiting,
    buildings: counts?.buildings ?? 0,
    components,
    suppliers,
    supplierCount,
    manufacturers: extract?.manufacturers ?? 0,
    serviceIntervals: extract?.intervals ?? 0,
    warranties: { active: extract?.warranty_active ?? 0, expiring: extract?.warranty_expiring ?? 0 },
    kinds: kindRows,
    systems: systems.filter((s) => SYSTEMS[s.code]).map((s) => ({ code: s.code, label: SYSTEMS[s.code]!, documents: s.documents })),
    missing: read >= 5 ? EXPECTED.filter((code) => !present.has(code)).map((code) => SYSTEMS[code]!) : [],
    highlights,
    // Leverandører går igjen i mange dokumenter, så de vokser saktere enn komponentene
    projection: ratio ? { components: Math.round(components * ratio), suppliers: Math.round(supplierCount * Math.sqrt(ratio)) } : null,
    serviceOverdue: register?.overdue ?? 0,
    serviceSoon: register?.soon ?? 0,
    openTasks: register?.tasks ?? 0,
    sample: { building: sample?.building ?? null, component: sample?.component ?? null, supplier: suppliers[0]?.name ?? null },
  };
}
