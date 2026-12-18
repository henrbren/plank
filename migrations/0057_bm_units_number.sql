-- Boenheter slås opp på bygningsnummer når Boligmappa ikke har koblet dem til bygget.
-- Uten indeks går hvert oppslag gjennom alle boenhetene til organisasjonen.
CREATE INDEX IF NOT EXISTS idx_bm_units_number ON bm_units(org_id, building_number);
