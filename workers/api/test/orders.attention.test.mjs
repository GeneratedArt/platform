// REL-506a (#67): needs_attention with a deadline, the address fix, the
// reprint, the operator actions and the automatic refund at the deadline.
// Mock supplier, fake payments, mock alert and analytics sinks; synthetic.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
const SKU = "SYN-GICLEE-30X40-EU";
let sup, pay;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
  W.mockDatapoints.length = 0;
});
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", OPS_ACTION_TOKEN: TOKEN };

const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const jobs = (t) => t.db.q("SELECT * FROM production_jobs WHERE order_id = ? ORDER BY seq", t.orderId);
const atts = (t) => t.db.q("SELECT * FROM order_attention WHERE order_id = ?", t.orderId);
const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ?", t.orderId);
const holdUntil = (t, jobId = t.jobId) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", jobId)[0].hold_until;
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const P = (t, jobId = t.jobId) => ({ order_id: t.orderId, job_id: jobId });
let k = 0;
const key = () => `key-${++k}-0123456789abcdef`;
const ops = (t, body, auth = `Bearer ${TOKEN}`) =>
  quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: auth ? { Authorization: auth } : {}, body }));
const fixAddress = (t, addr, idem = key()) =>
  quiet(() => t.call("POST", `/v1/orders/${t.orderId}/address`, { cookie: t.cookie, headers: { "Idempotency-Key": idem }, body: addr }));
const DE_FIX = { name: "Test Käuferin", line1: "Korrekturweg 2", line2: "", city: "Berlin", region: "", postal_code: "10117", country: "DE" };

async function addressRejected() {
  const t = await paidOrder({ env: ENV });
  sup.skus[SKU].countries = ["FR"];
  const r = await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  assert.deepEqual(r, { ended: "job_on_hold" });
  sup.skus[SKU].countries = ["DE", "FR"];
  return t;
}

test("supplier rejects the address: job held (address), order needs_attention, one attention with a deadline, order_issue + one alert, no refund", async () => {
  const t = await addressRejected();
  const [j] = jobs(t);
  assert.equal(j.state, "held");
  assert.equal(t.db.q("SELECT failure_class FROM supplier_jobs WHERE job_id = ?", j.id)[0].failure_class, "address");
  assert.equal(order(t).status, "needs_attention");
  const [a] = atts(t);
  assert.equal(a.reason, "address");
  assert.equal(a.deadline_at - a.opened_at, 120 * 3600);
  assert.equal(W.mockAlerts.filter((x) => x.key.startsWith("order_needs_attention")).length, 1);
  assert.ok(W.mockDatapoints.some((d) => d.indexes[0] === "order_issue" && d.blobs.includes("address")));
  assert.equal(refunds(t).length, 0);
  // A second open for the same order changes nothing.
  assert.equal(await quiet(() => W.openAttention(t.env, t.orderId, j.id, "other")), "exists");
  const g = await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie }));
  assert.deepEqual(g.json.order.attention, { reason: "address", deadline_at: a.deadline_at });
  assert.equal(g.json.order.actions.can_fix_address, true);
});

test("customer fixes the address (same country): one revision, snapshot unchanged, resubmitted with the new address, one supplier order", async () => {
  const t = await addressRejected();
  const snapBefore = JSON.stringify(t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId)[0]);
  const idem = key();
  const r = await fixAddress(t, DE_FIX, idem);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.attention, { state: "resolved", resolution: "resubmitted" });
  assert.equal(r.json.order.status, "in_hold");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_addresses WHERE order_id = ?", t.orderId)[0].n, 2);
  assert.equal(JSON.stringify(t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId)[0]), snapBefore);
  assert.equal(atts(t)[0].resolution, "resubmitted");
  // Replay of the same key: same answer, nothing new.
  const again = await fixAddress(t, DE_FIX, idem);
  assert.equal(again.status, 200);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_addresses WHERE order_id = ?", t.orderId)[0].n, 2);
  // The workflow runs again under the same job id with the new address.
  assert.deepEqual(await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 10)), { waiting: "supplier", stage: "accepted" });
  const orders = [...sup.orders.values()].filter((o) => o.reference === t.jobId);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].payload.recipient.line1, "Korrekturweg 2");
  assert.equal(jobs(t)[0].state, "submitted");
});

test("a different country is 422 country_change_not_allowed and changes no row; no open address attention is 409", async () => {
  const t = await addressRejected();
  const r = await fixAddress(t, { ...DE_FIX, country: "FR", postal_code: "75001" });
  assert.equal(r.status, 422);
  assert.equal(r.json.error, "country_change_not_allowed");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_addresses WHERE order_id = ?", t.orderId)[0].n, 1);
  assert.equal(atts(t)[0].resolved_at, null);
  const fresh = await paidOrder({ env: ENV });
  assert.equal((await fixAddress(fresh, DE_FIX)).status, 409);
});

test("reprint after delivery: job 2 (reprint, new id, new reference), no new charge, same key idempotent, 409 while a job is active", async () => {
  const t = await paidOrder({ env: ENV });
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  sup.advance(jobs(t)[0].supplier_order_id, "delivered");
  assert.deepEqual(await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 99)), { ended: "delivered" });
  const charges = pay.count("createCheckoutSession");
  const idem = key();
  const body = { action: "reprint", reason: "Print arrived damaged (synthetic)", idempotency_key: idem, operator: "ops-test" };
  const r = await ops(t, body);
  assert.equal(r.status, 200);
  assert.equal(r.json.job.seq, 2);
  assert.equal(r.json.job.kind, "reprint");
  const j2 = jobs(t)[1];
  assert.notEqual(j2.id, t.jobId);
  assert.deepEqual(await quiet(() => W.tick(t.env, P(t, j2.id), holdUntil(t, j2.id) + 1)), { waiting: "supplier", stage: "accepted" });
  const refs = [...sup.orders.values()].map((o) => o.reference);
  assert.deepEqual(refs.sort(), [t.jobId, j2.id].sort());
  assert.equal(pay.count("createCheckoutSession"), charges);
  const again = await ops(t, body);
  assert.deepEqual(again.json, r.json);
  assert.equal(jobs(t).length, 2);
  const busy = await ops(t, { ...body, idempotency_key: key() });
  assert.equal(busy.status, 409);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_actions WHERE order_id = ?", t.orderId)[0].n, 1);
});

async function supplierHold() {
  const t = await paidOrder({ env: ENV });
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  sup.flag(jobs(t)[0].supplier_order_id, { has_issue: true });
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 3600));
  const [a] = atts(t);
  assert.equal(a.reason, "supplier_hold");
  return { t, a };
}

test("deadline passes: the live supplier order is cancelled and confirmed, one full refund, attention auto_refunded", async () => {
  const { t, a } = await supplierHold();
  assert.deepEqual(await quiet(() => W.expireAttention(t.env, a.deadline_at - 1)), { auto_refunded: 0, cleared: 0, pending: 0, blocked: 0 });
  const r = await quiet(() => W.expireAttention(t.env, a.deadline_at + 1));
  assert.equal(r.auto_refunded, 1);
  assert.equal(atts(t)[0].resolution, "auto_refunded");
  assert.equal(refunds(t).length, 1);
  assert.equal(refunds(t)[0].amount_minor, order(t).captured_minor);
  assert.equal(pay.count("createRefund"), 1);
  assert.equal([...sup.orders.values()][0].cancelled, true);
  await quiet(() => W.expireAttention(t.env, a.deadline_at + 999));
  assert.equal(refunds(t).length, 1);
});

test("deadline passes but the supplier refuses the cancel: no refund, row stays open, one attention_deadline_blocked page", async () => {
  const { t, a } = await supplierHold();
  sup.advance(jobs(t)[0].supplier_order_id, "in_production");
  await quiet(() => W.expireAttention(t.env, a.deadline_at + 1));
  await quiet(() => W.expireAttention(t.env, a.deadline_at + 400));
  assert.equal(refunds(t).length, 0);
  assert.equal(atts(t)[0].resolved_at, null);
  const blocked = W.mockAlerts.filter((x) => x.key.startsWith("attention_deadline_blocked"));
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].severity, "page");
});

test("deadline on a held job with no supplier order: job closed, one auto refund", async () => {
  const t = await addressRejected();
  const a = atts(t)[0];
  await quiet(() => W.expireAttention(t.env, a.deadline_at + 1));
  assert.equal(jobs(t)[0].state, "cancelled");
  assert.equal(refunds(t).length, 1);
  assert.equal(refunds(t)[0].reason, "attention_timeout");
  assert.equal(order(t).status, "refund_pending");
});

test("operator routes: 401 without or with a wrong token, 503 unset; actions are recorded once and order_actions is append-only", async () => {
  const t = await addressRejected();
  const body = { action: "extend_deadline", reason: "Customer asked for time (synthetic)", idempotency_key: key(), operator: "ops-test", params: { hours: 24 } };
  assert.equal((await ops(t, body, null)).status, 401);
  assert.equal((await ops(t, body, "Bearer wrong-token-0123456789abcdef0123456789xx")).status, 401);
  const list = await quiet(() => t.call("GET", "/v1/internal/orders/attention", { headers: { Authorization: `Bearer ${TOKEN}` } }));
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1);
  assert.ok(!JSON.stringify(list.json).includes("Musterstraße"));
  const before = atts(t)[0].deadline_at;
  const r = await ops(t, body);
  assert.equal(r.status, 200);
  assert.equal(atts(t)[0].deadline_at, before + 24 * 3600);
  assert.equal((await ops(t, { ...body, reason: "short" })).status, 400);
  const rows = t.db.q("SELECT * FROM order_actions WHERE order_id = ?", t.orderId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, body.reason);
  assert.throws(() => t.db.raw.prepare("UPDATE order_actions SET reason = 'x'").run(), /append_only/);
  assert.throws(() => t.db.raw.prepare("DELETE FROM order_actions").run(), /append_only/);
  delete t.env.OPS_ACTION_TOKEN;
  assert.equal((await ops(t, { ...body, idempotency_key: key() })).status, 503);
});

test("operator refund: above captured minus refunded is 409; on an open dispute 409; a partial refund is recorded", async () => {
  const t = await addressRejected();
  const cap = order(t).captured_minor;
  const base = { action: "refund", reason: "Goodwill partial refund (synthetic)", operator: "ops-test" };
  const part = await ops(t, { ...base, idempotency_key: key(), params: { amount_minor: 100 } });
  assert.equal(part.status, 200);
  assert.equal(part.json.result, "refund_requested");
  const over = await ops(t, { ...base, idempotency_key: key(), params: { amount_minor: cap } });
  assert.equal(over.status, 409);
  assert.equal(over.json.detail, "amount_exceeds_remaining");
  const d = pay.dispute(order(t).payment_intent_id);
  await quiet(() => W.applyDisputeEvent(t.env, d));
  const disp = await ops(t, { ...base, idempotency_key: key(), params: { amount_minor: 50 } });
  assert.equal(disp.status, 409);
  assert.equal(disp.json.detail, "dispute_open");
  assert.equal(refunds(t).length, 1);
});

test("operator resubmit after the address is fixed elsewhere; a supplier hold that clears resolves as cleared", async () => {
  const t = await addressRejected();
  const r = await ops(t, { action: "resubmit", reason: "Supplier fixed the data (synthetic)", idempotency_key: key(), operator: "ops-test" });
  assert.equal(r.status, 200);
  assert.equal(atts(t)[0].resolution, "resubmitted");
  const { t: t2 } = await supplierHold();
  sup.flag(jobs(t2)[0].supplier_order_id, { has_issue: false });
  await quiet(() => W.tick(t2.env, P(t2), holdUntil(t2) + 7200));
  assert.equal(atts(t2)[0].resolution, "cleared");
});
