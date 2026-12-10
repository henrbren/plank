-- Skiller utleieeksempelet fra leieforhold som er lagt inn selv.
ALTER TABLE lease_units ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE leases ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
