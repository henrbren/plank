-- Semantisk søk: tekstbitene i dokumentene ligger som vektorer i Vectorize (indeksen plank-docs).
-- Tabellen sier hvilke dokumenter som er indeksert, og hvor mange vektorer de har, så de kan slettes igjen.
-- Dokumenter med tekst og uten rad her indekseres av cron (backfillDocumentVectors).
CREATE TABLE IF NOT EXISTS document_vectors (
  document_id  TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  chunks       INTEGER NOT NULL,
  model        TEXT NOT NULL,
  indexed_at   INTEGER NOT NULL,
  -- Satt når indekseringen feilet. Prøves igjen senere.
  error        TEXT
);
CREATE INDEX IF NOT EXISTS idx_document_vectors_org ON document_vectors(org_id);
CREATE INDEX IF NOT EXISTS idx_document_vectors_error ON document_vectors(indexed_at) WHERE error IS NOT NULL;

-- Vektorer som skal slettes fra Vectorize (dokumentet eller organisasjonen er slettet). Tømmes av cron.
CREATE TABLE IF NOT EXISTS vector_purges (
  document_id  TEXT NOT NULL,
  chunks       INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vector_purges_created ON vector_purges(created_at);
