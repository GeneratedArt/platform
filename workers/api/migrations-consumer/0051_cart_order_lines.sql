-- 0051: multi-item cart and order lines (REL-409 #89).
--
-- Every order now has lines; an order of one print has one. The quote and
-- order header rows keep their columns: item_minor is the sum of the lines
-- and, for one line, every other column says what it always did.
CREATE TABLE carts (
  id         TEXT    PRIMARY KEY,
  account_id TEXT    NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  updated_at INTEGER NOT NULL
);
CREATE TABLE cart_items (
  cart_id  TEXT    NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  proof_id TEXT    NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 5),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (cart_id, proof_id)
);

-- Set only on a quote made from the cart; redeeming it checks the cart again.
ALTER TABLE quotes ADD COLUMN cart_hash TEXT;
CREATE TABLE quote_lines (
  quote_id          TEXT    NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  line_no           INTEGER NOT NULL CHECK (line_no >= 1),
  proof_id          TEXT    NOT NULL,
  piece_id          TEXT    NOT NULL,
  variant_id        TEXT    NOT NULL,
  supplier_sku      TEXT    NOT NULL,
  size_label        TEXT    NOT NULL,
  quantity          INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 5),
  unit_amount_minor INTEGER NOT NULL CHECK (unit_amount_minor > 0),
  PRIMARY KEY (quote_id, line_no),
  UNIQUE (quote_id, proof_id)
) WITHOUT ROWID;
CREATE TRIGGER quote_lines_no_update BEFORE UPDATE ON quote_lines
BEGIN SELECT RAISE(ABORT, 'quote_lines_immutable'); END;

CREATE TABLE order_lines (
  id                 TEXT    PRIMARY KEY,
  order_id           TEXT    NOT NULL REFERENCES orders(id),
  line_no            INTEGER NOT NULL CHECK (line_no >= 1),
  proof_id           TEXT    NOT NULL,
  piece_id           TEXT,
  variant_id         TEXT    NOT NULL,
  product_title      TEXT    NOT NULL,
  size_label         TEXT    NOT NULL,
  supplier_sku       TEXT    NOT NULL,
  quantity           INTEGER NOT NULL CHECK (quantity >= 1),
  unit_amount_minor  INTEGER NOT NULL,
  currency           TEXT    NOT NULL,
  proof_version      INTEGER,
  crop_json          TEXT,
  master_id          TEXT,
  master_key         TEXT,
  ordered_master_key TEXT,
  master_sha256      TEXT,
  UNIQUE (order_id, line_no)
);
CREATE INDEX order_lines_proof ON order_lines(proof_id);
CREATE INDEX order_lines_piece ON order_lines(piece_id);
CREATE TRIGGER order_lines_no_update BEFORE UPDATE ON order_lines
BEGIN SELECT RAISE(ABORT, 'order_lines_immutable'); END;
CREATE TRIGGER order_lines_no_delete BEFORE DELETE ON order_lines
WHEN (SELECT status FROM orders WHERE id = OLD.order_id) NOT IN ('delivered', 'cancelled', 'refunded')
BEGIN SELECT RAISE(ABORT, 'order_not_terminal'); END;

INSERT INTO order_lines (id, order_id, line_no, proof_id, piece_id, variant_id, product_title, size_label, supplier_sku,
                         quantity, unit_amount_minor, currency, proof_version, crop_json, master_id, master_key, ordered_master_key, master_sha256)
  SELECT 'ol_' || substr(s.order_id, 5) || '_1', s.order_id, 1, s.proof_id, o.piece_id, s.variant_id, s.product_title, s.size_label, s.supplier_sku,
         1, s.item_minor, s.currency, s.proof_version, s.crop_json, s.master_id, s.master_key, s.ordered_master_key, s.master_sha256
    FROM order_snapshots s JOIN orders o ON o.id = s.order_id;
-- A Worker from before 0051 writes no line: it still runs between this
-- migration and the deploy, and after a rollback. Its order gets one here. The
-- current Worker writes its lines before the snapshot.
CREATE TRIGGER order_snapshots_line AFTER INSERT ON order_snapshots
WHEN NOT EXISTS (SELECT 1 FROM order_lines WHERE order_id = NEW.order_id)
BEGIN
  INSERT INTO order_lines (id, order_id, line_no, proof_id, piece_id, variant_id, product_title, size_label, supplier_sku,
                           quantity, unit_amount_minor, currency, proof_version, crop_json, master_id, master_key, ordered_master_key, master_sha256)
    SELECT 'ol_' || substr(o.id, 5) || '_1', o.id, 1, NEW.proof_id, o.piece_id, NEW.variant_id, NEW.product_title, NEW.size_label, NEW.supplier_sku,
           1, NEW.item_minor, NEW.currency, NEW.proof_version, NEW.crop_json, NEW.master_id, NEW.master_key, NEW.ordered_master_key, NEW.master_sha256
      FROM orders o WHERE o.id = NEW.order_id;
END;

-- A refund of one line; at most one stands at a time. The cap on the whole
-- payment (refunds_sum_guard) is unchanged.
ALTER TABLE refunds ADD COLUMN order_line_id TEXT;
CREATE UNIQUE INDEX refunds_one_per_line ON refunds(order_line_id) WHERE order_line_id IS NOT NULL AND state IN ('created', 'pending', 'succeeded');

-- What a job prints. The file address of each print after the first has its
-- own token; the first keeps the one on supplier_jobs.
CREATE TABLE production_job_lines (
  job_id           TEXT NOT NULL REFERENCES production_jobs(id),
  order_line_id    TEXT NOT NULL REFERENCES order_lines(id),
  asset_token_hash TEXT UNIQUE,
  PRIMARY KEY (job_id, order_line_id)
);
INSERT INTO production_job_lines (job_id, order_line_id)
  SELECT j.id, l.id FROM production_jobs j JOIN order_lines l ON l.order_id = j.order_id;
-- Every new job covers every line that has not been refunded.
CREATE TRIGGER production_jobs_lines AFTER INSERT ON production_jobs
BEGIN
  INSERT INTO production_job_lines (job_id, order_line_id)
    SELECT NEW.id, l.id FROM order_lines l WHERE l.order_id = NEW.order_id
       AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.order_line_id = l.id AND r.state IN ('created', 'pending', 'succeeded'));
END;
