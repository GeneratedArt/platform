// REL-506a (#67): needs_attention with a deadline, the address fix, the
// reprint, the operator actions and the automatic refund at the deadline.
// Mock supplier, fake payments, mock alert and analytics sinks; synthetic.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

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
  assert.deepEqual(g.json.order.attention, { reason: "address", cause: "refused", deadline_at: a.deadline_at });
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

test("each resubmission starts its own run, also when the address does not change", async () => {
  const t = await addressRejected();
  const created = [];
  t.env.ORDER_WORKFLOW = {
    async create({ id }) {
      if (created.includes(id)) throw new Error("instance already exists");
      created.push(id);
    },
  };
  const again = () => ops(t, { action: "resubmit", reason: "Try the supplier again (synthetic)", idempotency_key: key(), operator: "ops-test" });
  assert.equal((await again()).status, 200);
  sup.skus[SKU].countries = ["FR"];
  assert.deepEqual(await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 10)), { ended: "job_on_hold" });
  assert.equal((await again()).status, 200);
  assert.equal(created.length, 2, "the second resubmission is not taken for the first one's run");
  assert.equal(t.db.q("SELECT workflow_instance_id id FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].id, created[1]);
  for (const id of created) assert.match(id, /^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/);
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

const actions = (t) => t.db.q("SELECT * FROM order_actions WHERE order_id = ?", t.orderId);
// Every row of every consumer table, by table.
function wholeDb(t) {
  const names = t.db.q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
  return Object.fromEntries(names.map((n) => [n, t.db.q(`SELECT * FROM "${n}"`).map((r) => ({ ...r }))]));
}

test("reprint while job 1 itself is active (queued, then with the supplier) is 409 job_active and creates nothing", async () => {
  const t = await paidOrder({ env: ENV });
  const reprint = () => ops(t, { action: "reprint", reason: "Asked too early (synthetic)", idempotency_key: key(), operator: "ops-test" });
  for (const state of ["queued", "submitted"]) {
    assert.equal(jobs(t)[0].state, state);
    const before = wholeDb(t);
    const r = await reprint();
    assert.deepEqual([r.status, r.json.detail], [409, "job_active"], state);
    assert.deepEqual(wholeDb(t), before, state);
    if (state === "queued") await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  }
  assert.equal(jobs(t).length, 1);
});

test("a country change changes nothing in the database but the attempt counter", async () => {
  const t = await addressRejected();
  const before = wholeDb(t);
  const r = await fixAddress(t, { ...DE_FIX, country: "FR", postal_code: "75001" });
  assert.deepEqual([r.status, r.json.error], [422, "country_change_not_allowed"]);
  assert.equal(before.order_attention[0].address_tries, 0);
  before.order_attention[0].address_tries = 1;
  assert.deepEqual(wholeDb(t), before);
});

test("address route: 422 invalid_address names the field; the fourth attempt is 429 even when valid, and changes nothing", async () => {
  const t = await addressRejected();
  for (let i = 1; i <= 3; i++) {
    const r = await fixAddress(t, { ...DE_FIX, postal_code: "1011" });
    assert.deepEqual([r.status, r.json.error, r.json.fields], [422, "invalid_address", [{ field: "postal_code", code: "invalid_format" }]]);
    assert.equal(atts(t)[0].address_tries, i);
  }
  const before = wholeDb(t);
  const r = await fixAddress(t, DE_FIX);
  assert.deepEqual([r.status, r.json.error], [429, "rate_limited"]);
  assert.deepEqual(wholeDb(t), before);
  assert.equal(jobs(t)[0].state, "held");
});

test("both operator routes: 401 without or with a wrong token, 503 with the secret unset; nothing is written", async () => {
  const t = await addressRejected();
  const body = { action: "extend_deadline", reason: "Customer asked for time (synthetic)", idempotency_key: key(), operator: "ops-test", params: { hours: 24 } };
  const routes = {
    GET: (auth) => quiet(() => t.call("GET", "/v1/internal/orders/attention", { origin: null, headers: auth ? { Authorization: auth } : {} })),
    POST: (auth) => ops(t, body, auth),
  };
  const wrong = `Bearer ${TOKEN.slice(0, -1)}x`; // same length, last character differs
  const before = wholeDb(t);
  for (const [name, call] of Object.entries(routes)) {
    for (const auth of [null, wrong, "Bearer short", `Basic ${TOKEN}`, TOKEN]) {
      const r = await call(auth);
      assert.deepEqual([r.status, r.json.error, r.json.items], [401, "unauthorized", undefined], `${name} ${auth}`);
    }
  }
  delete t.env.OPS_ACTION_TOKEN;
  for (const [name, call] of Object.entries(routes)) for (const auth of [null, `Bearer ${TOKEN}`]) {
    assert.equal((await call(auth)).status, 503, `${name} unset`);
  }
  assert.deepEqual(wholeDb(t), before);
  t.env.OPS_ACTION_TOKEN = TOKEN;
  for (const [name, call] of Object.entries(routes)) assert.equal((await call(`Bearer ${TOKEN}`)).status, 200, name);
});

test("every accepted operator action writes exactly one order_actions row with its reason; a replay writes none", async () => {
  const delivered = async () => {
    const t = await paidOrder({ env: ENV });
    await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
    sup.advance(jobs(t)[0].supplier_order_id, "delivered");
    await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 99));
    return t;
  };
  const table = [
    ["resubmit", addressRejected, undefined, "resubmitted", (t) => assert.equal(jobs(t)[0].state, "queued")],
    ["reprint", delivered, undefined, "reprinted", (t) => assert.equal(jobs(t).length, 2)],
    ["refund", addressRejected, { amount_minor: 100 }, "refund_requested", (t) => assert.equal(refunds(t)[0].amount_minor, 100)],
    ["refund", addressRejected, undefined, "refund_requested", (t) => assert.equal(refunds(t)[0].amount_minor, order(t).captured_minor)],
    ["close_job", addressRejected, undefined, "job_closed", (t) => assert.equal(jobs(t)[0].state, "cancelled")],
    ["extend_deadline", addressRejected, { hours: 5 }, "deadline_extended", (t) => assert.equal(atts(t)[0].deadline_at - atts(t)[0].opened_at, 125 * 3600)],
  ];
  // The table covers every action the schema accepts.
  const ddl = (await addressRejected()).db.q("SELECT sql FROM sqlite_master WHERE name = 'order_actions'")[0].sql;
  const known = [.../action IN \(([^)]*)\)/.exec(ddl)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(table.map((x) => x[0]))].sort(), known.sort());
  for (const [i, [action, make, params, result, effect]] of table.entries()) {
    const t = await make();
    const body = { action, reason: `Reason ${i} for ${action} (synthetic)`, idempotency_key: key(), operator: `ops-${i}`, ...(params ? { params } : {}) };
    const r = await ops(t, body);
    assert.deepEqual([r.status, r.json.result], [200, result], `${action}: ${r.text}`);
    effect(t);
    assert.deepEqual((await ops(t, body)).json, r.json, action);
    const rows = actions(t);
    assert.equal(rows.length, 1, action);
    const { action: a, reason, operator, idempotency_key, params_json, result: stored } = rows[0];
    assert.deepEqual([a, reason, operator, idempotency_key, JSON.parse(params_json), JSON.parse(stored)], [action, body.reason, body.operator, body.idempotency_key, params ?? {}, r.json]);
    effect(t);
  }
});

test("operator refund on an order disputed by a signed webhook is 409 dispute_open: no refund, no supplier cancel, no action row", async () => {
  // Once with a held job, once with a live supplier order.
  for (const make of [addressRejected, async () => (await supplierHold()).t]) {
    const t = await make();
    const d = pay.dispute(order(t).payment_intent_id);
    await quiet(() => deliver(t, "charge.dispute.created", d.id));
    assert.equal(order(t).status, "disputed");
    for (const params of [undefined, { amount_minor: 50 }, { without_supplier_cancel: true }]) {
      const r = await ops(t, { action: "refund", reason: "Refund during a dispute (synthetic)", idempotency_key: key(), operator: "ops-test", params });
      assert.deepEqual([r.status, r.json.error, r.json.detail], [409, "invalid_state", "dispute_open"]);
    }
    assert.equal(refunds(t).length, 0);
    assert.equal(pay.count("createRefund"), 0);
    assert.equal(sup.count("cancelOrder"), 0);
    assert.equal(actions(t).length, 0);
  }
});
