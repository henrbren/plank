-- Kommunepakken har pris etter avtale. Kunden ber om tilbud i appen, og plattformadmin slår pakken på.
ALTER TABLE orgs ADD COLUMN quote_requested_at INTEGER;
ALTER TABLE orgs ADD COLUMN quote_requested_by TEXT;
