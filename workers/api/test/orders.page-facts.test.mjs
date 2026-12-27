// What the order page and receipt may state, per reader: the owner, a status
// link, a lookup code and another account. Real worker, fake payments, mock
// supplier, synthetic data.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs, seedAccount, seedMember, seedSession } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", OPS_ACTION_TOKEN: TOKEN };
const SKU = "SYN-GICLEE-30X40-EU";
let sup, pay, n = 0;
beforeEach(() => {
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
});
const quiet = async (f) => (await captureLogs(f)).result;
const hold = (t) => t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
const tick = (t, at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, at).catch((e) => e));
const supplierId = (t) => t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s;
const ops = (t, action, params) =>
  quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body: { action, reason: "page facts (synthetic)", operator: "ops-test", idempotency_key: `facts-${++n}-12345678`, ...(params ? { params } : {}) } }));
const cancel = (t) => quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": `cancel-${++n}-0123456789abcdef` }, body: {} }));
const report = (t) => t.call("POST", `/v1/orders/${t.orderId}/issues`, { cookie: t.cookie, headers: { "Idempotency-Key": `issue-${++n}-0123456789abcdef` }, body: { type: "damage", description: "Bent corner." } });
const read = async (t, cookie = t.cookie) => (await quiet(() => t.call("GET", `/v1/orders/${t.orderId}`, { cookie, origin: null }))).json.order;
const refund = (t, o) => t.db.raw.prepare(`INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, failure_code, order_line_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'EUR', ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run(`rf_${++n}`, t.orderId, o.pi ?? own(t).payment_intent_id, own(t).captured_minor, o.amount, o.reason ?? "ops", o.state, `refund:rf_${n}`, o.by ?? "ops:x", o.code ?? null, o.line ?? null, o.at ?? n, n);
const own = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];

/** The other two readers of one order, and a stranger. */
async function readers(t) {
  const token = new URL(await W.mintStatusLink(t.env, t.orderId)).hash.slice(3);
  const x = await t.call("POST", "/v1/orders/link/exchange", { body: { token }, ip: `198.51.100.${++n % 250}` });
  const guest = seedAccount(t.db, "guest");
  const code = seedSession(t.db, guest).cookie;
  await W.attachOrderGrant(t.env, { accountId: guest, orderId: t.orderId, source: "lookup", now: Math.floor(Date.now() / 1000) });
  return { link: x.setCookies.map((c) => /^__Host-ga_o=[^;]*/.exec(c)?.[0]).find(Boolean), code, stranger: seedSession(t.db, seedMember(t.db, `stranger-${++n}@example.test`)).cookie };
}

async function rejected() {
  const t = await paidOrder({ env: ENV });
  sup.skus[SKU].countries = ["FR"];
  await tick(t, hold(t) + 1);
  sup.skus[SKU].countries = ["DE", "FR"];
  return t;
}

test("every read by link or code: initials, town and country; the name, street and postal code only for the owner; another account gets 404", async () => {
  for (const make of [() => paidOrder({ env: ENV }), rejected]) {
    const t = await make();
    const who = await readers(t);
    const PATHS = ["", "?refresh=1", "/receipt", "/receipt?format=text", "/issues", "/certificate"].map((p) => `/v1/orders/${t.orderId}${p}`);
    const { name, line1, postal_code, city } = ADDRESSES.DE;
    for (const cookie of [who.link, who.code]) for (const p of PATHS) {
      const r = await quiet(() => t.call("GET", p, { cookie, origin: null }));
      for (const secret of [name, name.split(" ")[1], line1, postal_code]) assert.ok(!r.text.includes(secret), `${p}: ${secret}`);
      if (p.endsWith("/receipt")) assert.deepEqual(r.json.receipt.ship_to, { name: "T. K.", city, postal_code: "10•••", country: "DE" });
      if (p.endsWith("format=text")) assert.match(r.text, /^Ships to: T\. K\., 10••• Berlin, DE$/m);
    }
    for (const p of PATHS) assert.equal((await quiet(() => t.call("GET", p, { cookie: who.stranger, origin: null }))).status, 404, p);
    const rc = await t.call("GET", PATHS[2], { cookie: t.cookie, origin: null });
    assert.deepEqual(rc.json.receipt.ship_to, { name, city, postal_code, country: "DE" }, "the owner's receipt is whole");
    assert.match((await t.call("GET", PATHS[3], { cookie: t.cookie, origin: null })).text, /^Ships to: Test Käuferin, 10115 Berlin, DE$/m);
  }
});

test("the address to correct: the owner's read only, and only while it can be corrected; the cause says whether the partner refused it", async () => {
  const t = await rejected();
  const who = await readers(t);
  let o = await read(t);
  assert.deepEqual(o.fix_address, ADDRESSES.DE);
  assert.deepEqual([o.attention.cause, o.partner_has], ["refused", "sent"]);
  for (const c of [who.link, who.code]) assert.equal((await read(t, c)).fix_address, null);
  const fix = { ...ADDRESSES.DE, line1: "Korrekturweg 2" };
  assert.equal((await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/address`, { cookie: t.cookie, headers: { "Idempotency-Key": "fix-0123456789abcdef" }, body: fix }))).status, 200);
  o = await read(t);
  assert.equal(o.fix_address, null);

  const m = await paidOrder({ env: ENV });
  assert.equal((await read(m)).fix_address, null, "nothing to correct");
  m.db.raw.prepare("INSERT INTO order_events (order_id, seq, kind, actor_kind, detail_json, created_at) SELECT id, version + 1, 'note', 'payment_webhook', json_object('code', 'address_mismatch'), 1 FROM orders").run();
  m.db.raw.prepare("UPDATE orders SET version = version + 1").run();
  await tick(m, hold(m) + 1);
  o = await read(m);
  assert.deepEqual([o.attention.cause, o.partner_has], ["mismatch", "nothing"], "held before anything was sent");
});

test("partner_has: nothing in the hold and after a cancel in it; sent while submitting, in production and after a later cancel; unknown when a begun submit was taken back", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal((await read(t)).partner_has, "nothing");
  await cancel(t);
  assert.deepEqual([(await read(t)).status, (await read(t)).partner_has], ["refund_pending", "nothing"]);

  const u = await paidOrder({ env: ENV });
  sup.script.createOrder = () => { throw new W.SupplierError("timeout", "lost"); };
  await tick(u, hold(u) + 1);
  assert.equal(u.db.q("SELECT state s FROM production_jobs")[0].s, "submitting");
  assert.equal((await read(u)).partner_has, "sent", "it may have arrived already");
  u.db.raw.prepare("UPDATE production_jobs SET state = 'cancelled'").run();
  assert.equal((await read(u)).partner_has, "unknown");
  delete sup.script.createOrder;

  const p = await paidOrder({ env: ENV });
  await tick(p, hold(p) + 1);
  assert.equal((await read(p)).partner_has, "sent");
  p.db.raw.prepare("UPDATE production_jobs SET state = 'cancelled'").run();
  assert.equal((await read(p, (await readers(p)).link)).partner_has, "sent", "cancelled later: it was sent before");
});

test("reprint: null for a first print; the owner is told of their own report, never of an operator's, and other readers never", async () => {
  for (const [byCustomer, byOps] of [[true, false], [false, true]]) {
    const t = await paidOrder({ env: ENV });
    await tick(t, hold(t) + 1);
    sup.advance(supplierId(t), "delivered");
    await tick(t, hold(t) + 99);
    assert.equal((await read(t)).reprint, null);
    if (byCustomer) assert.equal((await report(t)).status, 201);
    if (byOps) t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES (?, ?, 'ops', 'other', 'internal', 'open', ?, 1)").run(`iss_${"a".repeat(32)}`, t.orderId, `ops:${n}`);
    assert.equal((await ops(t, "reprint")).status, 200);
    assert.deepEqual((await read(t)).reprint, { reported: byCustomer });
    const list = await t.call("GET", "/v1/orders", { cookie: t.cookie, origin: null });
    assert.equal(list.json.orders[0].status_label, "Reprint under way");
    const who = await readers(t);
    for (const c of [who.link, who.code]) assert.deepEqual((await read(t, c)).reprint, { reported: false });
  }
});

test("reprint: a report by someone with only the link or a code is not the owner's; one the owner sent on the support page is", async () => {
  for (const from of ["link", "code", "support"]) {
    const t = await paidOrder({ env: { ...ENV, SUPPORT_INTAKE_ENABLED: "1" } });
    await tick(t, hold(t) + 1);
    sup.advance(supplierId(t), "delivered");
    await tick(t, hold(t) + 99);
    const r = from === "support"
      ? await quiet(() => t.call("POST", "/v1/support/requests", { cookie: t.cookie, body: { order_ref: t.orderId, category: "damaged", description: "Bent corner.", photo_ids: [], idempotency_key: "support-0123456789abcdef" } }))
      : await report({ ...t, cookie: (await readers(t))[from] });
    assert.equal(r.status, 201, `${from}: ${r.text}`);
    assert.equal((await ops(t, "reprint")).status, 200);
    assert.deepEqual((await read(t)).reprint, { reported: from === "support" }, from);
  }
});

test("owed_minor: what a failed refund leaves owed, from the order and all its refunds; 0 once the money went back another way; null when our records do not say", async () => {
  const t = await paidOrder({ env: ENV });
  const all = own(t).captured_minor;
  assert.equal((await read(t)).owed_minor, 0, "no refund, nothing owed");
  await cancel(t);
  assert.equal((await read(t)).owed_minor, 0, "under way");
  const id = t.db.q("SELECT provider_refund_id p FROM refunds")[0].p;
  pay.setRefund(id, "failed", "expired_card");
  await quiet(() => deliver(t, "refund.failed", id));
  assert.equal(own(t).status, "refund_failed");
  assert.equal((await read(t)).owed_minor, all);
  assert.equal((await read(t, (await readers(t)).link)).owed_minor, all);
  refund(t, { amount: 200, state: "succeeded" });
  assert.equal((await read(t)).owed_minor, all - 200, "a part has gone back since");
  refund(t, { amount: 100, state: "failed" });
  assert.equal((await read(t)).owed_minor, all - 200, "failed rows are not added up");
  refund(t, { amount: all - 200, state: "succeeded", by: "provider_dashboard" });
  assert.equal((await read(t)).owed_minor, 0);

  // a part of an order that goes on
  const p = await paidOrder({ env: ENV });
  refund(p, { amount: 100, state: "failed", at: 5 });
  assert.equal((await read(p)).owed_minor, null, "asked for by a person: how much is owed is not on record");
  refund(p, { amount: 100, state: "succeeded", at: 6 });
  assert.equal((await read(p)).owed_minor, 0, "done again since");
  const d = await paidOrder({ env: ENV });
  refund(d, { amount: 100, state: "succeeded", by: "provider_dashboard", at: 5 });
  refund(d, { amount: 100, state: "failed", code: "provider_refunded_first", at: 5 });
  assert.equal((await read(d)).owed_minor, 0, "closed because the money was already back");
  // a second payment is owed in full
  const s = await paidOrder({ env: ENV });
  refund(s, { pi: "pi_second", amount: all, reason: "duplicate_payment", state: "failed" });
  assert.equal((await read(s)).owed_minor, all);
  // a bank that decided, or decides
  s.db.raw.prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, status, outcome, opened_at, closed_at, updated_at) VALUES ('dp_1', ?, 'pi_second', 1, 'EUR', 'lost', 'lost', 1, 2, 2)").run(s.orderId);
  assert.equal((await read(s)).owed_minor, null);
});

test("a refund of a second payment is marked, and is no step of the order; the order's own refund is neither", async () => {
  const steps = (o) => o.timeline.filter((e) => e.key === "refund").map((e) => e.label);
  for (const [state, shown] of [["succeeded", "done"], ["pending", "pending"], ["created", "pending"]]) {
    const t = await paidOrder({ env: ENV });
    refund(t, { pi: "pi_second", amount: 1345, reason: "duplicate_payment", state });
    const o = await read(t);
    assert.deepEqual(o.refunds.map((r) => [r.state, r.second_payment]), [[shown, true]]);
    assert.deepEqual(steps(o), [], "the print goes on");
    assert.equal(JSON.stringify(o).includes("pi_second"), false, "no provider id");
    const link = await read(t, (await readers(t)).link);
    assert.equal(link.refunds[0].second_payment, true, "also for a reader with the emailed link");
    refund(t, { amount: 100, state: "succeeded", at: 1e6 });
    const both = await read(t);
    assert.deepEqual(both.refunds.map((r) => r.second_payment ?? false), [true, false]);
    assert.deepEqual(steps(both), ["Refunded"]);
  }
  const f = await paidOrder({ env: ENV });
  refund(f, { pi: "pi_second", amount: 1345, reason: "duplicate_payment", state: "failed" });
  assert.deepEqual(steps(await read(f)), ["Refund failed"], "money that is owed is a step");
});

test("owed_minor: a later refund settles one failed part, of its own print; null while another is still missing", async () => {
  const owed = async (...rows) => {
    const t = await paidOrder({ env: ENV });
    rows.forEach(([amount, state, line], i) => refund(t, { amount, state, line, at: 5 + i }));
    return (await read(t)).owed_minor;
  };
  const F = "failed", S = "succeeded";
  assert.equal(await owed([300, F], [200, F], [300, S]), null, "200 is missing");
  assert.equal(await owed([300, F], [200, F], [300, S], [200, "pending"]), 0);
  assert.equal(await owed([200, F], [300, F], [300, S], [200, S]), 0, "in any order");
  assert.equal(await owed([300, F], [300, S], [300, F]), null, "a refund before the failure does not make it good");
  assert.equal(await owed([300, F, "l1"], [300, S, "l2"]), null, "another print");
  assert.equal(await owed([300, F, "l1"], [300, F, "l2"], [300, S, "l2"], [300, S, "l1"]), 0);
  assert.equal(await owed([300, F, "l1"], [300, S]), 0, "made again without naming the print");
});

test("refund_with_team follows the operators' queue; an order an operator closed as refunded owes nothing", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal((await read(t)).refund_with_team, false);
  refund(t, { amount: 300, state: "failed", at: 5 });
  assert.deepEqual([(await read(t)).owed_minor, (await read(t)).refund_with_team], [null, true]);
  refund(t, { amount: 250, state: "succeeded", at: 6 });
  let o = await read(t);
  assert.deepEqual([o.owed_minor, o.refund_with_team], [null, false], "less than failed: out of the queue, and not settled on record");
  assert.deepEqual(o.timeline.filter((x) => x.key === "refund").map((x) => x.label), ["Refund failed"]);

  const c = await paidOrder({ env: ENV });
  await cancel(c);
  const id = c.db.q("SELECT provider_refund_id p FROM refunds")[0].p;
  pay.setRefund(id, "failed", "expired_card");
  await quiet(() => deliver(c, "refund.failed", id));
  assert.equal((await read(c)).refund_with_team, true);
  c.db.raw.prepare("UPDATE orders SET status = 'refunded', version = version + 1").run();
  o = await read(c);
  assert.deepEqual([o.owed_minor, o.refund_with_team], [0, false]);
});

test("timeline: a failed refund that is settled is not shown as failed, whichever row was written last", async () => {
  for (const at of [[5, 6], [6, 5], [5, 5]]) {
    const t = await paidOrder({ env: ENV });
    refund(t, { amount: 100, state: "succeeded", by: "provider_dashboard", at: at[0] });
    refund(t, { amount: 100, state: "failed", code: "unrecorded_provider_refund", at: at[1] });
    const o = await read(t);
    assert.equal(o.owed_minor, 0);
    assert.deepEqual(o.timeline.filter((x) => x.key === "refund").map((x) => x.label), ["Refunded"], String(at));
  }
});
