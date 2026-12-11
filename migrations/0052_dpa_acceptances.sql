-- Databehandleravtalen godtas elektronisk av en eier eller administrator på vegne av organisasjonen.
-- Én rad per godkjenning. Raden er dokumentasjonen, så den endres aldri og beholdes selv om brukeren slettes.
-- Navn, e-post og virksomhet lagres slik de var da avtalen ble godtatt.
CREATE TABLE IF NOT EXISTS dpa_acceptances (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  version        TEXT NOT NULL,
  -- Merket avtalen ble godtatt under. Det avgjør hvem som er databehandler (Vixon eller LAFT).
  brand          TEXT NOT NULL,
  provider       TEXT NOT NULL,
  user_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  signer_name    TEXT NOT NULL,
  signer_title   TEXT,
  signer_email   TEXT NOT NULL,
  org_name       TEXT NOT NULL,
  org_nr         TEXT,
  ip             TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dpa_acceptances_org ON dpa_acceptances(org_id, created_at);
