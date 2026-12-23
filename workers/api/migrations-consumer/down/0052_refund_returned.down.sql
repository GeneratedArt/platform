DELETE FROM order_transitions WHERE from_status = 'refunded' AND to_status = 'refund_failed';
DROP TRIGGER refunds_no_reopen;
CREATE TRIGGER refunds_no_reopen BEFORE UPDATE OF state ON refunds
WHEN OLD.state IN ('failed', 'cancelled', 'succeeded') AND NEW.state <> OLD.state
BEGIN SELECT RAISE(ABORT, 'refund_closed'); END;
