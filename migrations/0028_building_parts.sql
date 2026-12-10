-- Seksjoner og enheter i bygg: oppgang, fløy, eierseksjon, leilighet, næringslokale osv.
-- En del kan ligge under en annen (enheter i en oppgang). Etasjen er valgfri, fordi en oppgang går over flere.
CREATE TABLE building_parts (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  building_id   TEXT NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  parent_id     TEXT REFERENCES building_parts(id) ON DELETE CASCADE,
  floor_id      TEXT REFERENCES floors(id) ON DELETE SET NULL,
  kind          TEXT NOT NULL,          -- fritekst: Seksjon, Oppgang, Fløy, Leilighet, Lokale …
  name          TEXT NOT NULL,
  number        TEXT,                   -- seksjonsnummer eller bruksenhetsnummer, f.eks. H0201
  usage         TEXT,
  area          REAL,
  description   TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_building_parts_building ON building_parts(building_id);
CREATE INDEX idx_building_parts_org ON building_parts(org_id);

ALTER TABLE rooms ADD COLUMN part_id TEXT REFERENCES building_parts(id) ON DELETE SET NULL;
ALTER TABLE components ADD COLUMN part_id TEXT REFERENCES building_parts(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN part_id TEXT REFERENCES building_parts(id) ON DELETE SET NULL;
ALTER TABLE documents ADD COLUMN part_id TEXT REFERENCES building_parts(id) ON DELETE SET NULL;
CREATE INDEX idx_rooms_part ON rooms(part_id);
CREATE INDEX idx_components_part ON components(part_id);
CREATE INDEX idx_tasks_part ON tasks(part_id);
CREATE INDEX idx_documents_part ON documents(part_id);

-- Sider kan knyttes til alle nivåer, og vises som egen fane på stedet.
ALTER TABLE artifacts ADD COLUMN floor_id TEXT REFERENCES floors(id) ON DELETE SET NULL;
ALTER TABLE artifacts ADD COLUMN room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL;
ALTER TABLE artifacts ADD COLUMN part_id TEXT REFERENCES building_parts(id) ON DELETE SET NULL;
ALTER TABLE artifacts ADD COLUMN place_tab INTEGER NOT NULL DEFAULT 0;
