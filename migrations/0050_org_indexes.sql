-- Indekser som manglet. Funnet av test/worker/perf.test.ts.

-- /activation teller brukermeldinger per organisasjon. Uten indeks leses hele meldingstabellen for alle kunder.
CREATE INDEX IF NOT EXISTS idx_messages_org_role ON messages(org_id, role);

-- IFC-modellen slås opp på dokumentet
CREATE INDEX IF NOT EXISTS idx_ifc_models_document ON ifc_models(document_id);
CREATE INDEX IF NOT EXISTS idx_ifc_models_org ON ifc_models(org_id);

-- Forbruk denne måneden per organisasjon
CREATE INDEX IF NOT EXISTS idx_usage_batches_org ON usage_batches(org_id, created_at);
