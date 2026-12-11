/**
 * Dataskille mellom organisasjoner.
 *
 * Mallory er eier av sin egen organisasjon (A) og prøver å nå dataene til en annen organisasjon (B)
 * på to måter: via B sin adresse, og ved å bruke B sine id-er under A sin adresse. Det andre er den
 * vanligste feilen: en spørring som slår opp på id uten å sjekke org_id.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { newId, now } from "../../worker/lib/util";
import { call, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

let victim: TestUser;
let mallory: TestUser;
let orgA: string;
let orgB: string;
const ids: Record<string, string> = {};

async function firstId(table: string, orgId: string): Promise<string | null> {
  const row = await testEnv.DB.prepare(`SELECT id FROM ${table} WHERE org_id = ? LIMIT 1`).bind(orgId).first<{ id: string }>();
  return row?.id ?? null;
}

async function snapshot(table: string, id: string): Promise<string | null> {
  // Saker i utleiepulten regnes ut fra leieforholdene og har ingen egen tabell
  if (table === "desk_cases") {
    const { results } = await testEnv.DB.prepare(`SELECT * FROM leases WHERE org_id = ? ORDER BY id`).bind(orgB).all();
    return JSON.stringify(results);
  }
  const row = await testEnv.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
  return row ? JSON.stringify(row) : null;
}

/** Rader demodataene ikke lager. Bare kolonnene som må ha verdi. */
async function seedExtras(orgId: string, ownerId: string) {
  const t = now();
  const db = testEnv.DB;
  const building = (await firstId("buildings", orgId))!;
  const agent = (await firstId("agents", orgId))!;
  const document = (await firstId("documents", orgId))!;
  const x = {
    part: newId("prt"),
    tag: newId("tag"),
    conv: newId("cnv"),
    unit: newId("unt"),
    lease: newId("lse"),
    qr: newId("qr"),
    domain: newId("dom"),
  };
  await db.batch([
    db.prepare(`INSERT INTO building_parts (id, org_id, building_id, kind, name, created_at, updated_at) VALUES (?, ?, ?, 'Oppgang', 'Oppgang A', ?, ?)`).bind(x.part, orgId, building, t, t),
    db.prepare(`INSERT INTO document_tags (id, org_id, name, created_at, updated_at) VALUES (?, ?, 'Hemmelig mappe', ?, ?)`).bind(x.tag, orgId, t, t),
    db.prepare(`INSERT INTO document_tag_links (document_id, tag_id, org_id, created_at) VALUES (?, ?, ?, ?)`).bind(document, x.tag, orgId, t),
    db.prepare(`INSERT INTO conversations (id, org_id, agent_id, user_id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, 'Hemmelig samtale', 'claude-sonnet-5-5', ?, ?)`).bind(x.conv, orgId, agent, ownerId, t, t),
    db.prepare(`INSERT INTO lease_units (id, org_id, name, kind, status, created_at, updated_at) VALUES (?, ?, 'Leilighet 1', 'bolig', 'occupied', ?, ?)`).bind(x.unit, orgId, t, t),
    db.prepare(`INSERT INTO leases (id, org_id, unit_id, kind, tenant_name, stage, created_at, updated_at) VALUES (?, ?, ?, 'bolig', 'Ola Leietaker', 'active', ?, ?)`).bind(x.lease, orgId, x.unit, t, t),
    db.prepare(`INSERT INTO qr_codes (id, org_id, code, target_type, target_id, created_at, updated_at) VALUES (?, ?, ?, 'building', ?, ?, ?)`).bind(x.qr, orgId, newId("c"), building, t, t),
    db.prepare(`INSERT INTO org_domains (id, org_id, domain, verify_token, created_at, updated_at) VALUES (?, ?, 'offer.test', 'tok', ?, ?)`).bind(x.domain, orgId, t, t),
  ]);
  return x;
}

beforeAll(async () => {
  victim = await createUser("eier@offer.test");
  mallory = await createUser("mallory@angriper.test");
  orgB = await createOrgFor(victim, { demo: true, name: "Offeret AS" });
  orgA = await createOrgFor(mallory, { demo: true, name: "Angriperen AS" });
  const extra = await seedExtras(orgB, victim.id);
  for (const table of ["properties", "buildings", "floors", "rooms", "components", "tasks", "documents", "artifacts", "agents"]) {
    const id = await firstId(table, orgB);
    if (!id) throw new Error(`Demodataene mangler ${table}`);
    ids[table] = id;
  }
  Object.assign(ids, {
    building_parts: extra.part,
    document_tags: extra.tag,
    conversations: extra.conv,
    lease_units: extra.unit,
    leases: extra.lease,
    qr_codes: extra.qr,
    org_domains: extra.domain,
  });
  const seeded = await call(victim, `/api/orgs/${orgB}/desk/seed`, { method: "POST", body: {} });
  const desk = (await seeded.json()) as { rows: { id: string }[] };
  if (!desk.rows?.length) throw new Error("Utleieeksempelet ga ingen saker");
  ids.desk_cases = desk.rows[0]!.id;
});

interface Case {
  table: string;
  method: "GET" | "PATCH" | "DELETE" | "POST";
  path: string;
  body?: unknown;
}

const HACK = "Endret av angriper";

// Alle endepunkter under /api/orgs/:orgId som tar en id. Kommer det nye, skal de inn her.
const CASES: Case[] = [
  { table: "properties", method: "GET", path: "/portfolio/properties/:id" },
  { table: "properties", method: "GET", path: "/portfolio/properties/:id/image" },
  { table: "properties", method: "PATCH", path: "/portfolio/properties/:id", body: { name: HACK } },
  { table: "buildings", method: "GET", path: "/portfolio/buildings/:id" },
  { table: "buildings", method: "GET", path: "/portfolio/buildings/:id/image" },
  { table: "buildings", method: "PATCH", path: "/portfolio/buildings/:id", body: { name: HACK } },
  { table: "buildings", method: "GET", path: "/desk/buildings/:id" },
  { table: "buildings", method: "POST", path: "/portfolio/buildings/:id/share-parts", body: {} },
  { table: "building_parts", method: "GET", path: "/portfolio/parts/:id" },
  { table: "building_parts", method: "GET", path: "/portfolio/parts/:id/folder" },
  { table: "building_parts", method: "PATCH", path: "/portfolio/parts/:id", body: { name: HACK } },
  { table: "building_parts", method: "POST", path: "/portfolio/parts/:id/share", body: {} },
  { table: "floors", method: "GET", path: "/portfolio/floors/:id" },
  { table: "floors", method: "PATCH", path: "/portfolio/floors/:id", body: { name: HACK } },
  { table: "rooms", method: "GET", path: "/portfolio/rooms/:id" },
  { table: "rooms", method: "PATCH", path: "/portfolio/rooms/:id", body: { name: HACK } },
  { table: "components", method: "GET", path: "/components/:id" },
  { table: "components", method: "PATCH", path: "/components/:id", body: { name: HACK } },
  { table: "components", method: "DELETE", path: "/components/:id" },
  { table: "tasks", method: "GET", path: "/tasks/:id" },
  { table: "tasks", method: "PATCH", path: "/tasks/:id", body: { title: HACK } },
  { table: "tasks", method: "DELETE", path: "/tasks/:id" },
  { table: "documents", method: "GET", path: "/documents/:id" },
  { table: "documents", method: "GET", path: "/documents/:id/text" },
  { table: "documents", method: "GET", path: "/ifc/summary/:id" },
  { table: "documents", method: "PATCH", path: "/documents/:id", body: { title: HACK } },
  { table: "documents", method: "POST", path: "/documents/:id/share", body: {} },
  { table: "documents", method: "POST", path: "/documents/:id/reprocess", body: {} },
  { table: "documents", method: "DELETE", path: "/documents/:id" },
  { table: "document_tags", method: "GET", path: "/document-tags/:id" },
  { table: "document_tags", method: "PATCH", path: "/document-tags/:id", body: { name: HACK } },
  { table: "document_tags", method: "DELETE", path: "/document-tags/:id" },
  { table: "artifacts", method: "GET", path: "/artifacts/:id" },
  { table: "artifacts", method: "GET", path: "/artifacts/:id/html" },
  { table: "artifacts", method: "PATCH", path: "/artifacts/:id", body: { title: HACK } },
  { table: "artifacts", method: "POST", path: "/artifacts/:id/versions", body: { html: `<p>${HACK}</p>` } },
  { table: "artifacts", method: "POST", path: "/artifacts/:id/restore", body: { version: 1 } },
  { table: "artifacts", method: "DELETE", path: "/artifacts/:id" },
  { table: "agents", method: "GET", path: "/agents/:id" },
  { table: "agents", method: "PATCH", path: "/agents/:id", body: { name: HACK } },
  { table: "agents", method: "DELETE", path: "/agents/:id" },
  { table: "conversations", method: "GET", path: "/conversations/:id" },
  { table: "conversations", method: "PATCH", path: "/conversations/:id", body: { title: HACK } },
  { table: "conversations", method: "DELETE", path: "/conversations/:id" },
  { table: "conversations", method: "POST", path: "/conversations/:id/messages", body: { content: HACK } },
  { table: "lease_units", method: "GET", path: "/desk/units/:id" },
  { table: "lease_units", method: "PATCH", path: "/desk/units/:id", body: { unit_name: HACK } },
  { table: "lease_units", method: "DELETE", path: "/desk/units/:id" },
  { table: "leases", method: "GET", path: "/desk/leases/:id" },
  { table: "desk_cases", method: "GET", path: "/desk/cases/:id" },
  { table: "leases", method: "PATCH", path: "/desk/leases/:id", body: { tenant_name: HACK } },
  { table: "desk_cases", method: "PATCH", path: "/desk/cases/:id", body: { tenant_name: HACK } },
  { table: "desk_cases", method: "POST", path: "/desk/cases/:id", body: {} },
  { table: "leases", method: "DELETE", path: "/desk/leases/:id" },
  { table: "desk_cases", method: "DELETE", path: "/desk/cases/:id" },
  { table: "qr_codes", method: "PATCH", path: "/qr/:id", body: { share_mode: "link" } },
  { table: "qr_codes", method: "DELETE", path: "/qr/:id" },
  { table: "org_domains", method: "PATCH", path: "/domains/:id", body: { join_mode: "auto" } },
  { table: "org_domains", method: "POST", path: "/domains/:id/verify", body: {} },
  { table: "org_domains", method: "DELETE", path: "/domains/:id" },
];

const DENIED = [400, 403, 404, 409, 422];

describe("bruk av andres id-er under egen organisasjon", () => {
  it.each(CASES.map((c) => [`${c.method} ${c.path} (${c.table})`, c] as const))("%s", async (_name, c) => {
    const id = ids[c.table]!;
    const before = await snapshot(c.table, id);
    const res = await call(mallory, `/api/orgs/${orgA}${c.path.replace(":id", id)}`, { method: c.method, body: c.body });
    const text = await res.text();
    expect(text, "stien finnes ikke – testen tester ingenting").not.toContain("Ukjent API-endepunkt");
    expect(DENIED, `${c.method} ${c.path} svarte ${res.status}: ${text.slice(0, 200)}`).toContain(res.status);
    expect(text).not.toContain("Offeret AS");
    expect(text).not.toContain("Hemmelig");
    expect(await snapshot(c.table, id), "raden i den andre organisasjonen ble endret").toBe(before);
  });
});

describe("kontroll: eieren når egne data", () => {
  // Uten denne kunne testene over bestått fordi stiene eller id-ene er feil
  const OWN = CASES.filter((c) => c.method === "GET" && !c.path.endsWith("/image") && !c.path.startsWith("/ifc/"));
  it.each(OWN.map((c) => [`GET ${c.path}`, c] as const))("%s gir 200", async (_name, c) => {
    const res = await call(victim, `/api/orgs/${orgB}${c.path.replace(":id", ids[c.table]!)}`);
    expect(res.status, await res.clone().text()).toBe(200);
  });
});

describe("andres organisasjon direkte", () => {
  const LISTS = [
    "/overview",
    "/members",
    "/activity",
    "/billing",
    "/portfolio/tree",
    "/portfolio/properties",
    "/documents",
    "/documents/search?q=ventilasjon",
    "/search?q=ventilasjon",
    "/document-tags",
    "/components",
    "/tasks",
    "/artifacts",
    "/agents",
    "/conversations",
    "/ifc/models",
    "/ifc/elements",
    "/desk",
    "/qr",
    "/domains",
  ];
  it.each(LISTS)("GET %s gir 403", async (path) => {
    const res = await call(mallory, `/api/orgs/${orgB}${path}`);
    expect(res.status).toBe(403);
  });

  it.each(CASES.filter((c) => c.method !== "GET").map((c) => [`${c.method} ${c.path}`, c] as const))("%s gir 403", async (_name, c) => {
    const id = ids[c.table]!;
    const before = await snapshot(c.table, id);
    const res = await call(mallory, `/api/orgs/${orgB}${c.path.replace(":id", id)}`, { method: c.method, body: c.body });
    expect(res.status).toBe(403);
    expect(await snapshot(c.table, id)).toBe(before);
  });

  it("kan ikke endre eller fjerne medlemmer i andres organisasjon", async () => {
    for (const org of [orgA, orgB]) {
      const patch = await call(mallory, `/api/orgs/${org}/members/${victim.id}`, { method: "PATCH", body: { role: "member" } });
      expect(DENIED).toContain(patch.status);
      const del = await call(mallory, `/api/orgs/${org}/members/${victim.id}`, { method: "DELETE" });
      expect(DENIED).toContain(del.status);
    }
    const m = await testEnv.DB.prepare(`SELECT role FROM memberships WHERE org_id = ? AND user_id = ?`).bind(orgB, victim.id).first<{ role: string }>();
    expect(m?.role).toBe("owner");
  });
});

describe("koblinger til andres data når noe opprettes", () => {
  it("oppgave kan ikke knyttes til andres bygg", async () => {
    const res = await call(mallory, `/api/orgs/${orgA}/tasks`, { method: "POST", body: { title: "Snik", building_id: ids.buildings } });
    if (res.status < 300) {
      const t = (await res.json()) as { building_id: string | null };
      expect(t.building_id).not.toBe(ids.buildings);
    } else expect(DENIED).toContain(res.status);
  });

  it("komponent kan ikke knyttes til andres bygg", async () => {
    const res = await call(mallory, `/api/orgs/${orgA}/components`, { method: "POST", body: { name: "Snik", building_id: ids.buildings } });
    if (res.status < 300) {
      const comp = (await res.json()) as { building_id: string | null };
      expect(comp.building_id).not.toBe(ids.buildings);
    } else expect(DENIED).toContain(res.status);
  });

  it("andres dokumenter kan ikke legges i egen mappe", async () => {
    const tag = await call(mallory, `/api/orgs/${orgA}/document-tags`, { method: "POST", body: { name: "Min mappe" } });
    expect(tag.status).toBeLessThan(300);
    const { id } = (await tag.json()) as { id: string };
    await call(mallory, `/api/orgs/${orgA}/document-tags/${id}/documents`, { method: "POST", body: { document_ids: [ids.documents] } });
    const linked = await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM document_tag_links WHERE tag_id = ? AND document_id = ?`).bind(id, ids.documents).first<{ n: number }>();
    expect(linked?.n).toBe(0);
  });

  it("oppgaveliste filtrert på andres bygg er tom", async () => {
    const res = await call(mallory, `/api/orgs/${orgA}/tasks?building_id=${ids.buildings}&status=all`);
    const text = await res.text();
    expect(text).not.toContain("Offeret AS");
    if (res.status === 200) expect(JSON.parse(text)).toEqual([]);
  });
});
