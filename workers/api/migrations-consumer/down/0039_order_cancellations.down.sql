-- Rollback of 0039_order_cancellations.sql (REL-406 #66). Run only with no
-- open cancellation and the fail-safe refund code switched off.
DROP TABLE IF EXISTS auto_refunds;
DROP INDEX IF EXISTS order_cancellations_state;
DROP INDEX IF EXISTS order_cancellations_one_open;
DROP TABLE IF EXISTS order_cancellations;
