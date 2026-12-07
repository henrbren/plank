-- Mapper for dokumenter. Et dokument kan ligge i flere mapper (etiketter), og mappene gjelder hele organisasjonen.
CREATE TABLE document_tags (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  color        TEXT NOT NULL DEFAULT 'stone',
  -- Hva som hører hjemme i mappen. AI bruker teksten når den sorterer dokumenter.
  description  TEXT,
  -- 1 = AI legger nye dokumenter som passer beskrivelsen, i mappen
  auto         INTEGER NOT NULL DEFAULT 1,
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_document_tags_name ON document_tags(org_id, name COLLATE NOCASE);

-- source: user/agent/ai er hvem som la dokumentet i mappen.
-- 'removed' betyr at noen tok det ut igjen. Raden blir stående så AI ikke legger det tilbake.
CREATE TABLE document_tag_links (
  document_id  TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tag_id       TEXT NOT NULL REFERENCES document_tags(id) ON DELETE CASCADE,
  org_id       TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'agent', 'ai', 'removed')),
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (document_id, tag_id)
);
CREATE INDEX idx_document_tag_links_tag ON document_tag_links(tag_id, source);
CREATE INDEX idx_document_tag_links_org ON document_tag_links(org_id);

-- Satt når noen har bedt AI lese dokumentet. Nullstilles når behandlingen er ferdig.
ALTER TABLE documents ADD COLUMN ai_queued_at INTEGER;
-- Sist AI leste og klassifiserte dokumentet
ALTER TABLE documents ADD COLUMN analyzed_at INTEGER;
CREATE INDEX idx_documents_ai_queue ON documents(org_id, ai_queued_at) WHERE ai_queued_at IS NOT NULL;

UPDATE documents SET analyzed_at = updated_at WHERE extracted IS NOT NULL;
