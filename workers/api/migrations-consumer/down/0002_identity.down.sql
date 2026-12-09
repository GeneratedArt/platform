-- Down path for 0002_identity.sql (REL-101 #32).
-- Run with: wrangler d1 execute CONSUMER_DB --file migrations-consumer/down/0002_identity.down.sql
-- then delete the `0002_identity.sql` row from the D1 migrations ledger.
-- Any later table that references `accounts` must be dropped first.
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS identities;
DROP TABLE IF EXISTS accounts;
