-- REL-309 (#77) × REL-400 (#58): what account deletion needs from the
-- order tables, without loosening the accounting records. No table is
-- rebuilt.
--
-- 1. The delivery contact becomes erasable in place. The snapshot and the
--    append-only address revisions keep their guards, with one exception.
--    On a terminal order (delivered, cancelled or refunded), ship_to_json
--    may become exactly {"erased":1,"country":<the same country>} and
--    contact_email NULL, with every other column unchanged. Amounts, tax,
--    print spec, master sha256, terms and payment facts stay immutable.
--    The country is kept for the tax record until counsel (#27) says
--    which fields the tax records need. Code: src/orders/contact.ts.
--    orders.contact_erased_at is stamped once and never cleared;
--    orders.contact_erase_after is for the caller's schedule.
--
-- 2. Unlinking a deleted account. orders.account_id stays NOT NULL: making
--    it nullable needs `orders` rebuilt, and with child rows present SQLite's
--    deferred foreign-key counter refuses that rebuild at COMMIT (see
--    test/orders.contact.test.mjs). An unlinked order, and the quote it was
--    priced from, point instead at one reserved account, 'acc_unlinked':
--    - it has no identity, session, email or piece;
--    - it is never deleted;
--    - it can place no order;
--    - an order moves to it only after its contact is erased, and never
--      back or anywhere else.
--    The deleted person's account row can then go. quotes.account_id is ON
--    DELETE CASCADE (0032), so their unordered quotes go with it, and
--    nothing links the kept orders to that person.
--
-- Timing (REPRINT_WINDOW_DAYS, owner) and the decision to erase belong to
-- the caller (S06's deferred phase). Nothing here erases anything itself.

ALTER TABLE orders ADD COLUMN contact_erase_after INTEGER;
ALTER TABLE orders ADD COLUMN contact_erased_at INTEGER;

-- The reserved row itself is created by the first unlink (src/orders/contact.ts),
-- so a database that never unlinks has no extra account.

CREATE TRIGGER accounts_unlinked_kept BEFORE DELETE ON accounts
WHEN OLD.id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER identities_unlinked_none BEFORE INSERT ON identities
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

-- Nothing may act as the reserved account: no update (deletion_state would
-- send it through S06's deletion run), no session, passkey, sign-in
-- challenge, grant, export, deletion request, quote, draft or connection.
CREATE TRIGGER accounts_unlinked_frozen BEFORE UPDATE ON accounts
WHEN OLD.id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER sessions_unlinked_none BEFORE INSERT ON sessions
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER passkey_credentials_unlinked_none BEFORE INSERT ON passkey_credentials
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER email_challenges_unlinked_none BEFORE INSERT ON email_challenges
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER order_grants_unlinked_none BEFORE INSERT ON order_grants
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER data_exports_unlinked_none BEFORE INSERT ON data_exports
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER deletion_requests_unlinked_none BEFORE INSERT ON deletion_requests
WHEN NEW.account_ref = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER quotes_unlinked_none BEFORE INSERT ON quotes
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER drafts_unlinked_none BEFORE INSERT ON drafts
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER connect_attempts_unlinked_none BEFORE INSERT ON connect_attempts
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

CREATE TRIGGER connect_invites_unlinked_none BEFORE INSERT ON connect_invites
WHEN NEW.account_id = 'acc_unlinked'
BEGIN SELECT RAISE(ABORT, 'reserved_account'); END;

DROP TRIGGER orders_insert_guard;
CREATE TRIGGER orders_insert_guard BEFORE INSERT ON orders
WHEN NEW.status <> 'awaiting_payment' OR NEW.version <> 0 OR NEW.account_id = 'acc_unlinked'
  OR NEW.contact_erased_at IS NOT NULL OR NEW.contact_erase_after IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'order_must_start_awaiting_payment'); END;

-- Unlink only: to the reserved account, after the contact is erased.
CREATE TRIGGER orders_account_unlink_only BEFORE UPDATE OF account_id ON orders
WHEN NEW.account_id IS NOT OLD.account_id
  AND (NEW.account_id <> 'acc_unlinked' OR OLD.contact_erased_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'account_unlink_only'); END;

-- A quote follows its order to the reserved account and moves no other way.
CREATE TRIGGER quotes_account_unlink_only BEFORE UPDATE OF account_id ON quotes
WHEN NEW.account_id IS NOT OLD.account_id
  AND (NEW.account_id <> 'acc_unlinked'
       OR NOT EXISTS (SELECT 1 FROM orders WHERE quote_id = OLD.id AND account_id = 'acc_unlinked'))
BEGIN SELECT RAISE(ABORT, 'account_unlink_only'); END;

-- contact_erased_at is set once, on a terminal order, and never cleared.
CREATE TRIGGER orders_contact_erased_once BEFORE UPDATE OF contact_erased_at ON orders
WHEN NEW.contact_erased_at IS NOT OLD.contact_erased_at
  AND (OLD.contact_erased_at IS NOT NULL OR NEW.contact_erased_at IS NULL OR OLD.status NOT IN ('delivered', 'cancelled', 'refunded'))
BEGIN SELECT RAISE(ABORT, 'contact_erasure_invalid'); END;

DROP TRIGGER order_snapshots_immutable;
CREATE TRIGGER order_snapshots_immutable BEFORE UPDATE OF
  order_id, variant_id, product_title, size_label, supplier, supplier_sku, region, currency,
  item_minor, shipping_minor, shipping_method, tax_behavior, total_minor, delivery_days_min,
  delivery_days_max, proof_id, proof_version, crop_json, master_id, master_key, ordered_master_key,
  master_sha256, master_width_px, master_height_px, master_format, renderer_version, engine_version,
  ship_to_json, contact_email, terms_version, terms_text_sha256, print_consent_event_id,
  supplier_cost_json, created_at
ON order_snapshots
WHEN NOT (
    NEW.contact_email IS NULL
    AND json_extract(OLD.ship_to_json, '$.erased') IS NULL
    AND NEW.ship_to_json = json_object('erased', 1, 'country', json_extract(OLD.ship_to_json, '$.country'))
    AND (SELECT status FROM orders WHERE id = OLD.order_id) IN ('delivered', 'cancelled', 'refunded')
    AND NEW.order_id IS OLD.order_id
    AND NEW.variant_id IS OLD.variant_id
    AND NEW.product_title IS OLD.product_title
    AND NEW.size_label IS OLD.size_label
    AND NEW.supplier IS OLD.supplier
    AND NEW.supplier_sku IS OLD.supplier_sku
    AND NEW.region IS OLD.region
    AND NEW.currency IS OLD.currency
    AND NEW.item_minor IS OLD.item_minor
    AND NEW.shipping_minor IS OLD.shipping_minor
    AND NEW.shipping_method IS OLD.shipping_method
    AND NEW.tax_behavior IS OLD.tax_behavior
    AND NEW.total_minor IS OLD.total_minor
    AND NEW.delivery_days_min IS OLD.delivery_days_min
    AND NEW.delivery_days_max IS OLD.delivery_days_max
    AND NEW.proof_id IS OLD.proof_id
    AND NEW.proof_version IS OLD.proof_version
    AND NEW.crop_json IS OLD.crop_json
    AND NEW.master_id IS OLD.master_id
    AND NEW.master_key IS OLD.master_key
    AND NEW.ordered_master_key IS OLD.ordered_master_key
    AND NEW.master_sha256 IS OLD.master_sha256
    AND NEW.master_width_px IS OLD.master_width_px
    AND NEW.master_height_px IS OLD.master_height_px
    AND NEW.master_format IS OLD.master_format
    AND NEW.renderer_version IS OLD.renderer_version
    AND NEW.engine_version IS OLD.engine_version
    AND NEW.terms_version IS OLD.terms_version
    AND NEW.terms_text_sha256 IS OLD.terms_text_sha256
    AND NEW.print_consent_event_id IS OLD.print_consent_event_id
    AND NEW.supplier_cost_json IS OLD.supplier_cost_json
    AND NEW.created_at IS OLD.created_at
    AND NEW.sealed_at IS OLD.sealed_at
    AND NEW.checkout_session_id IS OLD.checkout_session_id
    AND NEW.payment_intent_id IS OLD.payment_intent_id
    AND NEW.amount_paid_minor IS OLD.amount_paid_minor
    AND NEW.tax_included_minor IS OLD.tax_included_minor
  )
BEGIN SELECT RAISE(ABORT, 'snapshot_immutable'); END;

DROP TRIGGER order_snapshots_sealed;
CREATE TRIGGER order_snapshots_sealed BEFORE UPDATE ON order_snapshots
WHEN OLD.sealed_at IS NOT NULL AND NOT (
    NEW.contact_email IS NULL
    AND json_extract(OLD.ship_to_json, '$.erased') IS NULL
    AND NEW.ship_to_json = json_object('erased', 1, 'country', json_extract(OLD.ship_to_json, '$.country'))
    AND (SELECT status FROM orders WHERE id = OLD.order_id) IN ('delivered', 'cancelled', 'refunded')
    AND NEW.order_id IS OLD.order_id
    AND NEW.variant_id IS OLD.variant_id
    AND NEW.product_title IS OLD.product_title
    AND NEW.size_label IS OLD.size_label
    AND NEW.supplier IS OLD.supplier
    AND NEW.supplier_sku IS OLD.supplier_sku
    AND NEW.region IS OLD.region
    AND NEW.currency IS OLD.currency
    AND NEW.item_minor IS OLD.item_minor
    AND NEW.shipping_minor IS OLD.shipping_minor
    AND NEW.shipping_method IS OLD.shipping_method
    AND NEW.tax_behavior IS OLD.tax_behavior
    AND NEW.total_minor IS OLD.total_minor
    AND NEW.delivery_days_min IS OLD.delivery_days_min
    AND NEW.delivery_days_max IS OLD.delivery_days_max
    AND NEW.proof_id IS OLD.proof_id
    AND NEW.proof_version IS OLD.proof_version
    AND NEW.crop_json IS OLD.crop_json
    AND NEW.master_id IS OLD.master_id
    AND NEW.master_key IS OLD.master_key
    AND NEW.ordered_master_key IS OLD.ordered_master_key
    AND NEW.master_sha256 IS OLD.master_sha256
    AND NEW.master_width_px IS OLD.master_width_px
    AND NEW.master_height_px IS OLD.master_height_px
    AND NEW.master_format IS OLD.master_format
    AND NEW.renderer_version IS OLD.renderer_version
    AND NEW.engine_version IS OLD.engine_version
    AND NEW.terms_version IS OLD.terms_version
    AND NEW.terms_text_sha256 IS OLD.terms_text_sha256
    AND NEW.print_consent_event_id IS OLD.print_consent_event_id
    AND NEW.supplier_cost_json IS OLD.supplier_cost_json
    AND NEW.created_at IS OLD.created_at
    AND NEW.sealed_at IS OLD.sealed_at
    AND NEW.checkout_session_id IS OLD.checkout_session_id
    AND NEW.payment_intent_id IS OLD.payment_intent_id
    AND NEW.amount_paid_minor IS OLD.amount_paid_minor
    AND NEW.tax_included_minor IS OLD.tax_included_minor
  )
BEGIN SELECT RAISE(ABORT, 'snapshot_sealed'); END;

DROP TRIGGER order_addresses_no_update;
CREATE TRIGGER order_addresses_no_update BEFORE UPDATE ON order_addresses
WHEN NOT (
    json_extract(OLD.ship_to_json, '$.erased') IS NULL
    AND NEW.ship_to_json = json_object('erased', 1, 'country', json_extract(OLD.ship_to_json, '$.country'))
    AND (SELECT status FROM orders WHERE id = OLD.order_id) IN ('delivered', 'cancelled', 'refunded')
    AND NEW.order_id IS OLD.order_id AND NEW.seq IS OLD.seq AND NEW.reason IS OLD.reason
    AND NEW.actor IS OLD.actor AND NEW.created_at IS OLD.created_at
  )
BEGIN SELECT RAISE(ABORT, 'append_only'); END;
