-- QR-merker på steder og komponenter. Én kode per mål. Koden står i lenken /q/<code>.
-- share_mode styrer hva andre enn organisasjonen ser: off (bare medlemmer), login (innloggede) eller link (alle).
-- allow_reports: alle som skanner kan melde fra om feil, også uten tilgang til dokumentene.
CREATE TABLE qr_codes (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  code            TEXT NOT NULL UNIQUE,
  target_type     TEXT NOT NULL CHECK (target_type IN ('property', 'building', 'part', 'floor', 'room', 'component')),
  target_id       TEXT NOT NULL,
  share_mode      TEXT NOT NULL DEFAULT 'off' CHECK (share_mode IN ('off', 'login', 'link')),
  allow_reports   INTEGER NOT NULL DEFAULT 0,
  artifact_id     TEXT REFERENCES artifacts(id) ON DELETE SET NULL,
  scans           INTEGER NOT NULL DEFAULT 0,
  last_scanned_at INTEGER,
  created_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_qr_codes_target ON qr_codes(org_id, target_type, target_id);

-- Bilder og vedlegg til en oppgave, f.eks. fra en avviksmelding
ALTER TABLE documents ADD COLUMN task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL;
CREATE INDEX idx_documents_task ON documents(task_id);

-- Historikken for et sted eller en komponent på skannesiden
CREATE INDEX idx_activity_entity ON activity(entity_type, entity_id, created_at);
