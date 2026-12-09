-- REL-002 (GeneratedArt/platform#23): consumer database bootstrap.
-- The consumer database is created with EU jurisdiction (decision D11) and
-- holds every consumer table. Nothing here references the maker database.
-- Down path: down/0001_meta.down.sql
CREATE TABLE IF NOT EXISTS schema_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES
  ('jurisdiction', 'eu', CAST(strftime('%s', 'now') AS INTEGER)),
  ('schema_owner', 'consumer', CAST(strftime('%s', 'now') AS INTEGER));
