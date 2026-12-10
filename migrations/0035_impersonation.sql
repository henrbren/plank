-- «Logg inn som»: plattformadmin får en egen, kortvarig økt som brukeren. Økten husker hvem som startet den.
ALTER TABLE sessions ADD COLUMN impersonator_id TEXT REFERENCES users(id) ON DELETE CASCADE;
