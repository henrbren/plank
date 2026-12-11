/**
 * Hastighet. D1 tar betalt og bruker tid per spørring, så det som gjør en side treg hos store kunder,
 * er spørringer som gjentas per rad. Testene måler antall spørringer, ikke millisekunder, så de er stabile.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { newId, now } from "../../worker/lib/util";
import { call, countingEnv, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

let owner: TestUser;
let orgId: string;

const PAGES = [
  "/overview",
  "/portfolio/tree",
  "/portfolio/properties",
  "/documents",
  "/document-tags",
  "/tasks?status=all",
  "/components",
  "/artifacts",
  "/agents",
  "/activity",
  "/search?q=ventilasjon",
  "/members",
];

async function queries(path: string): Promise<number> {
  const counter = countingEnv();
  const res = await call(owner, `/api/orgs/${orgId}${path}`, { env: counter.env });
  expect(res.status, `${path}: ${await res.clone().text()}`).toBe(200);
  return counter.count();
}

/** Flere bygg, rom, komponenter, oppgaver og dokumenter, så en spørring per rad synes */
async function grow(n: number) {
  const t = now();
  const db = testEnv.DB;
  const property = (await db.prepare(`SELECT id FROM properties WHERE org_id = ? LIMIT 1`).bind(orgId).first<{ id: string }>())!.id;
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < n; i++) {
    const b = newId("bld");
    const f = newId("flr");
    stmts.push(
      db.prepare(`INSERT INTO buildings (id, org_id, property_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(b, orgId, property, `Bygg ${i}`, t, t),
      db.prepare(`INSERT INTO floors (id, org_id, building_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(f, orgId, b, `${i}. etasje`, t, t),
      db.prepare(`INSERT INTO rooms (id, org_id, floor_id, building_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(newId("rom"), orgId, f, b, `Rom ${i}`, t, t),
      db.prepare(`INSERT INTO components (id, org_id, building_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(newId("cmp"), orgId, b, `Aggregat ${i}`, t, t),
      db.prepare(`INSERT INTO tasks (id, org_id, building_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(newId("tsk"), orgId, b, `Oppgave ${i}`, t, t),
      db.prepare(`INSERT INTO documents (id, org_id, building_id, title, filename, mime, size, r2_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'application/pdf', 1, ?, ?, ?)`).bind(
        newId("doc"),
        orgId,
        b,
        `Ventilasjon ${i}`,
        `v${i}.pdf`,
        `test/${i}`,
        t,
        t,
      ),
    );
  }
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
}

beforeAll(async () => {
  owner = await createUser();
  orgId = await createOrgFor(owner, { demo: true });
});

describe("antall spørringer vokser ikke med antall rader", () => {
  const small: Record<string, number> = {};

  it("måler med demodata", async () => {
    for (const p of PAGES) small[p] = await queries(p);
  });

  it.each(PAGES)("%s", async (path) => {
    if (path === PAGES[0]) await grow(40);
    const large = await queries(path);
    // Litt slingringsmonn for spørringer som bare kjøres når noe finnes (f.eks. første bygg med tegning)
    expect(large, `${path}: ${small[path]} spørringer med demodata, ${large} med 40 bygg til`).toBeLessThanOrEqual(small[path]! + 3);
  });
});

describe("tak per side", () => {
  // Litt over tallene i desember 2026 (20, 7, 3, 3, 3, 10). Tre av spørringene er økt, medlemskap og tilgang.
  // Går en side over, er det sannsynligvis en ny spørring i en løkke. Øk bare grensen når spørringen er nødvendig.
  const BUDGET: Record<string, number> = {
    "/overview": 24,
    "/portfolio/tree": 9,
    "/documents": 5,
    "/tasks?status=all": 5,
    "/components": 5,
    "/search?q=ventilasjon": 14,
  };
  it.each(Object.entries(BUDGET))("%s holder seg under %i spørringer", async (path, max) => {
    expect(await queries(path)).toBeLessThanOrEqual(max);
  });
});

describe("indekser", () => {
  it("alle tabeller med org_id har en indeks som starter med org_id", async () => {
    const db = testEnv.DB;
    const { results: tables } = await db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' AND sql NOT LIKE '%VIRTUAL TABLE%'`)
      .all<{ name: string }>();
    const missing: string[] = [];
    for (const { name } of tables) {
      const { results: cols } = await db.prepare(`SELECT name FROM pragma_table_info(?)`).bind(name).all<{ name: string }>();
      if (!cols.some((c) => c.name === "org_id")) continue;
      const { results: idx } = await db
        .prepare(`SELECT il.name FROM pragma_index_list(?) il JOIN pragma_index_info(il.name) ii WHERE ii.seqno = 0 AND ii.name = 'org_id'`)
        .bind(name)
        .all<{ name: string }>();
      if (idx.length === 0) missing.push(name);
    }
    expect(missing, `Tabeller uten indeks på org_id: ${missing.join(", ")}`).toEqual(KNOWN_WITHOUT_ORG_INDEX);
  });
});

// Tabeller som slås opp på en annen nøkkel først (f.eks. dokument eller bygg), og derfor ikke trenger det.
// Legg ikke til nye her uten å sjekke at spørringene mot tabellen ikke filtrerer på org_id alene.
const KNOWN_WITHOUT_ORG_INDEX: string[] = [
  // Slås opp på id, agent_id eller started_at
  "agent_runs",
  // Slås opp på org_nr, e-post eller status. org_id settes først når organisasjonen er laget.
  "access_requests",
  // Flyttekø i admin, slås opp på status
  "legacy_customers",
];
