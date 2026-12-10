// REL-400 (#58): order schema invariants on the node:sqlite D1 shim.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { consumerMigrationsDir } from "./helpers/d1.mjs";
import { commerceDb, seedOrder, driveTo, loadCommerce, quoteRow, insertQuoteRow } from "./fixtures/commerce/builders.mjs";
import { seedAccount } from "./helpers/env.mjs";

const C = await loadCommerce();
const NEW_TABLES = ["order_transitions", "orders", "order_snapshots", "order_addresses", "order_events", "checkout_attempts", "production_jobs", "webhook_events", "refunds"];

function fresh() {
  const db = commerceDb({ withProofs: false });
  return { db, account: seedAccount(db) };
}

test("migrations apply; foreign_key_check is clean; the 0033 down leaves nothing of this issue", async () => {
  const { db, account } = fresh();
  await seedOrder(db, account);
  assert.deepEqual(db.q("PRAGMA foreign_key_check"), []);
  // Later migrations depend on 0033: undo them first, newest first.
  const empty = commerceDb({ withProofs: false });
  const downs = readdirSync(join(consumerMigrationsDir, "down")).filter((f) => f >= "0033" && f.endsWith(".down.sql")).sort().reverse();
  for (const f of downs) empty.raw.exec(readFileSync(join(consumerMigrationsDir, "down", f), "utf8"));
  const left = empty.q("SELECT name FROM sqlite_master WHERE name LIKE 'order%' OR name LIKE 'checkout%' OR name LIKE 'production%' OR name LIKE 'webhook%' OR name LIKE 'refund%'")
    // order_lookups* belongs to REL-105 (#78, consumer 0011), not to 0033.
    .filter((r) => !r.name.startsWith("order_lookups"));
  assert.deepEqual(left, []);
  assert.ok(empty.q("SELECT name FROM sqlite_master WHERE name = 'quotes'").length === 1, "earlier tables untouched");
});

test("snapshot: creation columns immutable; payment facts set once with sealed_at; then sealed", async () => {
  const { db, account } = fresh();
  const { orderId } = await seedOrder(db, account);
  for (const col of ["total_minor", "ship_to_json", "master_sha256", "terms_version", "supplier_sku", "created_at"]) {
    assert.throws(() => db.raw.prepare(`UPDATE order_snapshots SET ${col} = ${col} WHERE order_id = ?`).run(orderId), /snapshot_immutable/, col);
  }
  assert.throws(() => db.raw.prepare("UPDATE order_snapshots SET payment_intent_id = 'pi_x' WHERE order_id = ?").run(orderId), /snapshot_seal_required/);
  const [r] = await db.batch([C.sealSnapshotStatement(db, { orderId, checkoutSessionId: "cs_1", paymentIntentId: "pi_1", amountPaidMinor: 1345, taxIncludedMinor: 215, now: 5 })]);
  assert.equal(r.meta.changes, 1);
  // Second seal: the WHERE sealed_at IS NULL guard makes it a no-op, and a raw write raises.
  const [r2] = await db.batch([C.sealSnapshotStatement(db, { orderId, checkoutSessionId: "cs_2", paymentIntentId: "pi_2", amountPaidMinor: 1, taxIncludedMinor: 0, now: 6 })]);
  assert.equal(r2.meta.changes, 0);
  assert.throws(() => db.raw.prepare("UPDATE order_snapshots SET amount_paid_minor = 1 WHERE order_id = ?").run(orderId), /snapshot_sealed/);
  assert.throws(() => db.raw.prepare("DELETE FROM order_snapshots WHERE order_id = ?").run(orderId), /order_not_terminal/);
  assert.equal(db.q("SELECT payment_intent_id p FROM order_snapshots WHERE order_id = ?", orderId)[0].p, "pi_1");
});

test("snapshot total must equal item + shipping; tax inclusive only", async () => {
  const { db, account } = fresh();
  await assert.rejects(seedOrder(db, account, { snapshot: { total_minor: 1 } }), /CHECK/);
  await assert.rejects(seedOrder(db, account, { snapshot: { tax_behavior: "exclusive" } }), /CHECK/);
});

test("order_events and order_addresses are append-only", async () => {
  const { db, account } = fresh();
  const { orderId } = await seedOrder(db, account);
  assert.throws(() => db.raw.prepare("UPDATE order_events SET kind = 'note' WHERE order_id = ?").run(orderId), /append_only/);
  assert.throws(() => db.raw.prepare("DELETE FROM order_events WHERE order_id = ?").run(orderId), /append_only/);
  assert.throws(() => db.raw.prepare("UPDATE order_addresses SET reason = 'x' WHERE order_id = ?").run(orderId), /append_only/);
  db.raw.prepare("INSERT INTO order_addresses (order_id, seq, ship_to_json, reason, actor, created_at) VALUES (?, 2, '{}', 'fix', 'ops', 1)").run(orderId);
  assert.throws(() => db.raw.prepare("INSERT INTO order_addresses (order_id, seq, ship_to_json, reason, actor, created_at) VALUES (?, 2, '{}', 'fix', 'ops', 1)").run(orderId), /UNIQUE|PRIMARY/);
});

test("checkout attempts: one creating/open per order; key is checkout:{order}:{n}; quote_id unique per order", async () => {
  const { db, account } = fresh();
  const { orderId, quoteId } = await seedOrder(db, account);
  await db.batch([C.insertAttemptStatement(db, { id: "ca_1", orderId, attemptNo: 1, provider: "fake", now: 1 })]);
  await assert.rejects(db.batch([C.insertAttemptStatement(db, { id: "ca_2", orderId, attemptNo: 2, provider: "fake", now: 1 })]), /UNIQUE/);
  db.raw.prepare("UPDATE checkout_attempts SET status = 'expired' WHERE id = 'ca_1'").run();
  await db.batch([C.insertAttemptStatement(db, { id: "ca_2", orderId, attemptNo: 2, provider: "fake", now: 1 })]);
  assert.equal(db.q("SELECT idempotency_key k FROM checkout_attempts WHERE id = 'ca_2'")[0].k, `checkout:${orderId}:2`);
  assert.throws(
    () => db.raw.prepare("INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, idempotency_key, status, created_at) VALUES ('ca_3', ?, 3, 'fake', 'other', 'expired', 1)").run(orderId),
    /CHECK/,
  );
  // Two orders cannot share a quote.
  const o2 = C.newId("ord");
  await assert.rejects(
    db.batch(C.createOrderStatements(db, { id: o2, publicNumber: C.newPublicNumber(), accountId: account, pieceId: null, quoteId, clientIdempotencyKey: "other", snapshot: (await import("./fixtures/commerce/builders.mjs")).snapshotFor(quoteRow(account, "pf")), now: 1 })),
    /UNIQUE/,
  );
  assert.equal(db.q("SELECT count(*) n FROM orders")[0].n, 1, "failed batch left no partial order");
});

test("production jobs: one active per order; reprint seq 2 after delivery; (order, seq) unique", async () => {
  const { db, account } = fresh();
  const { orderId } = await seedOrder(db, account);
  await db.batch([C.insertJobStatement(db, { id: "job_1", orderId, seq: 1, supplier: "mock", createdBy: "workflow", now: 1 })]);
  await assert.rejects(db.batch([C.insertJobStatement(db, { id: "job_2", orderId, seq: 2, supplier: "mock", createdBy: "ops", now: 1 })]), /UNIQUE/);
  db.raw.prepare("UPDATE production_jobs SET state = 'delivered' WHERE id = 'job_1'").run();
  await db.batch([C.insertJobStatement(db, { id: "job_2", orderId, seq: 2, supplier: "mock", createdBy: "ops", actionKey: "act_1", now: 1 })]);
  assert.equal(db.q("SELECT kind FROM production_jobs WHERE id = 'job_2'")[0].kind, "reprint");
  db.raw.prepare("UPDATE production_jobs SET state = 'failed' WHERE id = 'job_2'").run();
  await assert.rejects(db.batch([C.insertJobStatement(db, { id: "job_3", orderId, seq: 2, supplier: "mock", createdBy: "ops", now: 1 })]), /UNIQUE/);
  assert.throws(
    () => db.raw.prepare("INSERT INTO production_jobs (id, order_id, seq, kind, state, supplier, created_by, created_at, updated_at) VALUES ('j', ?, 3, 'original', 'queued', 'mock', 'x', 1, 1)").run(orderId),
    /CHECK/,
  );
});

test("refunds: sum per payment intent capped at captured; failed rows do not count; dedupe and reopen guarded", async () => {
  const { db, account } = fresh();
  const { orderId } = await seedOrder(db, account);
  const r = (id, amount, extra = {}) =>
    C.insertRefundStatement(db, { id, order_id: orderId, payment_intent_id: "pi_1", payment_captured_minor: 10000, amount_minor: amount, currency: "EUR", reason: "ops", dedupe_key: null, requested_by: "ops", created_at: 1, ...extra });
  await db.batch([r("rf_1", 6000)]);
  await db.batch([r("rf_2", 4000)]);
  await assert.rejects(db.batch([r("rf_3", 1)]), /refund_exceeds_captured/);
  db.raw.prepare("UPDATE refunds SET state = 'failed' WHERE id = 'rf_2'").run();
  await db.batch([r("rf_4", 4000)]);
  assert.throws(() => db.raw.prepare("UPDATE refunds SET state = 'pending' WHERE id = 'rf_2'").run(), /refund_closed/);
  // Another intent on the same order has its own cap (surplus second payment).
  await db.batch([r("rf_5", 1345, { payment_intent_id: "pi_2", payment_captured_minor: 1345, dedupe_key: "auto:pi_2", reason: "duplicate_payment" })]);
  await assert.rejects(db.batch([r("rf_6", 1, { payment_intent_id: "pi_3", payment_captured_minor: 100, dedupe_key: "auto:pi_2" })]), /UNIQUE/);
  assert.equal(db.q("SELECT idempotency_key k FROM refunds WHERE id = 'rf_1'")[0].k, "refund:rf_1");
});

test("webhook inbox: the same (provider, event_id) twice changes zero rows the second time", async () => {
  const { db } = fresh();
  const stmt = () => C.recordWebhookStatement(db, { provider: "fake", eventId: "evt_1", type: "checkout.session.completed", objectId: "cs_1", now: 1 });
  const [a] = await db.batch([stmt()]);
  const [b] = await db.batch([stmt()]);
  assert.equal(a.meta.changes, 1);
  assert.equal(b.meta.changes, 0);
});

test("public numbers are random, GA- prefixed, without I L O U", () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const n = C.newPublicNumber();
    assert.match(n, /^GA-[0-9A-HJKMNP-TV-Z]{10}$/);
    seen.add(n);
  }
  assert.equal(seen.size, 500);
});

// Leak scan, schema part (REL-510a #40 owns the full harness): every column
// in this issue's tables is on an explicit allow-list, and none can hold a
// recipe, a kept/preview number or a window time.
const ALLOWED = {
  order_transitions: "from_status to_status",
  orders: "id public_number account_id piece_id proof_id quote_id status resume_status currency total_minor captured_minor refunded_minor payment_intent_id current_attempt_no client_idempotency_key hold_until paid_at cancelled_at shipped_at delivered_at dispute_outcome version created_at updated_at contact_erase_after contact_erased_at",
  order_snapshots: "order_id variant_id product_title size_label supplier supplier_sku region currency item_minor shipping_minor shipping_method tax_behavior total_minor delivery_days_min delivery_days_max proof_id proof_version crop_json master_id master_key ordered_master_key master_sha256 master_width_px master_height_px master_format renderer_version engine_version ship_to_json contact_email terms_version terms_text_sha256 print_consent_event_id supplier_cost_json created_at sealed_at checkout_session_id payment_intent_id amount_paid_minor tax_included_minor",
  order_addresses: "order_id seq ship_to_json reason actor created_at",
  order_events: "id order_id seq kind from_status to_status actor_kind actor_ref detail_json created_at",
  checkout_attempts: "id order_id attempt_no provider session_id idempotency_key status expires_at created_at closed_at",
  production_jobs: "id order_id seq kind state attempt supplier supplier_order_id address_seq artwork_token_hash tracking_json last_error_code created_by action_idempotency_key created_at updated_at",
  webhook_events: "provider event_id type object_id order_id received_at processed_at outcome",
  refunds: "id order_id payment_intent_id payment_captured_minor amount_minor currency reason state provider_refund_id idempotency_key dedupe_key requested_by failure_code created_at updated_at",
};

test("leak scan (schema): columns match the allow-list; no recipe, kept number or window column", () => {
  const { db } = fresh();
  for (const t of NEW_TABLES) {
    const cols = db.q(`PRAGMA table_info(${t})`).map((c) => c.name);
    assert.deepEqual(cols, ALLOWED[t].split(" "), t);
    for (const c of cols) assert.doesNotMatch(c, /recipe|seed|kept|preview|window|signal|params/, `${t}.${c}`);
  }
});
