// REL-309 (#77) and REL-310 (#94) over real REL-400 orders (S07 migrations
// 0033-0036): the "orders" deletion participant and export section from
// src/account/orderParticipant.ts, through the real router. Fake payments,
// mock supplier and mock mail; synthetic accounts and reserved addresses.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { caller, loadModule } from "./helpers/app.mjs";
import { captureLogs, makeEnv, seedAccount, seedMember, seedSession } from "./helpers/env.mjs";
import { R2Shim, sha256hex } from "./fixtures/commerce/r2.mjs";
import {
  ADDRESSES, MASTER_BYTES, TOKEN_KEY, WEBHOOK_SECRET, commerceDb, driveTo, loadCommerceWorker, paidOrder, seedOrder, seedOrderableProof,
} from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const P = await loadModule("src/account/orderParticipant.ts", "order-participant");
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});

const DELETE_ENV = { ACCOUNT_DELETE_ENABLED: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", REPRINT_WINDOW_DAYS: "60" };
const now = () => Math.floor(Date.now() / 1000);
const key = () => "k" + randomBytes(10).toString("hex");
// A code verified just now: what DELETE /v1/account asks of a member.
const reauth = (db, accountId) => db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), accountId);
const del = (t, cookie) => t.call("DELETE", "/v1/account", { cookie, body: { confirm: "DELETE", idempotency_key: key() } });

let n = 0;
// Quote and order through the real routes; the checkout session stays open.
async function unpaidOrder() {
  const db = commerceDb();
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: new R2Shim(), SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1",
    TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    SUPPLIER_TOKEN_KEY: TOKEN_KEY, PUBLIC_API_BASE: "https://api.example.test", ...DELETE_ENV,
  });
  const email = `leaver${++n}@example.test`;
  const account = seedMember(db, email);
  const s = seedSession(db, account);
  const call = caller(W.default, env);
  // the real proofs trigger forbids an UPDATE after approval: the sha is seeded at insert
  const proof = seedOrderableProof(db, account, { masterSha: sha256hex(MASTER_BYTES) });
  const q = await call("POST", "/v1/quotes", { cookie: s.cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  if (q.status !== 201) throw new Error(q.text);
  const o = await call("POST", "/v1/orders", { cookie: s.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `uo-${n}-0123456789abcdef` } });
  if (o.status !== 201) throw new Error(o.text);
  const orderId = o.json.order.id;
  const sid = db.raw.prepare("SELECT session_id FROM checkout_attempts WHERE order_id = ?").get(orderId).session_id;
  return { db, env, call, account, email, cookie: s.cookie, orderId, sid };
}

const status = (db, id) => db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(id).status;

test("preview: unpaid and paid-before-production cancel; in production finishes; delivered is kept until terminal + reprint window", async () => {
  const t = await paidOrder({ env: DELETE_ENV });
  const inProd = await seedOrder(t.db, t.account);
  await driveTo(t.db, inProd.orderId, "in_production");
  const done = await seedOrder(t.db, t.account);
  await driveTo(t.db, done.orderId, "delivered");
  const unpaid = await seedOrder(t.db, t.account);
  const r = await t.call("GET", "/v1/account/deletion-preview", { cookie: t.cookie, origin: null });
  assert.equal(r.status, 200, r.text);
  const byRef = Object.fromEntries(r.json.orders.map((o) => [o.order_ref, o]));
  const num = (id) => t.db.raw.prepare("SELECT public_number FROM orders WHERE id = ?").get(id).public_number;
  assert.deepEqual(byRef[num(t.orderId)], { order_ref: num(t.orderId), effect: "cancel_and_refund", kept: ["snapshot"], kept_until: null });
  assert.equal(byRef[num(inProd.orderId)].effect, "finish_then_delete");
  assert.deepEqual(byRef[num(inProd.orderId)].kept, ["snapshot", "ordered_master", "delivery_contact", "email"]);
  assert.equal(byRef[num(done.orderId)].effect, "already_terminal");
  const deliveredAt = t.db.raw.prepare("SELECT delivered_at FROM orders WHERE id = ?").get(done.orderId).delivered_at;
  assert.equal(byRef[num(done.orderId)].kept_until, new Date((deliveredAt + 60 * 86400) * 1000).toISOString().slice(0, 10));
  assert.deepEqual(byRef[num(unpaid.orderId)], { order_ref: num(unpaid.orderId), effect: "cancel_and_refund", kept: [], kept_until: null });
  // No reprint window set: the date is unknown, not invented.
  const effect = P.orderEffect({}, { public_number: "GA-X", status: "delivered", paid_at: 1, delivered_at: 2, cancelled_at: null, updated_at: 2, job_state: "delivered" });
  assert.equal(effect.kept_until, null);
});

test("delete with an unpaid order: session expired and read back first, order cancelled, account kept as pending_orders", async () => {
  const t = await unpaidOrder();
  reauth(t.db, t.account);
  W.fakePayments().calls.length = 0;
  const r = await del(t, t.cookie);
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.state, "deferred", "the order still references the account");
  const ops = W.fakePayments().calls.map((c) => c.op);
  assert.ok(ops.indexOf("expireSession") >= 0 && ops.indexOf("retrieveSession") > ops.indexOf("expireSession"), ops.join(","));
  assert.equal(status(t.db, t.orderId), "cancelled");
  const ev = t.db.raw.prepare("SELECT actor_kind, detail_json FROM order_events WHERE order_id = ? AND to_status = 'cancelled'").get(t.orderId);
  assert.equal(ev.actor_kind, "customer");
  assert.equal(JSON.parse(ev.detail_json).reason, "account_deleted");
  assert.equal(t.db.raw.prepare("SELECT status FROM checkout_attempts WHERE order_id = ?").get(t.orderId).status, "expired");
  assert.equal(t.db.raw.prepare("SELECT deletion_state FROM accounts WHERE id = ?").get(t.account).deletion_state, "pending_orders");
  assert.equal(t.db.raw.prepare("SELECT COUNT(*) n FROM identities WHERE account_id = ?").get(t.account).n, 0);
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
});

test("delete while the buyer paid in another tab: the paid session is claimed, then cancelled and refunded through requestCancel", async () => {
  const t = await unpaidOrder();
  W.fakePayments().complete(t.sid);
  reauth(t.db, t.account);
  const { result: r, lines } = await captureLogs(() => del(t, t.cookie));
  assert.equal(r.status, 202, r.text);
  assert.equal(status(t.db, t.orderId), "refund_pending", "claimed as paid, then cancelled before production");
  const [cx] = t.db.q("SELECT requested_by, reason_code, state FROM order_cancellations WHERE order_id = ?", t.orderId);
  assert.deepEqual({ ...cx }, { requested_by: "system", reason_code: "account_deleted", state: "confirmed" });
  assert.equal(t.db.q("SELECT reason FROM refunds WHERE order_id = ?", t.orderId).map((x) => x.reason).join(), "cancelled");
  assert.ok(lines.some((l) => l.includes('"deletion_order_cancel"') && l.includes(t.orderId) && l.includes('"cancelled"')), lines.join("\n"));
  assert.ok(!lines.some((l) => l.includes("deletion_order_cancel_pending")), "no operator alert when the cancel went through");
  assert.ok(!lines.join("\n").includes(t.email), "no address in logs");
  assert.equal(r.json.state, "deferred");
});

test("delete with a paid order in the hold and one in production: the first is cancelled once and refunded once, even when the step reruns; the second finishes", async () => {
  const t = await paidOrder({ env: DELETE_ENV });
  const inProd = await seedOrder(t.db, t.account);
  await driveTo(t.db, inProd.orderId, "in_production");
  reauth(t.db, t.account);
  const r = await captureLogs(() => del(t, t.cookie)).then((x) => x.result);
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.state, "deferred");
  assert.equal(status(t.db, t.orderId), "refund_pending");
  assert.equal(t.db.raw.prepare("SELECT state FROM production_jobs WHERE id = ?").get(t.jobId).state, "cancelled");
  assert.equal(status(t.db, inProd.orderId), "in_production", "printing already: kept and finished");
  assert.equal(t.db.q("SELECT 1 FROM order_cancellations WHERE order_id = ?", inProd.orderId).length, 0);
  const pay = W.fakePayments();
  const refundsBefore = pay.count("createRefund");
  assert.equal(refundsBefore, 1);
  // The deletion job may run the participant again (a retry after a crash).
  await captureLogs(() => P.ordersDeletionParticipant.immediate(t.env, { accountId: t.account, now: now() }));
  assert.equal(t.db.q("SELECT 1 FROM order_cancellations WHERE order_id = ?", t.orderId).length, 1);
  assert.equal(t.db.q("SELECT 1 FROM refunds WHERE order_id = ?", t.orderId).length, 1);
  assert.equal(pay.count("createRefund"), refundsBefore);
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
});

test("delete when requestCancel refuses (no job left to cancel): the order is kept and the operator is alerted with the reason", async () => {
  const t = await paidOrder({ env: DELETE_ENV });
  t.db.raw.exec("PRAGMA foreign_keys = OFF");
  t.db.raw.prepare("DELETE FROM job_fulfilment WHERE job_id = ?").run(t.jobId);
  t.db.raw.prepare("DELETE FROM production_jobs WHERE id = ?").run(t.jobId);
  t.db.raw.exec("PRAGMA foreign_keys = ON");
  reauth(t.db, t.account);
  const { result: r, lines } = await captureLogs(() => del(t, t.cookie));
  assert.equal(r.status, 202, r.text);
  assert.equal(status(t.db, t.orderId), "paid");
  const alert = lines.find((l) => l.includes("deletion_order_cancel_pending"));
  assert.ok(alert && alert.includes(t.orderId) && alert.includes('"already_cancelled_or_refunded"'), lines.join("\n"));
  assert.equal(W.fakePayments().count("createRefund"), 0);
});

for (const kind of ["provider", "unexpected"]) {
  test(`delete when the refund call fails (${kind} error): one cancellation and one refund row, no state half-applied; the retry finishes with one refund`, async () => {
    const t = await paidOrder({ env: DELETE_ENV });
    const pay = W.fakePayments();
    let failures = 1;
    pay.script.createRefund = () => {
      if (failures-- > 0) throw kind === "provider" ? new W.PaymentError("unavailable") : new Error("socket hang up");
    };
    reauth(t.db, t.account);
    const { result: r, lines } = await captureLogs(() => del(t, t.cookie));
    assert.equal(r.status, 202, r.text);
    const snap = () => ({
      status: status(t.db, t.orderId),
      job: t.db.raw.prepare("SELECT state FROM production_jobs WHERE id = ?").get(t.jobId).state,
      cancellations: t.db.q("SELECT 1 FROM order_cancellations WHERE order_id = ?", t.orderId).length,
      refunds: t.db.q("SELECT state FROM refunds WHERE order_id = ?", t.orderId).map((x) => x.state),
    });
    // Nothing half-applied: the order and job are cancelled once, the refund
    // row is recorded and left `created` for the retry (same idempotency key),
    // the account's deletion is not marked failed, and the operator is alerted.
    assert.deepEqual(snap(), { status: "cancelled", job: "cancelled", cancellations: 1, refunds: ["created"] });
    assert.notEqual(t.db.raw.prepare("SELECT state FROM deletion_requests").get().state, "failed");
    assert.ok(lines.some((l) => l.includes(kind === "provider" ? "alert_refund_create_failed" : "alert_cancel_refund_failed")), lines.join("\n"));
    // A rerun of the participant (the deletion job's retry) adds nothing.
    await captureLogs(() => P.ordersDeletionParticipant.immediate(t.env, { accountId: t.account, now: now() }));
    assert.deepEqual(snap(), { status: "cancelled", job: "cancelled", cancellations: 1, refunds: ["created"] });
    // S07's sweeper (#64) retries the `created` refund once, with the same key;
    // a second sweep changes nothing.
    const s1 = (await captureLogs(() => W.runSweeper(t.env, { now: now() + 3700 }))).result;
    assert.equal(s1.refunds.repaired, 1, JSON.stringify(s1));
    await captureLogs(() => W.runSweeper(t.env, { now: now() + 3800 }));
    const after = snap();
    assert.equal(after.cancellations, 1);
    assert.equal(after.refunds.length, 1, "one refund row");
    assert.notEqual(after.refunds[0], "created", "the retry reached the provider");
    const keys = pay.calls.filter((c) => c.op === "createRefund").map((c) => c.input.idempotencyKey);
    assert.equal(new Set(keys).size, 1, "every attempt reuses one key");
    assert.equal(pay.refunds.size, 1, "one refund at the provider");
    assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
  });
}

test("grants the deleted account holds are removed; the order owner's data is untouched", async () => {
  const t = await paidOrder({ env: DELETE_ENV });
  const guest = seedAccount(t.db, "guest");
  const gs = seedSession(t.db, guest);
  await W.attachOrderGrant(t.env, { accountId: guest, orderId: t.orderId, source: "lookup", now: now() });
  const r = await del(t, gs.cookie);
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.state, "completed", "a guest with only a grant is deleted outright");
  assert.equal(t.db.raw.prepare("SELECT COUNT(*) n FROM order_grants WHERE account_id = ?").get(guest).n, 0);
  assert.equal(t.db.raw.prepare("SELECT COUNT(*) n FROM accounts WHERE id = ?").get(guest).n, 0);
  assert.equal(status(t.db, t.orderId), "paid");
});

test("guest purge: an idle guest with an order is skipped; one without is removed", async () => {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60" });
  const old = now() - 40 * 86400;
  const withOrder = seedAccount(db, "guest", { at: old });
  const without = seedAccount(db, "guest", { at: old });
  await seedOrder(db, withOrder, { now: old });
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  await W.default.scheduled({ cron: "0 4 * * *", scheduledTime: Date.now() }, env, ctx);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM accounts WHERE id = ?").get(withOrder).n, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM accounts WHERE id = ?").get(without).n, 0);
});

test("export section: every order with snapshot, events, refunds, tracking and the delivery address; nothing internal", async () => {
  const t = await paidOrder({ env: DELETE_ENV });
  const rows = await P.ordersExportSection.collect(t.env, { accountId: t.account, addFile: () => 0 });
  assert.equal(rows.length, 1);
  const [o] = rows;
  assert.match(o.ref, /^GA-/);
  assert.equal(o.status, "paid");
  assert.equal(o.address.line1, ADDRESSES.DE.line1);
  assert.equal(o.snapshot.contact_email, t.email);
  assert.ok(o.events.length >= 2 && o.events.every((e) => e.kind && e.created_at));
  assert.deepEqual(o.refunds, []);
  const blob = JSON.stringify(o);
  for (const internal of ["master_key", "ordered_master_key", "supplier_cost_json", "supplier_sku", "checkout_session_id", "payment_intent_id", "actor_ref", "detail_json"]) {
    assert.ok(!blob.includes(internal), internal);
  }
  const other = seedMember(t.db, "someone@example.test");
  assert.deepEqual(await P.ordersExportSection.collect(t.env, { accountId: other, addFile: () => 0 }), []);
});

test("master safety: deletion copies a paid order's draft master to masters/ordered/ at step 2; by piece it is idempotent; a missing draft defers", async () => {
  const t = await paidOrder({ env: DELETE_ENV, masterAt: "draft" });
  const copied = () => t.db.raw.prepare("SELECT master_copied_at FROM job_fulfilment WHERE job_id = ?").get(t.jobId)?.master_copied_at ?? null;
  assert.equal(copied(), null);
  assert.equal(await t.bucket.head(t.snap.ordered_master_key), null);
  reauth(t.db, t.account);
  const r = await t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: key() } });
  assert.equal(r.status, 202, r.text);
  assert.ok(await t.bucket.head(t.snap.ordered_master_key), "copied before any piece deletion can run");
  assert.ok(copied());
  // Secured first, then cancelled before production (requestCancel).
  assert.equal(t.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(t.orderId).status, "refund_pending");
  assert.deepEqual(await P.secureOrderedMasters(t.env, { pieceId: t.proof.pieceId }), { secured: [], unsecured: [] });

  const u = await paidOrder({ env: DELETE_ENV, masterAt: "draft", masterInBucket: false });
  const { result, lines } = await captureLogs(() => P.secureOrderedMasters(u.env, { pieceId: u.proof.pieceId }));
  assert.deepEqual(result, { secured: [], unsecured: [u.orderId] });
  assert.equal(u.db.raw.prepare("SELECT state FROM production_jobs WHERE id = ?").get(u.jobId).state, "held");
  assert.ok(lines.some((l) => l.includes("master_unavailable")));
});
