-- REL-410 (#61). Allowed only while `disputes` is empty.
DROP TRIGGER IF EXISTS refunds_block_on_dispute;
DROP TRIGGER IF EXISTS disputes_no_reopen;
DROP INDEX IF EXISTS disputes_order_open;
DROP TABLE IF EXISTS disputes;
