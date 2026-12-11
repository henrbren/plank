/**
 * Hybridsøk: fulltekst + semantisk søk.
 * Workers AI og Vectorize er byttet ut med falske utgaver som oppfører seg likt nok til å teste flyten.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../../worker/env";
import { backfillDocumentVectors, indexDocumentText } from "../../worker/lib/documents";
import { purgeVectors } from "../../worker/lib/vectors";
import { newId, now } from "../../worker/lib/util";
import type { SearchHit } from "../../shared/types";
import { call, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

// ─── Falsk embedding-modell: ord som betyr det samme, får samme retning ──────

const CONCEPTS: Record<string, string[]> = {
  vann: ["fukt", "lekkasje", "lekker", "vanninntrenging", "vannskade", "råte"],
  luft: ["ventilasjon", "ventilasjonsaggregat", "luftfilter", "filterbytte", "inneklima"],
  brann: ["brann", "brannalarm", "sprinkler", "røykvarsler", "brannslukker"],
  el: ["elektrisk", "sikringsskap", "kurs", "jordfeil"],
};
const DIM = 1024;

function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  const words = text.toLowerCase().split(/[^\p{L}]+/u);
  Object.values(CONCEPTS).forEach((list, c) => {
    for (const w of words) if (list.some((k) => w.startsWith(k))) v[c] = (v[c] ?? 0) + 1;
  });
  v[DIM - 1] = 0.05;
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

function fakeAi(opts: { fail?: boolean } = {}) {
  let calls = 0;
  return {
    calls: () => calls,
    ai: {
      run: async (_model: string, input: { text: string[] }) => {
        calls++;
        if (opts.fail) throw new Error("Workers AI er nede");
        return { shape: [input.text.length, DIM], data: input.text.map(fakeEmbedding) };
      },
    } as unknown as Ai,
  };
}

interface Stored {
  id: string;
  namespace?: string;
  values: number[];
  metadata?: Record<string, unknown>;
}

/** Vectorize i minnet. leaky: svarer med vektorer fra alle navnerom, som en feil i indeksen ville gjort. */
function fakeVectorize(opts: { leaky?: boolean } = {}) {
  const store = new Map<string, Stored>();
  const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);
  const index = {
    upsert: async (vectors: VectorizeVector[]) => {
      for (const v of vectors) store.set(v.id, { id: v.id, namespace: v.namespace, values: Array.from(v.values as number[]), metadata: v.metadata as Record<string, unknown> });
      return { mutationId: "m" };
    },
    deleteByIds: async (ids: string[]) => {
      for (const id of ids) store.delete(id);
      return { mutationId: "m" };
    },
    query: async (vector: number[], q: VectorizeQueryOptions) => {
      const matches = [...store.values()]
        .filter((s) => opts.leaky || s.namespace === q.namespace)
        .map((s) => ({ id: s.id, score: dot(vector, s.values), metadata: s.metadata, namespace: opts.leaky ? q.namespace : s.namespace }))
        .sort((a, b) => b.score - a.score)
        .slice(0, q.topK ?? 5);
      return { matches, count: matches.length };
    },
  };
  return { store, index: index as unknown as Vectorize };
}

function envWith(ai: Ai, vectorize: Vectorize): Env {
  return { ...testEnv, AI: ai, VECTORIZE: vectorize };
}

// ─── Data ────────────────────────────────────────────────────────────────────

let owner: TestUser;
let orgId: string;
let other: TestUser;
let otherOrg: string;

async function addDocument(env: Env, org: string, title: string, text: string, buildingId: string | null = null): Promise<string> {
  const id = newId("doc");
  const t = now();
  await testEnv.DB.prepare(
    `INSERT INTO documents (id, org_id, building_id, title, filename, mime, size, r2_key, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'text/plain', ?, ?, 'ready', ?, ?)`,
  )
    .bind(id, org, buildingId, title, `${id}.txt`, text.length, `orgs/${org}/documents/${id}`, t, t)
    .run();
  await indexDocumentText(env, { id, org_id: org, title }, text);
  return id;
}

async function search(user: TestUser, org: string, q: string, env?: Env): Promise<SearchHit[]> {
  const res = await call(user, `/api/orgs/${org}/documents/search?q=${encodeURIComponent(q)}`, { env });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as SearchHit[];
}

const WATER = "Tilstandsrapport tak. Det er påvist vanninntrenging ved takfoten på nordsiden, og råte i undertaket.";
const AIR = "Drifts- og vedlikeholdsinstruks for ventilasjonsaggregat. Luftfilter skiftes hver sjette måned.";

beforeAll(async () => {
  owner = await createUser();
  orgId = await createOrgFor(owner);
  other = await createUser();
  otherOrg = await createOrgFor(other);
});

describe("semantisk søk", () => {
  it("finner dokumenter på meningen, ikke bare ordene", async () => {
    const { ai } = fakeAi();
    const { index, store } = fakeVectorize();
    const env = envWith(ai, index);
    const water = await addDocument(env, orgId, "Tilstandsrapport tak 2025", WATER);
    await addDocument(env, orgId, "FDV ventilasjon", AIR);

    expect([...store.values()].every((v) => v.namespace === orgId)).toBe(true);
    const row = await testEnv.DB.prepare(`SELECT chunks, error FROM document_vectors WHERE document_id = ?`).bind(water).first<{ chunks: number; error: string | null }>();
    expect(row).toEqual({ chunks: 1, error: null });

    // «fukt» står ikke i dokumentet, så fulltekst alene finner det ikke
    expect(await search(owner, orgId, "fukt i taket")).toEqual([]);
    const hits = await search(owner, orgId, "fukt i taket", env);
    expect(hits[0]?.document_id).toBe(water);
    expect(hits[0]?.snippet).toContain("vanninntrenging");
    expect(hits.map((h) => h.document_id)).toHaveLength(1);
  });

  it("fletter treff på ord og mening, og ordtreff kommer med", async () => {
    const { ai } = fakeAi();
    const { index } = fakeVectorize();
    const env = envWith(ai, index);
    const filter = await addDocument(env, orgId, "Filterbytte rutine", "Rutine for filterbytte i aggregat. Bruk filterklasse ePM1.");
    const hits = await search(owner, orgId, "filterbytte", env);
    expect(hits.map((h) => h.document_id)).toContain(filter);
    expect(hits.find((h) => h.document_id === filter)?.snippet).toContain("«");
  });

  it("viser aldri dokumenter fra en annen organisasjon, selv om indeksen svarer med dem", async () => {
    const { ai } = fakeAi();
    const { index } = fakeVectorize({ leaky: true });
    const env = envWith(ai, index);
    const secret = await addDocument(env, otherOrg, "Hemmelig fuktrapport", "Lekkasje og vannskade i kjelleren hos naboen.");
    const hits = await search(owner, orgId, "vannskade", env);
    expect(hits.map((h) => h.document_id)).not.toContain(secret);
    expect(JSON.stringify(hits)).not.toContain("naboen");
  });

  it("respekterer begrenset tilgang til bygg", async () => {
    const { ai } = fakeAi();
    const { index } = fakeVectorize();
    const env = envWith(ai, index);
    const t = now();
    const [p1, p2, b1, b2] = [newId("prp"), newId("prp"), newId("bld"), newId("bld")];
    await testEnv.DB.batch([
      testEnv.DB.prepare(`INSERT INTO properties (id, org_id, name, created_at, updated_at) VALUES (?, ?, 'Eiendom 1', ?, ?), (?, ?, 'Eiendom 2', ?, ?)`).bind(p1, orgId, t, t, p2, orgId, t, t),
      testEnv.DB.prepare(`INSERT INTO buildings (id, org_id, property_id, name, created_at, updated_at) VALUES (?, ?, ?, 'Bygg 1', ?, ?), (?, ?, ?, 'Bygg 2', ?, ?)`).bind(
        b1,
        orgId,
        p1,
        t,
        t,
        b2,
        orgId,
        p2,
        t,
        t,
      ),
    ]);
    const inside = await addDocument(env, orgId, "Brannalarm bygg 1", "Kontroll av brannalarm og røykvarsler.", b1);
    const outside = await addDocument(env, orgId, "Brannalarm bygg 2", "Kontroll av sprinkler og brannslukker.", b2);
    const limited = await createUser();
    await testEnv.DB.batch([
      testEnv.DB.prepare(`INSERT INTO memberships (org_id, user_id, role, can_edit, scope, created_at) VALUES (?, ?, 'member', 1, 'limited', ?)`).bind(orgId, limited.id, t),
      testEnv.DB.prepare(`INSERT INTO membership_scope (org_id, user_id, entity_type, entity_id) VALUES (?, ?, 'property', ?)`).bind(orgId, limited.id, p1),
    ]);
    const ids = (await search(limited, orgId, "brannsikkerhet", env)).map((h) => h.document_id);
    expect(ids).toContain(inside);
    expect(ids).not.toContain(outside);
  });

  it("faller tilbake til fulltekst når Workers AI feiler", async () => {
    const { ai } = fakeAi({ fail: true });
    const { index } = fakeVectorize();
    const env = envWith(ai, index);
    const doc = await addDocument({ ...env, AI: fakeAi().ai }, orgId, "Sikringsskap", "Sikringsskap med jordfeilbryter i kjelleren.");
    const hits = await search(owner, orgId, "sikringsskap", env);
    expect(hits.map((h) => h.document_id)).toContain(doc);
  });

  it("lagrer feilen og indekserer ikke halvveis når Workers AI feiler", async () => {
    const { ai } = fakeAi({ fail: true });
    const { index, store } = fakeVectorize();
    const doc = await addDocument(envWith(ai, index), orgId, "Kurs 3", "Elektrisk kurs 3 løser ut.");
    expect(store.size).toBe(0);
    const row = await testEnv.DB.prepare(`SELECT chunks, error FROM document_vectors WHERE document_id = ?`).bind(doc).first<{ chunks: number; error: string | null }>();
    expect(row?.chunks).toBe(0);
    expect(row?.error).toMatch(/nede/);
  });
});

describe("vedlikehold av indeksen", () => {
  it("indekserer dokumenter som fantes før semantisk søk", async () => {
    const { ai } = fakeAi();
    const { index, store } = fakeVectorize();
    const doc = await addDocument(testEnv, orgId, "Gammel rapport", "Fukt i kjelleren etter flom.");
    expect(await testEnv.DB.prepare(`SELECT 1 FROM document_vectors WHERE document_id = ?`).bind(doc).first()).toBeNull();
    await backfillDocumentVectors(envWith(ai, index), 10_000);
    expect([...store.keys()]).toContain(`${doc}:0`);
    const row = await testEnv.DB.prepare(`SELECT chunks FROM document_vectors WHERE document_id = ?`).bind(doc).first<{ chunks: number }>();
    expect(row?.chunks).toBe(1);
  });

  it("sletter vektorene når dokumentet slettes", async () => {
    const { ai } = fakeAi();
    const { index, store } = fakeVectorize();
    const env = envWith(ai, index);
    const doc = await addDocument(env, orgId, "Skal slettes", "Lekkasje under vasken.");
    expect(store.has(`${doc}:0`)).toBe(true);
    const res = await call(owner, `/api/orgs/${orgId}/documents/${doc}`, { method: "DELETE", env });
    expect(res.status).toBe(200);
    expect(await testEnv.DB.prepare(`SELECT 1 FROM document_vectors WHERE document_id = ?`).bind(doc).first()).toBeNull();
    await purgeVectors(env, 5_000);
    expect(store.has(`${doc}:0`)).toBe(false);
    expect(await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM vector_purges WHERE document_id = ?`).bind(doc).first<{ n: number }>()).toEqual({ n: 0 });
  });

  it("fjerner overflødige vektorer når et dokument blir kortere", async () => {
    const { ai } = fakeAi();
    const { index, store } = fakeVectorize();
    const env = envWith(ai, index);
    const long = Array.from({ length: 6 }, (_, i) => `Avsnitt ${i} om ventilasjon. ${"Luftfilter og inneklima. ".repeat(60)}`).join("\n\n");
    const doc = await addDocument(env, orgId, "Lang instruks", long);
    const before = [...store.keys()].filter((k) => k.startsWith(`${doc}:`)).length;
    expect(before).toBeGreaterThan(1);
    await indexDocumentText(env, { id: doc, org_id: orgId, title: "Lang instruks" }, "Kort tekst om ventilasjon.");
    expect([...store.keys()].filter((k) => k.startsWith(`${doc}:`))).toEqual([`${doc}:0`]);
  });
});
