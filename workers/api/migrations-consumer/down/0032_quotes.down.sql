-- Allowed only before any orders.quote_id exists (REL-400 #58).
DROP INDEX IF EXISTS quotes_state_expiry;
DROP INDEX IF EXISTS quotes_one_open;
DROP TABLE IF EXISTS quotes;
