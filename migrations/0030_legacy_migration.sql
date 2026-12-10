-- Flytting fra Næringsmappa på lite.laft.io. Kundelisten kommer fra boligmappa-ms.
-- Organisasjonen opprettes før noen eier den. Første person med rolle i Brønnøysund blir eier.
ALTER TABLE orgs ADD COLUMN legacy_source TEXT;
ALTER TABLE orgs ADD COLUMN claimed_at INTEGER;
CREATE INDEX idx_orgs_legacy ON orgs(legacy_source, claimed_at);

CREATE TABLE legacy_customers (
  org_nr          TEXT PRIMARY KEY,
  host            TEXT NOT NULL,
  org_name        TEXT,
  org_form        TEXT,
  buildings       TEXT NOT NULL DEFAULT '[]',
  building_count  INTEGER NOT NULL DEFAULT 0,
  document_count  INTEGER NOT NULL DEFAULT 0,
  contact_email   TEXT,
  contact_name    TEXT,
  -- new | queued | created | existing | skipped | error
  status          TEXT NOT NULL DEFAULT 'new',
  org_id          TEXT REFERENCES orgs(id) ON DELETE SET NULL,
  error           TEXT,
  synced_at       INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_legacy_customers_status ON legacy_customers(status);
