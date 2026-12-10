-- Årlig betaling og faktura. Settes fra Stripe-abonnementet.
ALTER TABLE orgs ADD COLUMN billing_interval TEXT NOT NULL DEFAULT 'month';
ALTER TABLE orgs ADD COLUMN invoiced INTEGER NOT NULL DEFAULT 0;
-- Kommune eller annen offentlig virksomhet (fra Brønnøysund). NULL = ikke sjekket ennå.
ALTER TABLE orgs ADD COLUMN public_sector INTEGER;
