// Review of main at cdfdd3a6: deletion against live orders. Synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { captureLogs, seedAccount, seedSession, seedMember } from "../../helpers/env.mjs";
import { loadModule } from "../../helpers/app.mjs";
import { loadCommerceWorker, paidOrder, seedOrder, driveTo } from "../../fixtures/commerce/builders.mjs";
import { deliver } from "../../fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay, sup;
beforeEach(() => {
  W.resetFakePayments((pay = new W.FakePayments()));
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.registerOrderMailer(async () => ({ ok: true }));
});
const DAY = 86400;
const ENV = {
  ACCOUNT_DELETE_ENABLED: "1", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60", SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1",
  MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", EMAIL_CODE_KEY: "e".repeat(48),
  PIECE_KEY_V1: randomBytes(32).toString("base64"), ALERT_MOCK: "1", ANALYTICS_MOCK: "1",
};
const now = () => Math.floor(Date.now() / 1000);
const quiet = async (f) => (await captureLogs(f)).result;
const one = (t, sql, ...b) => t.db.raw.prepare(sql).get(...b);
const key = () => "k" + randomBytes(10).toString("hex");
const hold = (t) => one(t, "SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId).h;
const tick = (t, at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, at));
const retention = (t, at) => quiet(() => W.JOBS["0 4 * * *"].consumer_retention(t.env, at));

test("#77: piece deleted while its paid order waits for an address answer: the order can still be printed", async () => {
  const t = await paidOrder({ env: ENV, masterAt: "draft", complete: { address: { line1: "Andere Strasse 9", postal_code: "10115", city: "Berlin", country: "DE" } } });
  await tick(t, hold(t) + 1);
  assert.equal(one(t, "SELECT status s FROM orders").s, "needs_attention");
  const d = await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }));
  console.log("DELETE", d.status, d.text);
  await quiet(() => W.resubmit(t.env, t.orderId, { by: "ops" }));
  await tick(t, Math.max(hold(t), now()) + 1);
  console.log("draft", await t.bucket.head(t.snap.master_key), "ordered", await t.bucket.head(t.snap.ordered_master_key), one(t, "SELECT status s FROM orders"), t.db.q("SELECT reason, detail_code FROM order_attention"), "createOrder", sup.count("createOrder"));
  assert.equal(sup.count("createOrder"), 1, "the buyer's print is ordered");
});

test("#77: account deleted; its order ended in a lost dispute: address and email go after the window", async () => {
  const t = await paidOrder({ env: ENV });
  await tick(t, hold(t) + 1);
  const d = pay.dispute(one(t, "SELECT payment_intent_id p FROM orders").p);
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  pay.setDispute(d.id, "lost");
  await quiet(() => deliver(t, "charge.dispute.closed", d.id));
  t.db.raw.prepare("UPDATE sessions SET reauth_at = ?").run(now());
  const r = await quiet(() => t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: key() } }));
  console.log(r.status, r.text);
  for (const days of [61, 400, 4000]) await retention(t, now() + days * DAY);
  const s = one(t, "SELECT o.status, o.dispute_outcome, o.contact_erased_at, s.contact_email, s.ship_to_json FROM orders o JOIN order_snapshots s ON s.order_id = o.id");
  console.log(s, one(t, "SELECT deletion_state FROM accounts WHERE id = ?", t.account));
  assert.equal(s.contact_email, null, "eleven years later the buyer's email is gone");
});

test("#77: disconnect with delete, provider down for one piece's checkout: the other pieces are still deleted", async () => {
  const t = await paidOrder({ env: { ...ENV, CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_MOCK: "1", CONNECT_RETURN_ORIGIN: "https://generatedart.com", CONNECT_CALLBACK_BASE: "https://api.example.test" }, deliver: false });
  const at = now();
  const raw = t.db.raw;
  raw.prepare("UPDATE piece_inputs SET source_class = 'connect', created_at = ?").run(at);
  raw.prepare("UPDATE pieces SET created_at = ?").run(at - 1);
  raw.prepare(`INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, granted_at, token_expires_at)
       VALUES ('a', ?, 'h', 'mock', 'sh', 'granted', 'connections', '[]', '[]', 'e', ?, ?, ?, ?)`).run(t.account, at - 60, at + 540, at - 60, at + 3540);
  raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at) VALUES ('plain', ?, 'kept', 0, 'flow', '1.0.0', 1, 'i', ?, ?, ?)`).run(t.account, at, at, at);
  raw.prepare(`INSERT INTO piece_inputs (piece_id, source_class, signal_kind, duration_band, coverage_band, point_count, kept_number, number_version, salt_version, recipe_key, ciphertext_sha256, key_version, created_at) VALUES ('plain', 'connect', 'heart_rate', '7–8 h', 'most', 120, 'abc', 1, 1, 'recipes/plain.bin', 'x', 1, ?)`).run(at);
  pay.expireSession = async () => { throw new W.PaymentError("unavailable", "down"); };
  const r = await quiet(() => t.call("DELETE", "/v1/connect/mock", { cookie: t.cookie, body: { reason: "user_disconnect", pieces: "delete" } }));
  console.log(r.status, r.text, t.db.q("SELECT id, status FROM pieces"), t.db.q("SELECT disconnected_at, pieces_choice, status FROM connect_attempts"));
  assert.equal(r.status, 200);
});

test("#77: disconnect with delete while the piece's checkout has just been paid: 'will be deleted after the order closes'", async () => {
  const t = await paidOrder({ env: { ...ENV, CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_MOCK: "1", CONNECT_RETURN_ORIGIN: "https://generatedart.com", CONNECT_CALLBACK_BASE: "https://api.example.test" }, deliver: false });
  const at = now(), raw = t.db.raw;
  await t.bucket.put(`recipes/${t.proof.pieceId}.bin`, "recipe");
  raw.prepare("UPDATE piece_inputs SET source_class = 'connect', created_at = ?").run(at);
  raw.prepare(`INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, granted_at, token_expires_at)
       VALUES ('a', ?, 'h', 'mock', 'sh', 'granted', 'connections', '[]', '[]', 'e', ?, ?, ?, ?)`).run(t.account, at - 60, at + 540, at - 60, at + 3540);
  const r = await quiet(() => t.call("DELETE", "/v1/connect/mock", { cookie: t.cookie, body: { reason: "user_disconnect", pieces: "delete" } }));
  assert.deepEqual(r.json.pieces, { deleted: 0, deferred_live_order: 1, kept: 0, failed: 0 });
  assert.equal(one(t, "SELECT status s FROM orders").s, "paid");
  for (const st of ["in_hold", "submitting", "in_production", "shipped", "delivered"]) raw.prepare("UPDATE orders SET status = ?, version = version + 1, delivered_at = CASE WHEN ? = 'delivered' THEN ? END").run(st, st, now());
  raw.prepare("UPDATE production_jobs SET state = 'delivered'").run();
  for (const days of [1, 30, 61, 400]) await retention(t, now() + days * DAY);
  const left = raw.prepare("SELECT id, status FROM pieces").all();
  console.log(one(t, "SELECT status s FROM orders"), left, !!(await t.bucket.head(`recipes/${t.proof.pieceId}.bin`)));
  assert.equal(left.length, 0);
});

test("#77: another reader of the order deletes its account: the owner's own open problem report stays open", async () => {
  const t = await paidOrder({ env: ENV });
  await quiet(() => tick(t, hold(t) + 1));
  for (let i = 0; i < 3; i++) {
    const r = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/issues`, { cookie: t.cookie, headers: { "Idempotency-Key": key() }, body: { type: "damage", description: `problem ${i}` } }));
    assert.equal(r.status, 201, r.text);
  }
  const guest = seedAccount(t.db, "guest"); const g = seedSession(t.db, guest);
  t.db.raw.prepare("INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) VALUES (?, ?, 'lookup', ?, ?)").run(guest, t.orderId, now(), now() + 3600);
  const s = await quiet(() => t.call("POST", "/v1/support/requests", { cookie: g.cookie, body: { category: "damaged", order_ref: t.orderId, description: "hello", idempotency_key: key() } }));
  assert.equal(s.status, 201, s.text);
  const r = await quiet(() => t.call("DELETE", "/v1/account", { cookie: g.cookie, body: { confirm: "DELETE", idempotency_key: key() } }));
  console.log(r.status, t.db.q("SELECT description, state, closed_reason FROM order_issues"));
  assert.equal(one(t, "SELECT COUNT(*) n FROM order_issues WHERE state = 'open'").n, 3);
});

test("#77: one account row that cannot be removed does not hold back the release of the next (deferred_orders)", async () => {
  const t = await paidOrder({ env: ENV });
  const people = [0, 1].map((i) => seedMember(t.db, `waiting${i}@example.test`));
  const D = await loadModule("src/account/deletion.ts", "deletion-zz");
  for (const p of people) {
    const o = await seedOrder(t.db, p);
    await driveTo(t.db, o.orderId, "delivered");
    await D.openRequest(t.env, p, null);
  }
  await retention(t, now());
  assert.deepEqual(t.db.q("SELECT state FROM deletion_requests").map((x) => x.state), ["deferred", "deferred"]);
  // The first account still owns a row the pieces step never saw (see deletion-pieces.test.mjs).
  t.db.raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, updated_at) VALUES ('late', ?, 'kept', 0, 'flow', '1.0.0', 1, 'i', 1, 1)`).run(people[0]);
  for (const days of [61, 62, 63]) await retention(t, now() + days * DAY);
  console.log(t.db.q("SELECT id, deletion_state FROM accounts WHERE deletion_state <> 'active'"), t.db.q("SELECT state FROM deletion_requests"));
  assert.equal(one(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", people[1]).n, 0);
});
