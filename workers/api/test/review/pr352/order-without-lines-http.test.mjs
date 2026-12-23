// Review of #352: the whole Worker of main (before the cart) takes the
// quote and the order over HTTP on a database with every #352 migration; then
// the #352 Worker takes over. See old-worker.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { unpackOldWorker } from "./old-worker.mjs";
import { captureLogs, makeEnv, seedMember, seedSession } from "../../helpers/env.mjs";
import { caller } from "../../helpers/app.mjs";
import { R2Shim, sha256hex } from "../../fixtures/commerce/r2.mjs";
import { ADDRESSES, MASTER_BYTES, TOKEN_KEY, WEBHOOK_SECRET, commerceDb, loadCommerceWorker, seedOrderableProof, signWebhook } from "../../fixtures/commerce/builders.mjs";
const OLD = await (await import(pathToFileURL(join(unpackOldWorker(), "test/fixtures/commerce/builders.mjs")).href)).loadCommerceWorker();
const NEW = await loadCommerceWorker();
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
for (const mode of ["old Worker prints", "new Worker takes over after payment page opened", "new Worker takes over after payment"]) {
  test(`#352: ${mode === "old Worker prints" ? "control: " : ""}${mode}`, async () => {
    const db = commerceDb(), bucket = new R2Shim();
    const env = makeEnv({ CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft",
      SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY, PUBLIC_API_BASE: "https://api.example.test" });
    const pay = new OLD.FakePayments(), sup = new OLD.MockSupplier();
    for (const W of [OLD, NEW]) { W.resetFakePayments(pay); W.resetMockSupplier(sup); W.registerOrderMailer(null); }
    const account = seedMember(db, "e2e@example.test"), { cookie } = seedSession(db, account);
    const p = seedOrderableProof(db, account, { masterSha: sha256hex(MASTER_BYTES) });
    await bucket.put(db.q("SELECT master_key k FROM proofs")[0].k, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
    const oldCall = caller(OLD.default, env), newCall = caller(NEW.default, env);
    const q = await quiet(() => oldCall("POST", "/v1/quotes", { cookie, body: { proof_id: p.proofId, ship_to: ADDRESSES.DE } }));
    assert.equal(q.status, 201, q.text);
    const o = await quiet(() => oldCall("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": "e2e-0123456789abcdef" } }));
    assert.equal(o.status, 201, o.text);
    const id = o.json.order.id, sid = db.q("SELECT session_id s FROM checkout_attempts")[0].s;
    const W = mode.startsWith("old") ? OLD : NEW;
    if (W === NEW) {
      const resume = await quiet(() => newCall("POST", `/v1/orders/${id}/checkout`, { cookie }));
      console.log(mode, "| resume while the session is open:", resume.status);
    }
    pay.complete(sid);
    const evt = JSON.stringify({ id: "evt_e2e", type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
    const hook = mode.endsWith("opened") ? newCall : oldCall;
    const w = await quiet(() => hook("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
    const j = db.q("SELECT j.id, f.hold_until h FROM production_jobs j JOIN job_fulfilment f ON f.job_id = j.id")[0];
    await quiet(() => W.tick(env, { order_id: id, job_id: j.id }, j.h + 1));
    const seen = (await (W === OLD ? oldCall : newCall)("GET", `/v1/orders/${id}`, { cookie })).json.order;
    console.log(mode, "| webhook", w.status, "| lines", db.q("SELECT COUNT(*) n FROM order_lines")[0].n, "| status", seen.status, "| attention", JSON.stringify(db.q("SELECT reason FROM order_attention")), "| supplier orders", sup.orders.size, "| items", seen.items.length);
    if (W === NEW) {
      await quiet(() => NEW.expireAttention(env, j.h + 121 * 3600));
      console.log(mode, "| after the deadline", db.q("SELECT status s FROM orders")[0].s, JSON.stringify(db.q("SELECT amount_minor, reason FROM refunds")));
    }
    assert.equal(sup.orders.size, 1);
  });
}

test("#352: the payment page of the old Worker's order expires; the buyer asks for a new one from the new Worker", async () => {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, CONSUMER_BUCKET: new R2Shim(), SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", SUPPLIER_TOKEN_KEY: TOKEN_KEY });
  const pay = new OLD.FakePayments(), sup = new OLD.MockSupplier();
  for (const W of [OLD, NEW]) { W.resetFakePayments(pay); W.resetMockSupplier(sup); W.registerOrderMailer(null); }
  const account = seedMember(db, "e2e2@example.test"), { cookie } = seedSession(db, account);
  const p = seedOrderableProof(db, account, { masterSha: sha256hex(MASTER_BYTES) });
  const oldCall = caller(OLD.default, env), newCall = caller(NEW.default, env);
  const quote = (call) => quiet(() => call("POST", "/v1/quotes", { cookie, body: { proof_id: p.proofId, ship_to: ADDRESSES.DE } }));
  const order = async (call, k) => { const q = await quote(call); return quiet(() => call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": k } })); };
  const o = await order(oldCall, "e2e2-0123456789abcdef");
  await pay.expireSession(db.q("SELECT session_id s FROM checkout_attempts")[0].s);
  const other = await order(newCall, "e2e2-other-0123456789ab");
  console.log("second order for the same print while the first is unpaid:", other.status, other.json.error ?? "created");
  const r = await quiet(() => newCall("POST", `/v1/orders/${o.json.order.id}/checkout`, { cookie }));
  console.log("resume after expiry:", r.status, r.text.slice(0, 80));
  assert.equal(r.status, 200);
});
