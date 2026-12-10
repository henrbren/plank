-- Hva organisasjonen bruker verktøyet til: fdv, compliance, utleie eller styre.
-- focus er valgt av brukeren. focus_auto er systemets gjetning, med begrunnelse, og regnes ut på nytt når den er gammel.
ALTER TABLE orgs ADD COLUMN focus TEXT;
ALTER TABLE orgs ADD COLUMN focus_auto TEXT;
ALTER TABLE orgs ADD COLUMN focus_reasons TEXT;
ALTER TABLE orgs ADD COLUMN focus_checked_at INTEGER;
-- Næringskode fra Brønnøysund («68.200 Utleie av egen eller leid fast eiendom»). Tom streng når den er slått opp uten treff.
ALTER TABLE orgs ADD COLUMN nace TEXT;

-- Første bygg i studioet er gratis for organisasjoner uten abonnement. Samtalen merkes her.
ALTER TABLE orgs ADD COLUMN gift_conversation_id TEXT;
-- Ukesrapport i prøveperioden: når den sist gikk ut, og hvor mange som er sendt
ALTER TABLE orgs ADD COLUMN digest_sent_at INTEGER;
ALTER TABLE orgs ADD COLUMN digest_count INTEGER NOT NULL DEFAULT 0;
-- Mottakeren har slått av ukesrapporten
ALTER TABLE memberships ADD COLUMN digest_off INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memberships ADD COLUMN digest_token TEXT;

-- Steg i salgstrakten: avsløring sett, bygg startet, side laget, grense nådd, betaling startet, betalt
CREATE TABLE funnel_events (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  step        TEXT NOT NULL,
  detail      TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_funnel_step ON funnel_events(step, created_at);
CREATE INDEX idx_funnel_org ON funnel_events(org_id, step);
CREATE UNIQUE INDEX idx_memberships_digest_token ON memberships(digest_token) WHERE digest_token IS NOT NULL;
