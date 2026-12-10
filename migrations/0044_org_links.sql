-- Kvote satt av plattformadmin gjelder også for flyttede organisasjoner uten abonnement
ALTER TABLE orgs ADD COLUMN limit_by_admin INTEGER;
-- Medlemmer i denne organisasjonen blir også medlemmer her (f.eks. en stiftelse og et kommunalt foretak)
ALTER TABLE orgs ADD COLUMN members_from TEXT REFERENCES orgs(id) ON DELETE SET NULL;
CREATE INDEX idx_orgs_members_from ON orgs(members_from);
