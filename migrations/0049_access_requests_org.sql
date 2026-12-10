-- Kampanjetrakten og Tilgangsforespørsler slår opp forespørsler på org.nr
CREATE INDEX IF NOT EXISTS idx_access_requests_org ON access_requests(org_nr, created_at);
