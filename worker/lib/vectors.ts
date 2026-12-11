/**
 * Semantisk søk i dokumenter med Workers AI (embeddings) og Vectorize.
 *
 * Hver tekstbit (samme oppdeling som fulltekstindeksen) får en vektor med id «dokument:bit» i organisasjonens
 * navnerom. Et kort utdrag av biten ligger i metadata og vises som utdrag i søket.
 * Vectorize foreslår bare kandidater. Tilgangen sjekkes alltid i D1 (se searchDocuments).
 */
import type { Env } from "../env";
import { all, first } from "./db";
import { now } from "./util";

/** Flerspråklig modell som forstår norsk. 1024 dimensjoner, cosinus. */
export const EMBED_MODEL = "@cf/baai/bge-m3";
export const EMBED_DIMENSIONS = 1024;

/** Store dokumenter får vektorer for de første bitene. Fulltekstsøket dekker resten. */
const MAX_CHUNKS = 200;
const EMBED_BATCH = 50;
const UPSERT_BATCH = 500;
const MAX_EMBED_CHARS = 2000;
const SNIPPET_CHARS = 600;
/** Søket venter ikke lenger enn dette på AI og Vectorize. Da brukes bare fulltekst. */
const QUERY_TIMEOUT_MS = 2500;
/** Under denne likheten regnes treffet som støy */
export const MIN_SCORE = 0.42;

export function vectorsEnabled(env: Env): env is Env & { AI: Ai; VECTORIZE: Vectorize } {
  return Boolean(env.AI && env.VECTORIZE);
}

export const vectorId = (documentId: string, chunk: number) => `${documentId}:${chunk}`;

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} brukte over ${ms} ms`)), ms)))]).finally(() =>
    clearTimeout(timer),
  );
}

async function embed(env: Env & { AI: Ai }, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH).map((t) => t.slice(0, MAX_EMBED_CHARS));
    const res = (await env.AI.run(EMBED_MODEL, { text: batch })) as { data?: number[][] };
    if (!res.data || res.data.length !== batch.length) throw new Error("Workers AI ga ikke én vektor per tekstbit");
    out.push(...res.data);
  }
  return out;
}

/**
 * Lager vektorer for tekstbitene i ett dokument og erstatter de gamle. Kaster ikke: feil lagres i document_vectors
 * og prøves igjen av cron. Returnerer antall vektorer.
 */
export async function indexDocumentVectors(env: Env, doc: { id: string; org_id: string; title: string }, chunks: string[]): Promise<number> {
  if (!vectorsEnabled(env)) return 0;
  const t = now();
  try {
    const before = await first<{ chunks: number }>(env.DB, `SELECT chunks FROM document_vectors WHERE document_id = ? AND org_id = ?`, doc.id, doc.org_id);
    const use = chunks.slice(0, MAX_CHUNKS);
    const values = use.length ? await embed(env, use.map((c) => `${doc.title}\n\n${c}`)) : [];
    const vectors: VectorizeVector[] = use.map((c, i) => ({
      id: vectorId(doc.id, i),
      namespace: doc.org_id,
      values: values[i]!,
      metadata: { document_id: doc.id, text: c.replace(/\s+/g, " ").trim().slice(0, SNIPPET_CHARS) },
    }));
    for (let i = 0; i < vectors.length; i += UPSERT_BATCH) await env.VECTORIZE.upsert(vectors.slice(i, i + UPSERT_BATCH));
    const stale = (before?.chunks ?? 0) > use.length ? range(use.length, before!.chunks).map((i) => vectorId(doc.id, i)) : [];
    for (let i = 0; i < stale.length; i += 1000) await env.VECTORIZE.deleteByIds(stale.slice(i, i + 1000));
    await env.DB.prepare(
      `INSERT INTO document_vectors (document_id, org_id, chunks, model, indexed_at, error) VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT(document_id) DO UPDATE SET org_id = excluded.org_id, chunks = excluded.chunks, model = excluded.model, indexed_at = excluded.indexed_at, error = NULL`,
    )
      .bind(doc.id, doc.org_id, use.length, EMBED_MODEL, t)
      .run();
    return use.length;
  } catch (err) {
    console.error("Vektorindeksering feilet", doc.id, err);
    await env.DB.prepare(
      `INSERT INTO document_vectors (document_id, org_id, chunks, model, indexed_at, error) VALUES (?, ?, 0, ?, ?, ?)
       ON CONFLICT(document_id) DO UPDATE SET indexed_at = excluded.indexed_at, error = excluded.error`,
    )
      .bind(doc.id, doc.org_id, EMBED_MODEL, t, String(err instanceof Error ? err.message : err).slice(0, 300))
      .run()
      .catch(() => undefined);
    return 0;
  }
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
}

export interface SemanticHit {
  document_id: string;
  text: string;
  score: number;
}

/**
 * Tekstbiter som ligner spørsmålet, i organisasjonens navnerom. Gir null når semantisk søk ikke er tilgjengelig
 * eller bruker for lang tid, så kalleren faller tilbake til fulltekst.
 */
export async function semanticSearch(env: Env, orgId: string, q: string, topK = 40): Promise<SemanticHit[] | null> {
  if (!vectorsEnabled(env) || q.trim().length < 3) return null;
  try {
    const run = async () => {
      const [vector] = await embed(env, [q.trim().slice(0, 500)]);
      const res = await env.VECTORIZE.query(vector!, { topK: Math.min(topK, 50), namespace: orgId, returnMetadata: "all", returnValues: false });
      return res.matches
        .filter((m) => m.score >= MIN_SCORE && (m.namespace === undefined || m.namespace === orgId))
        .map((m) => ({ document_id: String(m.metadata?.document_id ?? m.id.split(":")[0]), text: String(m.metadata?.text ?? ""), score: m.score }))
        .filter((h) => h.document_id);
    };
    return await withTimeout(run(), QUERY_TIMEOUT_MS, "Semantisk søk");
  } catch (err) {
    console.error("Semantisk søk feilet, bruker fulltekst", err);
    return null;
  }
}

/** Legger vektorene til et dokument i slettekøen. Kjøres i samme batch som slettingen av dokumentet. */
export function queueVectorPurge(env: Env, documentId: string): D1PreparedStatement[] {
  return [
    env.DB.prepare(`INSERT INTO vector_purges (document_id, chunks, created_at) SELECT document_id, chunks, ? FROM document_vectors WHERE document_id = ? AND chunks > 0`).bind(
      now(),
      documentId,
    ),
    env.DB.prepare(`DELETE FROM document_vectors WHERE document_id = ?`).bind(documentId),
  ];
}

/** Samme for en hel organisasjon. Må komme før document_vectors tømmes. */
export function queueOrgVectorPurge(env: Env, orgId: string): D1PreparedStatement {
  return env.DB.prepare(`INSERT INTO vector_purges (document_id, chunks, created_at) SELECT document_id, chunks, ? FROM document_vectors WHERE org_id = ? AND chunks > 0`).bind(now(), orgId);
}

/** Sletter vektorer i køen til tiden er brukt opp */
export async function purgeVectors(env: Env, budgetMs = 15_000): Promise<number> {
  if (!env.VECTORIZE) return 0;
  const until = Date.now() + budgetMs;
  let deleted = 0;
  while (Date.now() < until) {
    const rows = await all<{ rowid: number; document_id: string; chunks: number }>(env.DB, `SELECT rowid, document_id, chunks FROM vector_purges ORDER BY created_at LIMIT 50`);
    if (rows.length === 0) break;
    const ids = rows.flatMap((r) => range(0, r.chunks).map((i) => vectorId(r.document_id, i)));
    for (let i = 0; i < ids.length; i += 1000) await env.VECTORIZE.deleteByIds(ids.slice(i, i + 1000));
    await env.DB.prepare(`DELETE FROM vector_purges WHERE rowid IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(rows.map((r) => r.rowid))).run();
    deleted += ids.length;
  }
  return deleted;
}

/** Feilede dokumenter prøves igjen etter dette */
export const RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
