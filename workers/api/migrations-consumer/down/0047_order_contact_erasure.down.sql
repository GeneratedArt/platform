-- Rollback of 0047_order_contact_erasure.sql (REL-309 #77). Staging only.
-- Erased contacts stay erased. Once any order has been unlinked the rollback
-- is refused by its first statement, before anything changes: the
-- reserved account then holds orders and cannot go. Without any unlink the
-- reserved account is deleted if it exists.
CREATE TABLE IF NOT EXISTS _down_0047_guard (unlinked_orders INTEGER NOT NULL CHECK (unlinked_orders = 0));
INSERT INTO _down_0047_guard SELECT COUNT(*) FROM orders WHERE account_id = 'acc_unlinked';
DROP TABLE _down_0047_guard;

DROP TRIGGER IF EXISTS order_addresses_no_update;
CREATE TRIGGER order_addresses_no_update BEFORE UPDATE ON order_addresses
BEGIN SELECT RAISE(ABORT, 'append_only'); END;

DROP TRIGGER IF EXISTS order_snapshots_sealed;
DROP TRIGGER IF EXISTS order_snapshots_immutable;
CREATE TRIGGER order_snapshots_immutable BEFORE UPDATE OF
  order_id, variant_id, product_title, size_label, supplier, supplier_sku, region, currency,
  item_minor, shipping_minor, shipping_method, tax_behavior, total_minor, delivery_days_min,
  delivery_days_max, proof_id, proof_version, crop_json, master_id, master_key, ordered_master_key,
  master_sha256, master_width_px, master_height_px, master_format, renderer_version, engine_version,
  ship_to_json, contact_email, terms_version, terms_text_sha256, print_consent_event_id,
  supplier_cost_json, created_at
ON order_snapshots
BEGIN SELECT RAISE(ABORT, 'snapshot_immutable'); END;

CREATE TRIGGER order_snapshots_sealed BEFORE UPDATE ON order_snapshots
WHEN OLD.sealed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'snapshot_sealed'); END;

DROP TRIGGER IF EXISTS orders_contact_erased_once;
DROP TRIGGER IF EXISTS quotes_account_unlink_only;
DROP TRIGGER IF EXISTS orders_account_unlink_only;
DROP TRIGGER IF EXISTS orders_insert_guard;
CREATE TRIGGER orders_insert_guard BEFORE INSERT ON orders
WHEN NEW.status <> 'awaiting_payment' OR NEW.version <> 0
BEGIN SELECT RAISE(ABORT, 'order_must_start_awaiting_payment'); END;

DROP TRIGGER IF EXISTS accounts_unlinked_frozen;
DROP TRIGGER IF EXISTS sessions_unlinked_none;
DROP TRIGGER IF EXISTS passkey_credentials_unlinked_none;
DROP TRIGGER IF EXISTS email_challenges_unlinked_none;
DROP TRIGGER IF EXISTS order_grants_unlinked_none;
DROP TRIGGER IF EXISTS data_exports_unlinked_none;
DROP TRIGGER IF EXISTS deletion_requests_unlinked_none;
DROP TRIGGER IF EXISTS quotes_unlinked_none;
DROP TRIGGER IF EXISTS drafts_unlinked_none;
DROP TRIGGER IF EXISTS connect_attempts_unlinked_none;
DROP TRIGGER IF EXISTS connect_invites_unlinked_none;
DROP TRIGGER IF EXISTS identities_unlinked_none;
DROP TRIGGER IF EXISTS accounts_unlinked_kept;
DELETE FROM accounts WHERE id = 'acc_unlinked';

ALTER TABLE orders DROP COLUMN contact_erased_at;
ALTER TABLE orders DROP COLUMN contact_erase_after;
