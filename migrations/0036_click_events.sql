-- Klikkart for plattformadmin: hvor kundene klikker. Lagrer elementet og punktet i det, aldri innholdet i felt.
-- Slettes etter 30 dager (cron).
CREATE TABLE click_events (
  org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Sidemønster der id-er er byttet ut med :id, så alle byggsider havner sammen
  path        TEXT NOT NULL,
  selector    TEXT,
  label       TEXT,
  -- Punktet i elementet (0–1) og i vinduet (0–1)
  rx          REAL,
  ry          REAL,
  vx          REAL NOT NULL,
  vy          REAL NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_click_events_page ON click_events(org_id, path, created_at);
CREATE INDEX idx_click_events_created ON click_events(created_at);
