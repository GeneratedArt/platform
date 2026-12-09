-- Reverses migrations-consumer/0001_meta.sql (REL-002 #23).
-- Run with: wrangler d1 execute CONSUMER_DB --file migrations-consumer/down/0001_meta.down.sql
-- then delete the ledger row: DELETE FROM d1_migrations WHERE name = '0001_meta.sql';
DROP TABLE IF EXISTS schema_meta;
