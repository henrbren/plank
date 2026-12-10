-- Sidevisninger for adferdsanalysen i superadmin: hvor kundene starter og hvor de går videre.
-- Slettes etter 30 dager (cron), som klikkene.
CREATE TABLE page_views (
  org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Tilfeldig id per fane. Ny etter 30 minutter uten aktivitet.
  session_id  TEXT NOT NULL,
  -- Sidemønster der id-er er byttet ut med :id
  path        TEXT NOT NULL,
  -- Når siden ble åpnet (ms), justert mot serverens klokke
  at          INTEGER NOT NULL
);
CREATE INDEX idx_page_views_at ON page_views(at);
CREATE INDEX idx_page_views_org ON page_views(org_id, at);
