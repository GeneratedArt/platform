-- Rollback of 0040_order_attention.sql (REL-506a #67). Staging only, or
-- with empty tables: order_actions is the only record of operator actions.
DROP TRIGGER IF EXISTS order_actions_no_delete;
DROP TRIGGER IF EXISTS order_actions_no_update;
DROP INDEX IF EXISTS order_actions_order;
DROP TABLE IF EXISTS order_actions;
DROP INDEX IF EXISTS order_attention_deadline;
DROP INDEX IF EXISTS order_attention_one_open;
DROP TABLE IF EXISTS order_attention;
