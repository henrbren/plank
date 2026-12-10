-- Innsyn i innlogginger for plattformadmin: hvor, hvordan og når økten sist ble brukt
ALTER TABLE sessions ADD COLUMN ip TEXT;
ALTER TABLE sessions ADD COLUMN method TEXT;
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
CREATE INDEX idx_auth_attempts_created ON auth_attempts(created_at);

-- E-postadressen er bekreftet med en innloggingslenke. LAFT og Vipps oppgir adressen selv, og den teller ikke
-- før den er bekreftet (f.eks. for kommuner som slipper inn ansatte med e-post på eget domene).
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
UPDATE users SET email_verified_at = COALESCE(last_login_at, created_at)
WHERE email IN (SELECT email FROM login_tokens WHERE used_at IS NOT NULL);
