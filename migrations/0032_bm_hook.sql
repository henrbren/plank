-- Webhook-dokumenter som boligmappa-ms sender direkte til Plank.
-- hook_at settes når en nedlastingsjobb er lagt i køen, og nullstilles når den starter,
-- så en bunke webhooks blir én jobb per organisasjon.

ALTER TABLE bm_sources ADD COLUMN hook_at INTEGER;
