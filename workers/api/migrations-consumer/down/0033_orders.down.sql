-- REL-400 (#58). Forbidden once any order row exists in the environment:
-- fix forward instead (see the issue's Rollback section).
DROP TRIGGER IF EXISTS refunds_no_reopen;
DROP TRIGGER IF EXISTS refunds_sum_guard;
DROP TRIGGER IF EXISTS order_events_no_delete;
DROP TRIGGER IF EXISTS order_events_no_update;
DROP TRIGGER IF EXISTS order_addresses_no_update;
DROP TRIGGER IF EXISTS order_snapshots_no_delete;
DROP TRIGGER IF EXISTS order_snapshots_seal_required;
DROP TRIGGER IF EXISTS order_snapshots_sealed;
DROP TRIGGER IF EXISTS order_snapshots_immutable;
DROP TRIGGER IF EXISTS orders_no_delete;
DROP TRIGGER IF EXISTS orders_dispute_guard;
DROP TRIGGER IF EXISTS orders_status_guard;
DROP TRIGGER IF EXISTS orders_insert_guard;
DROP TABLE IF EXISTS refunds;
DROP TABLE IF EXISTS webhook_events;
DROP TABLE IF EXISTS production_jobs;
DROP TABLE IF EXISTS checkout_attempts;
DROP TABLE IF EXISTS order_events;
DROP TABLE IF EXISTS order_addresses;
DROP TABLE IF EXISTS order_snapshots;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS order_transitions;
