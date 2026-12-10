-- Uten abonnement leser AI bare en gratis kvote. Resten lagres (status 'stored') og venter til organisasjonen betaler.
ALTER TABLE documents ADD COLUMN held_at INTEGER;
CREATE INDEX idx_documents_held ON documents(org_id, created_at) WHERE held_at IS NOT NULL;
