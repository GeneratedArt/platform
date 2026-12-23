-- REL-410 (#61): a bank can send a refund back after it succeeded. The row may
-- then go succeeded -> failed, and an order that was closed as refunded goes
-- back to refund_failed. Failed and cancelled rows still never reopen.
DROP TRIGGER refunds_no_reopen;
CREATE TRIGGER refunds_no_reopen BEFORE UPDATE OF state ON refunds
WHEN OLD.state IN ('failed', 'cancelled', 'succeeded') AND NEW.state <> OLD.state AND NOT (OLD.state = 'succeeded' AND NEW.state = 'failed')
BEGIN SELECT RAISE(ABORT, 'refund_closed'); END;

INSERT INTO order_transitions (from_status, to_status) VALUES ('refunded', 'refund_failed');
