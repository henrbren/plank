-- Virksomheter som er kunder fra før (f.eks. hos LAFT) og aldri skal få salgs-e-post.
-- Egen tabell fordi exclude_reason i outreach_leads skrives over hver gang leads hentes fra boligmappa-ms.
CREATE TABLE outreach_excluded_orgs (
  org_nr TEXT PRIMARY KEY,
  name TEXT,
  reason TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
