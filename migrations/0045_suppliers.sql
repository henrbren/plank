-- Leverandører: firmaer som legger inn FDV-dokumentasjon hos kundene sine.
-- De ser bare områdene de er koblet til, og bare dokumentene firmaet selv har lagt inn.
CREATE TABLE suppliers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  org_nr      TEXT UNIQUE,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE supplier_members (
  supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  invited_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (supplier_id, user_id)
);
CREATE INDEX idx_supplier_members_user ON supplier_members(user_id);

-- Kobling mellom leverandør og område. requested: leverandøren har bedt om tilgang. active: kan legge inn.
CREATE TABLE supplier_links (
  supplier_id  TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  org_id       TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  status       TEXT NOT NULL CHECK (status IN ('requested', 'active', 'rejected', 'revoked')),
  message      TEXT,
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (supplier_id, org_id)
);
CREATE INDEX idx_supplier_links_org ON supplier_links(org_id, status);

-- Området inviterer en kontaktperson. Personen velger (eller lager) firmaet sitt når invitasjonen tas imot.
CREATE TABLE supplier_invites (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email        TEXT NOT NULL,
  company      TEXT,
  invited_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  supplier_id  TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  accepted_at  INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_supplier_invites_email ON supplier_invites(email, accepted_at);
CREATE INDEX idx_supplier_invites_org ON supplier_invites(org_id, accepted_at);

ALTER TABLE documents ADD COLUMN supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL;
CREATE INDEX idx_documents_supplier ON documents(supplier_id, org_id);
