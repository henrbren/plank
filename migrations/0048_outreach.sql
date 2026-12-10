-- Salgsverktøy i admin: leads fra boligmappa-ms, kampanjer med A/B-test og oppfølging, sporing og sperreliste

CREATE TABLE outreach_leads (
  org_nr TEXT PRIMARY KEY,
  name TEXT,
  -- Fra Brønnøysund. ENK er en person og får ikke e-post. SLETTET betyr at enheten ikke finnes lenger.
  org_form TEXT,
  segment TEXT,
  campaign_level TEXT,
  exclude_reason TEXT,
  priority REAL,
  high_volume INTEGER NOT NULL DEFAULT 0,
  crm_status TEXT,
  documents INTEGER NOT NULL DEFAULT 0,
  buildings INTEGER NOT NULL DEFAULT 0,
  -- JSON-liste med leverandørene dokumentene kom fra
  suppliers TEXT,
  first_seen INTEGER,
  last_seen INTEGER,
  -- Registrert i Næringsmappa fra før (boligmappa-ms)
  registered INTEGER NOT NULL DEFAULT 0,
  brreg_checked_at INTEGER,
  synced_at INTEGER NOT NULL
);
CREATE INDEX idx_outreach_leads_segment ON outreach_leads(segment);
CREATE INDEX idx_outreach_leads_brreg ON outreach_leads(brreg_checked_at);

CREATE TABLE outreach_contacts (
  org_nr TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  -- CRM, Commercial (fra boligmappa-ms), Brønnøysund
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_nr, email)
);
CREATE INDEX idx_outreach_contacts_email ON outreach_contacts(email);

-- Adresser (eller @domene) som aldri skal få salgs-e-post
CREATE TABLE outreach_suppressions (
  email TEXT PRIMARY KEY,
  -- unsubscribed, bounced, complained, manual
  reason TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);

-- E-post sendt fra boligmappa-ms før salgsverktøyet kom, så de samme ikke kontaktes på nytt for tidlig
CREATE TABLE outreach_history (
  id TEXT PRIMARY KEY,
  org_nr TEXT,
  email TEXT NOT NULL,
  subject TEXT,
  sent_at INTEGER NOT NULL,
  opened_at INTEGER,
  clicked_at INTEGER
);
CREATE INDEX idx_outreach_history_org ON outreach_history(org_nr, sent_at);
CREATE INDEX idx_outreach_history_email ON outreach_history(email, sent_at);

CREATE TABLE outreach_campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- draft, running, paused, done
  status TEXT NOT NULL DEFAULT 'draft',
  brand TEXT NOT NULL DEFAULT 'naeringsmappa',
  from_name TEXT NOT NULL,
  from_email TEXT NOT NULL,
  reply_to TEXT,
  -- Hvem som sender, i bunnteksten
  sender_info TEXT NOT NULL,
  -- JSON: segmenter, minste antall dokumenter, kilder osv.
  audience TEXT NOT NULL,
  max_recipients INTEGER,
  -- Prosent som får testvariantene før vinneren går til resten
  test_share INTEGER NOT NULL DEFAULT 20,
  decide_after_hours INTEGER NOT NULL DEFAULT 48,
  -- click eller open
  metric TEXT NOT NULL DEFAULT 'click',
  daily_cap INTEGER NOT NULL DEFAULT 100,
  weekdays_only INTEGER NOT NULL DEFAULT 1,
  winner TEXT,
  decided_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);

CREATE TABLE outreach_variants (
  campaign_id TEXT NOT NULL REFERENCES outreach_campaigns(id) ON DELETE CASCADE,
  -- 0 er første e-post, 1 og 2 er oppfølginger
  step INTEGER NOT NULL DEFAULT 0,
  -- A, B, C (oppfølgingene har bare A)
  label TEXT NOT NULL,
  -- Oppfølging: dager etter forrige e-post
  delay_days INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  cta TEXT NOT NULL,
  PRIMARY KEY (campaign_id, step, label)
);

CREATE TABLE outreach_recipients (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES outreach_campaigns(id) ON DELETE CASCADE,
  org_nr TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  test INTEGER NOT NULL DEFAULT 0,
  -- Variant for første e-post. NULL til vinneren er valgt.
  variant TEXT,
  -- Neste steg som skal sendes
  step INTEGER NOT NULL DEFAULT 0,
  -- waiting (venter på vinneren), queued, done, stopped
  status TEXT NOT NULL DEFAULT 'queued',
  stop_reason TEXT,
  next_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (campaign_id, org_nr)
);
CREATE INDEX idx_outreach_recipients_due ON outreach_recipients(campaign_id, status, next_at);

CREATE TABLE outreach_messages (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  campaign_id TEXT NOT NULL REFERENCES outreach_campaigns(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL,
  org_nr TEXT NOT NULL,
  email TEXT NOT NULL,
  step INTEGER NOT NULL,
  variant TEXT NOT NULL,
  subject TEXT NOT NULL,
  resend_id TEXT,
  -- sending, sent, failed
  status TEXT NOT NULL DEFAULT 'sending',
  error TEXT,
  sent_at INTEGER NOT NULL,
  delivered_at INTEGER,
  opened_at INTEGER,
  clicked_at INTEGER,
  landed_at INTEGER,
  bounced_at INTEGER,
  complained_at INTEGER,
  unsubscribed_at INTEGER,
  opens INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_outreach_messages_campaign ON outreach_messages(campaign_id, step, variant);
CREATE INDEX idx_outreach_messages_recipient ON outreach_messages(recipient_id);
CREATE INDEX idx_outreach_messages_org ON outreach_messages(org_nr, sent_at);
CREATE INDEX idx_outreach_messages_sent ON outreach_messages(sent_at);
CREATE INDEX idx_outreach_messages_resend ON outreach_messages(resend_id);

CREATE TABLE outreach_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL,
  -- open, click, land, unsubscribe, delivered, bounce, complaint
  type TEXT NOT NULL,
  -- Lenkesjekkere og forhåndsvisning teller ikke
  bot INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_outreach_events_message ON outreach_events(message_id, created_at);
