-- 0054: deletion faults from the review of 23 December 2026 (REL-309 #77).
-- Consumer database only. Apply before the Worker that needs it is deployed.
--
-- 1. When a guest's consents joined an account (consumer/merge.ts). NULL for
--    merges from before this migration and for principals that never moved.
ALTER TABLE consent_principals ADD COLUMN merged_at INTEGER;

-- 2. The guards of 0047, with one more finished state: a lost dispute with no
--    other dispute open (FINISHED_SQL in src/orders/state.ts). The order stays
--    `disputed`, so its contact could never be erased. Nothing else differs.
DROP TRIGGER orders_contact_erased_once;
CREATE TRIGGER orders_contact_erased_once BEFORE UPDATE OF contact_erased_at ON orders
WHEN NEW.contact_erased_at IS NOT OLD.contact_erased_at
  AND (OLD.contact_erased_at IS NOT NULL OR NEW.contact_erased_at IS NULL OR NOT (OLD.status IN ('delivered', 'cancelled', 'refunded')
       OR (OLD.status = 'disputed' AND OLD.dispute_outcome = 'lost'
           AND NOT EXISTS (SELECT 1 FROM disputes x WHERE x.order_id = OLD.id AND x.closed_at IS NULL))))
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
    AND EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND (o.status IN ('delivered', 'cancelled', 'refunded')
         OR (o.status = 'disputed' AND o.dispute_outcome = 'lost'
             AND NOT EXISTS (SELECT 1 FROM disputes x WHERE x.order_id = o.id AND x.closed_at IS NULL))))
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
    AND EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND (o.status IN ('delivered', 'cancelled', 'refunded')
         OR (o.status = 'disputed' AND o.dispute_outcome = 'lost'
             AND NOT EXISTS (SELECT 1 FROM disputes x WHERE x.order_id = o.id AND x.closed_at IS NULL))))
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
    AND EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND (o.status IN ('delivered', 'cancelled', 'refunded')
         OR (o.status = 'disputed' AND o.dispute_outcome = 'lost'
             AND NOT EXISTS (SELECT 1 FROM disputes x WHERE x.order_id = o.id AND x.closed_at IS NULL))))
    AND NEW.order_id IS OLD.order_id AND NEW.seq IS OLD.seq AND NEW.reason IS OLD.reason
    AND NEW.actor IS OLD.actor AND NEW.created_at IS OLD.created_at
  )
BEGIN SELECT RAISE(ABORT, 'append_only'); END;
