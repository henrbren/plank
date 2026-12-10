-- Plattformadmin: logg over admin-handlinger, sperring av brukere, stenging av organisasjoner,
-- opprydding av filer etter sletting og puls fra cron og kø.

-- Ingen fremmednøkler: loggen skal stå igjen når organisasjonen eller brukeren er slettet.
CREATE TABLE admin_log (
  id           TEXT PRIMARY KEY,
  admin_id     TEXT,
  admin_email  TEXT NOT NULL,
  action       TEXT NOT NULL,
  org_id       TEXT,
  org_name     TEXT,
  target_type  TEXT,
  target_id    TEXT,
  summary      TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_admin_log_created ON admin_log(created_at);
CREATE INDEX idx_admin_log_org ON admin_log(org_id, created_at);

ALTER TABLE users ADD COLUMN blocked_at INTEGER;
ALTER TABLE users ADD COLUMN blocked_reason TEXT;
-- Sist innlogget. Øktene slettes ved utlogging og sperring, så tidspunktet lagres på brukeren.
ALTER TABLE users ADD COLUMN last_login_at INTEGER;
UPDATE users SET last_login_at = (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = users.id);

ALTER TABLE orgs ADD COLUMN suspended_at INTEGER;
ALTER TABLE orgs ADD COLUMN suspended_reason TEXT;

-- R2-prefikser som skal tømmes. Cron sletter litt om gangen til prefikset er tomt.
CREATE TABLE file_purges (
  prefix      TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL
);

CREATE TABLE platform_state (
  key         TEXT PRIMARY KEY,
  value       TEXT,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX idx_usage_created ON usage_ledger(created_at);
CREATE INDEX idx_documents_status ON documents(status, updated_at);
CREATE INDEX idx_agent_runs_started ON agent_runs(started_at);
