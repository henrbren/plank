-- Visningsfiler for samlet BIM-visning: en kompakt, gzippet utgave av hver IFC-modell (geometri + elementliste).
-- Filene ligger i R2 under orgs/<org>/ifc-views/<dokument>/<opplasting>/<del> og lages i nettleseren første gang.
CREATE TABLE IF NOT EXISTS ifc_views (
  document_id TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  version     INTEGER NOT NULL,
  upload      TEXT NOT NULL,
  parts       INTEGER NOT NULL,
  bytes       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ifc_views_org ON ifc_views(org_id);
