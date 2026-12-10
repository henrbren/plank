-- Sameier: byggene står sjelden under org.nr i Boligmappa. Tilgangslistene i boligmappa-ms sjekkes jevnlig.
ALTER TABLE bm_sources ADD COLUMN grants_checked_at INTEGER;
