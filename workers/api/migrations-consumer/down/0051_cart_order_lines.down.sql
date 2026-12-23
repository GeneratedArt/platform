-- Down for 0051. Set CART_ENABLED to anything but "1" and deploy a Worker
-- from before 0051 first. Refuses while an order has more than one print:
-- the older Worker would print only the first one.
CREATE TABLE _down_0051 (more_than_one_print INTEGER CHECK (more_than_one_print = 0));
INSERT INTO _down_0051 SELECT COUNT(*) FROM order_lines WHERE line_no > 1 OR quantity > 1;
DROP TABLE _down_0051;
DROP TRIGGER order_snapshots_line;
DROP TRIGGER production_jobs_lines;
DROP TABLE production_job_lines;
DROP INDEX refunds_one_per_line;
ALTER TABLE refunds DROP COLUMN order_line_id;
DROP TRIGGER order_lines_no_delete;
DROP TABLE order_lines;
DROP TABLE quote_lines;
ALTER TABLE quotes DROP COLUMN cart_hash;
DROP TABLE cart_items;
DROP TABLE carts;
