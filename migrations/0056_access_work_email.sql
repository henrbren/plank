-- Når vi ba personen logge inn med e-postadressen i kommunen i stedet for en privat adresse
ALTER TABLE access_requests ADD COLUMN work_email_asked_at INTEGER;
