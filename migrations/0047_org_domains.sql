-- Tilgang med e-post på organisasjonens eget domene (f.eks. alle med @drammen.kommune.no).
-- Domenet må bevises med en TXT-post i DNS (eller bekreftes av plattformadmin) før det kan brukes.
CREATE TABLE org_domains (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  domain        TEXT NOT NULL,
  verify_token  TEXT NOT NULL,
  verified_at   INTEGER,
  verified_via  TEXT,                -- dns | plattform
  join_mode     TEXT NOT NULL DEFAULT 'request' CHECK (join_mode IN ('off', 'request', 'auto')),
  can_edit      INTEGER NOT NULL DEFAULT 0,
  scope         TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'limited')),
  created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (org_id, domain)
);
CREATE INDEX idx_org_domains_domain ON org_domains(domain);

-- Standardtilgang ved «utvalgte eiendommer og bygg»
CREATE TABLE org_domain_scope (
  domain_id    TEXT NOT NULL REFERENCES org_domains(id) ON DELETE CASCADE,
  entity_type  TEXT NOT NULL CHECK (entity_type IN ('property', 'building')),
  entity_id    TEXT NOT NULL,
  PRIMARY KEY (domain_id, entity_type, entity_id)
);

-- Forespørsler og utfall. «rejected» og «removed» stopper nye forsøk via domenet – da må en administrator invitere.
CREATE TABLE domain_joins (
  org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain      TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'joined', 'rejected', 'removed')),
  created_at  INTEGER NOT NULL,
  decided_at  INTEGER,
  decided_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX idx_domain_joins_org ON domain_joins(org_id, status);

-- Hvordan medlemmet kom inn (f.eks. «domene:drammen.kommune.no»). Tom for invitasjoner.
ALTER TABLE memberships ADD COLUMN joined_via TEXT;
