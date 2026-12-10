-- Delingslenker for enkeltdokumenter og seksjonsmapper: av, innloggede eller alle med lenken.
-- En seksjonsmappe viser dokumentene på seksjonen og byggets fellesdokumenter.
ALTER TABLE documents ADD COLUMN share_mode TEXT NOT NULL DEFAULT 'off';
ALTER TABLE documents ADD COLUMN share_token TEXT;
CREATE UNIQUE INDEX idx_documents_share_token ON documents(share_token);

ALTER TABLE building_parts ADD COLUMN share_mode TEXT NOT NULL DEFAULT 'off';
ALTER TABLE building_parts ADD COLUMN share_token TEXT;
CREATE UNIQUE INDEX idx_building_parts_share_token ON building_parts(share_token);
