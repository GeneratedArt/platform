-- Down path for 0014_ops_alerts.sql (REL-604b #81).
-- Run with: wrangler d1 execute CONSUMER_DB --env <env> --remote --file migrations-consumer/down/0014_ops_alerts.down.sql
-- then delete the `0014_ops_alerts.sql` row from the D1 migrations ledger.
DROP TABLE IF EXISTS ops_counters;
DROP TABLE IF EXISTS ops_heartbeats;
DROP TABLE IF EXISTS alert_state;
