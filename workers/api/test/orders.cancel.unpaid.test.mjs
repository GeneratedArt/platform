// The buyer cancels an order that is not paid (REL-406 #66): the payment page
// is closed at the provider and read back before anything is cancelled, an
// order paid meanwhile stays paid, and the new price then becomes an order.
// Real router, fake payments, mock supplier; synthetic accounts and addresses.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { caller } from "./helpers/app.mjs";
import { captureLogs, makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { ADDRESSES, WEBHOOK_SECRET, commerceDb, loadCommerceWorker, paidOrder, seedOrderableProof } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay, sent;
beforeEach(() => {
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
  sent = [];
  W.registerOrderMailer(async (m) => (sent.push(m), { ok: true }));
});

let n = 0;
const key = () => `cx-${++n}-0123456789abcdef`;
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

async function shop(over = {}) {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", CART_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, ...over });
  const account = seedMember(db, `u${++n}@example.test`);
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const t = {
    db, env, cookie, call, account,
    proof: () => seedOrderableProof(db, account).proofId,
    quote: async (body, ship = ADDRESSES.DE) => {
      const r = await quiet(() => call("POST", "/v1/quotes", { cookie, body: { ...body, ship_to: ship } }));
      assert.equal(r.status, 201, r.text);
      return r.json.quote;
    },
    order: (quoteId, k = key()) => quiet(() => call("POST", "/v1/orders", { cookie, body: { quote_id: quoteId }, headers: { "Idempotency-Key": k } })),
    cancel: (id, k = key(), body = { unpaid_only: true }, c = cookie) => quiet(() => call("POST", `/v1/orders/${id}/cancel`, { cookie: c, body, headers: { "Idempotency-Key": k } })),
    resume: (id) => quiet(() => call("POST", `/v1/orders/${id}/checkout`, { cookie })),
    status: (id) => db.q("SELECT status FROM orders WHERE id = ?", id)[0].status,
    sid: (id) => db.q("SELECT session_id s FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no DESC", id)[0].s,
    count: (table) => db.q(`SELECT COUNT(*) n FROM ${table}`)[0].n,
    webhook: (sid, type = "checkout.session.completed") => quiet(() => deliver(t, type, sid)),
  };
  return t;
}
async function withOrder(over) {
  const t = await shop(over);
  t.proofId = t.proof();
  const r = await t.order((await t.quote({ proof_id: t.proofId })).id);
  assert.equal(r.status, 201, r.text);
  t.id = r.json.order.id;
  return t;
}
const nothingCancelled = (t) => {
  assert.equal(t.status(t.id), "awaiting_payment");
  assert.equal(t.count("order_cancellations"), 0);
};

test("new address: the unpaid order is closed at the provider, read back and cancelled; the new price becomes the order", async () => {
  const t = await withOrder();
  const q2 = await t.quote({ proof_id: t.proofId }, ADDRESSES.GB);
  const k2 = key();
  const conflict = await t.order(q2.id, k2);
  assert.deepEqual([conflict.status, conflict.json.error, conflict.json.order_id], [409, "open_order_exists", t.id]);
  const mark = pay.calls.length;
  const r = await t.cancel(t.id);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { outcome: "cancelled", refund: null });
  assert.deepEqual(pay.calls.slice(mark).map((c) => c.op), ["expireSession", "retrieveSession"]);
  assert.equal(t.status(t.id), "cancelled");
  const [ev] = t.db.q("SELECT actor_kind, detail_json FROM order_events WHERE to_status = 'cancelled'");
  assert.deepEqual([ev.actor_kind, JSON.parse(ev.detail_json)], ["customer", { reason: "changed_mind" }]);
  // No money moved: no refund, no cancellation row and no mail about either.
  assert.deepEqual([t.count("refunds"), t.count("order_cancellations"), sent.length], [0, 0, 0]);

  const made = await t.order(q2.id, k2);
  assert.equal(made.status, 201, made.text);
  assert.notEqual(made.json.order.id, t.id);
  assert.equal(made.json.order.total_minor, q2.total.amount_minor);
  assert.equal(JSON.parse(t.db.q("SELECT ship_to_json s FROM order_snapshots WHERE order_id = ?", made.json.order.id)[0].s).country, "GB");

  // The buyer's own reads: nothing says paid, refunded or cancellable.
  const o = (await quiet(() => t.call("GET", `/v1/orders/${t.id}`, { cookie: t.cookie }))).json.order;
  assert.deepEqual([o.status, o.display_state, o.can_resume, o.refunds, o.actions.can_cancel], ["cancelled", null, false, [], false]);
  assert.equal((await t.resume(t.id)).json.error, "not_payable");
});

test("pressed twice, at once and later, with one key or two: the same answer and one cancellation", async () => {
  const t = await withOrder();
  const k = key();
  const all = [...(await Promise.all([t.cancel(t.id, k), t.cancel(t.id, k), t.cancel(t.id)])), await t.cancel(t.id, k), await t.cancel(t.id, k, { reason_code: "mistake" })];
  for (const r of all) assert.deepEqual([r.status, r.json], [200, { outcome: "cancelled", refund: null }], r.text);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_events WHERE to_status = 'cancelled'")[0].n, 1);
  assert.deepEqual([t.count("refunds"), sent.length], [0, 0]);
});

for (const body of [{ unpaid_only: true }, {}]) {
  test(`paid at the provider meanwhile (${JSON.stringify(body)}): claimed, 409 already_paid, nothing cancelled; the late webhook changes nothing`, async () => {
    const t = await withOrder();
    const sid = t.sid(t.id);
    pay.complete(sid);
    const r = await t.cancel(t.id, key(), body);
    assert.deepEqual([r.status, r.json.error], [409, "already_paid"]);
    assert.equal(t.status(t.id), "paid");
    await t.webhook(sid);
    assert.ok(["paid", "in_hold"].includes(t.status(t.id)), t.status(t.id));
    assert.deepEqual([t.count("production_jobs"), t.count("refunds"), t.count("order_cancellations")], [1, 0, 0]);
    assert.equal(sent.filter((m) => m.template === "order_cancelled").length, 0);
  });
}

test("the webhook claimed the payment first: unpaid_only never cancels or refunds a paid order", async () => {
  const t = await paidOrder();
  const r = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, body: { unpaid_only: true }, headers: { "Idempotency-Key": key() } }));
  assert.deepEqual([r.status, r.json.error], [409, "already_paid"]);
  assert.equal(t.db.q("SELECT state FROM production_jobs")[0].state, "queued");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds")[0].n, 0);
});

test("complete but the bank has not confirmed: 409 payment_pending, nothing cancelled", async () => {
  const t = await withOrder();
  pay.complete(t.sid(t.id), { paymentStatus: "unpaid" });
  const r = await t.cancel(t.id);
  assert.deepEqual([r.status, r.json.error], [409, "payment_pending"]);
  nothingCancelled(t);
});

test("provider down, not configured or page still open: 502 to try again, nothing cancelled; it works afterwards", async () => {
  const t = await withOrder();
  const down = () => { throw new W.PaymentError("timeout"); };
  const refused = async () => {
    const r = await t.cancel(t.id);
    assert.deepEqual([r.status, r.json.error], [502, "payment_provider_unavailable"]);
    nothingCancelled(t);
  };
  pay.script = { expireSession: down };
  await refused();
  pay.script = { retrieveSession: down };
  await refused();
  const open = structuredClone([...pay.sessions.values()][0]);
  pay.script = { expireSession: () => ({ ...open }), retrieveSession: () => ({ ...open, status: "open" }) };
  await refused();
  pay.script = {};
  t.env.PAYMENT_PROVIDER = "";
  await refused();
  t.env.PAYMENT_PROVIDER = "fake";
  assert.equal((await t.cancel(t.id)).status, 200);
});

/** An order whose first page got no answer from the provider; `made`: the page exists there all the same. */
async function noAnswer(made) {
  const u = await shop({ ANALYTICS_MOCK: "1" });
  pay.script = {
    createCheckoutSession: async (req) => {
      pay.script = {};
      if (made) await pay.createCheckoutSession(req);
      pay.script = { createCheckoutSession: () => { throw new W.PaymentError("timeout"); } };
      throw new W.PaymentError("timeout");
    },
  };
  const o = await u.order((await u.quote({ proof_id: u.proof() })).id);
  assert.equal(o.status, 502, o.text);
  assert.equal(u.sid(o.json.order_id), null);
  u.id = o.json.order_id;
  return u;
}
for (const made of [false, true]) {
  test(`the first page never answered (${made ? "it exists at the provider" : "it was not made"}): 502 while the provider is down, then the cancel closes it by its own key`, async () => {
    const u = await noAnswer(made);
    const r = await u.cancel(u.id);
    assert.deepEqual([r.status, r.json.error], [502, "payment_provider_unavailable"]);
    nothingCancelled(u);
    pay.script = {};
    W.mockDatapoints.length = 0;
    const all = await Promise.all([u.cancel(u.id), u.cancel(u.id)]);
    for (const x of all) assert.deepEqual([x.status, x.json], [200, { outcome: "cancelled", refund: null }], x.text);
    assert.equal(u.status(u.id), "cancelled");
    assert.deepEqual([...pay.sessions.values()].map((s) => s.status), ["expired"]);
    assert.equal(W.mockDatapoints.filter((d) => d.blobs[0] === "checkout_started").length, 0, "the buyer opened no page");
  });
}

test("the page that never answered was paid: the cancel claims it, 409 already_paid", async () => {
  const u = await noAnswer(true);
  pay.script = {};
  pay.complete([...pay.sessions.keys()][0]);
  const r = await u.cancel(u.id);
  assert.deepEqual([r.status, r.json.error], [409, "already_paid"]);
  assert.equal(u.status(u.id), "paid");
});

test("no answer, and the provider no longer takes the old request: it holds no page, so the order is cancelled; before that nothing is", async () => {
  const u = await noAnswer(false);
  pay.script = { createCheckoutSession: () => { throw new W.PaymentError("invalid_request", "expires_at", 400); } };
  assert.equal((await u.cancel(u.id)).status, 502);
  nothingCancelled(u);
  u.db.raw.exec("UPDATE checkout_attempts SET created_at = created_at - 7200");
  assert.equal((await u.cancel(u.id)).status, 200);
  assert.deepEqual([u.status(u.id), u.count("checkout_attempts"), pay.sessions.size], ["cancelled", 1, 0]);
});

test("checkout closed: the cancel asks for no new page", async () => {
  const u = await noAnswer(false);
  pay.script = {};
  u.env.CHECKOUT_ENABLED = "0";
  const mark = pay.calls.length;
  assert.equal((await u.cancel(u.id)).status, 502);
  assert.equal(pay.calls.length, mark);
  nothingCancelled(u);
});

test("another account and a visitor get the 404 of an unknown order; the order is untouched", async () => {
  const t = await withOrder();
  const other = seedSession(t.db, seedMember(t.db, "other@example.test"));
  const mark = pay.calls.length;
  const theirs = await t.cancel(t.id, key(), { unpaid_only: true }, other.cookie);
  const unknown = await t.cancel(`ord_${"0".repeat(32)}`);
  assert.deepEqual([theirs.status, theirs.json.error], [404, "not_found"]);
  assert.deepEqual([unknown.status, unknown.json.error], [404, "not_found"]);
  assert.equal(pay.calls.length, mark);
  nothingCancelled(t);
});

test("late webhooks for the closed page: expired changes nothing; a payment that arrives anyway is refunded once, not printed", async () => {
  const t = await withOrder();
  const sid = t.sid(t.id);
  await t.cancel(t.id);
  await t.webhook(sid, "checkout.session.expired");
  assert.equal(t.status(t.id), "cancelled");
  pay.complete(sid);
  await t.webhook(sid);
  assert.equal(t.status(t.id), "refund_pending");
  assert.deepEqual([t.count("refunds"), t.count("production_jobs")], [1, 0]);
});

test("a payment page opened in another tab between the read-back and the cancel is closed too: never a live page on a cancelled order", async () => {
  const t = await withOrder();
  let once = true;
  pay.script.retrieveSession = async ({ id }) => {
    if (!once || pay.sessions.get(id).status !== "expired") return undefined;
    once = false;
    assert.equal((await t.resume(t.id)).status, 200); // attempt 2 opens here
  };
  const r = await t.cancel(t.id);
  assert.equal(r.status, 200, r.text);
  assert.equal(t.count("checkout_attempts"), 2);
  assert.equal(t.status(t.id), "cancelled");
  assert.deepEqual([...pay.sessions.values()].map((s) => s.status), ["expired", "expired"]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM checkout_attempts WHERE status <> 'expired'")[0].n, 0);
});

test("the cancel commits while another tab resumes: that tab gets not_payable and no new page is opened", async () => {
  const t = await withOrder();
  pay.lapse(t.sid(t.id));
  let once = true;
  pay.script.expireSession = async () => {
    if (!once) return undefined;
    once = false;
    assert.equal((await t.cancel(t.id)).status, 200);
  };
  const r = await t.resume(t.id);
  assert.deepEqual([r.status, r.json.error], [409, "not_payable"]);
  assert.deepEqual([t.status(t.id), t.count("checkout_attempts"), pay.sessions.size], ["cancelled", 1, 1]);
});

test("cancel against resume, 30 interleavings: a cancelled order never keeps an open payment page", async () => {
  for (let i = 0; i < 30; i++) {
    const t = await withOrder();
    if (i % 2) pay.lapse(t.sid(t.id));
    const wait = async (k) => { for (let j = 0; j < k; j++) await null; };
    const [c, r] = await Promise.all([wait(i * 3).then(() => t.cancel(t.id)), wait((30 - i) * 3).then(() => t.resume(t.id))]);
    assert.ok([200, 502].includes(c.status) && [200, 409].includes(r.status), `${c.status} ${c.text} / ${r.status} ${r.text}`);
    const live = t.db.q("SELECT session_id s FROM checkout_attempts WHERE order_id = ?", t.id).filter((a) => pay.sessions.get(a.s)?.status === "open");
    if (t.status(t.id) === "cancelled") assert.deepEqual(live, []);
    else assert.equal(t.status(t.id), "awaiting_payment");
  }
});

test("cart: two unpaid orders hold its prints; each is cancelled in turn, then the cart is ordered once", async () => {
  const t = await shop();
  const [a, b] = [t.proof(), t.proof()];
  const first = (await t.order((await t.quote({ proof_id: a })).id)).json.order.id;
  const second = (await t.order((await t.quote({ proof_id: b })).id)).json.order.id;
  for (const p of [a, b]) assert.equal((await t.call("PUT", `/v1/cart/items/${p}`, { cookie: t.cookie, body: { quantity: 2 } })).status, 200);
  const q = await t.quote({ items: [{ proof_id: a, quantity: 2 }, { proof_id: b, quantity: 2 }] }, ADDRESSES.GB);
  const k = key();
  const met = [];
  let r = await t.order(q.id, k);
  while (r.status === 409) {
    assert.equal(r.json.error, "open_order_exists");
    met.push(r.json.order_id);
    assert.equal((await t.cancel(r.json.order_id)).status, 200);
    r = await t.order(q.id, k);
  }
  assert.deepEqual([r.status, met.sort()], [201, [first, second].sort()]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE status = 'awaiting_payment'")[0].n, 1);
});

test("the operator and the system still get not_paid for an unpaid order, and it stays payable", async () => {
  const t = await withOrder();
  for (const by of ["ops", "system"]) assert.deepEqual(await quiet(() => W.requestCancel(t.env, t.id, by, key(), null)), { outcome: "not_paid" });
  nothingCancelled(t);
  assert.equal(pay.sessions.get(t.sid(t.id)).status, "open");
});
