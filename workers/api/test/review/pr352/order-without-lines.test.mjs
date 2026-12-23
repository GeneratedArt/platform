// Review of #352: migration 0051 is applied first, the Worker second (the
// runbook's order), and "wrangler rollback" never rolls the schema back. An
// order written by the Worker of main in between has no order_lines row, and
// the backfill has already run. The cart switch is OFF in this test.
// The row is written by main's own createOrderStatements (see old-worker.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { captureLogs, makeEnv, seedMember, seedSession } from "../../helpers/env.mjs";
import { caller } from "../../helpers/app.mjs";
import { unpackOldWorker } from "./old-worker.mjs";
import { R2Shim, sha256hex } from "../../fixtures/commerce/r2.mjs";
import { MASTER_BYTES, TOKEN_KEY, WEBHOOK_SECRET, commerceDb, insertQuoteRow, loadCommerceWorker, quoteRow, seedOrderableProof, signWebhook, snapshotFor } from "../../fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const dir = join(unpackOldWorker(), "src/db");
await build({ entryPoints: [join(dir, "orders.ts")], outfile: join(dir, "orders.mjs"), format: "esm", platform: "node", logLevel: "silent" });
const MAIN = await import(pathToFileURL(join(dir, "orders.mjs")).href);
const OPS = "ops-token-0123456789abcdef0123456789abcdef";

async function gapOrder() {
  let sup, pay;
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
  const db = commerceDb(), bucket = new R2Shim(); // every migration, 0051 included
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft",
    SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY, PUBLIC_API_BASE: "https://api.example.test", OPS_ACTION_TOKEN: OPS,
  });
  const account = seedMember(db, "gap@example.test");
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const p = seedOrderableProof(db, account, { masterSha: sha256hex(MASTER_BYTES) });
  const pr = db.q("SELECT * FROM proofs")[0];
  await bucket.put(pr.master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  const q = insertQuoteRow(db, quoteRow(account, p.proofId, { piece_id: p.pieceId }));
  const orderId = MAIN.newId("ord");
  await db.batch(MAIN.createOrderStatements(db, {
    id: orderId, publicNumber: MAIN.newPublicNumber(), accountId: account, pieceId: p.pieceId, quoteId: q.id, clientIdempotencyKey: "gap-0123456789abcdef", now: Math.floor(Date.now() / 1000), currentAttemptNo: 1,
    snapshot: snapshotFor(q, { proof_id: p.proofId, master_id: pr.master_id, master_key: pr.master_key, master_sha256: pr.master_sha256, ordered_master_key: `masters/ordered/${orderId}/${pr.master_sha256}.png` }),
  }));
  db.raw.prepare("INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, idempotency_key, status, created_at) VALUES ('ca_gap', ?, 1, 'fake', ?, 'creating', ?)").run(orderId, `checkout:${orderId}:1`, Math.floor(Date.now() / 1000));
  return { db, env, bucket, account, cookie, call, orderId, proof: p, sup, pay };
}

test("#352: an order written by main's Worker after 0051 is still payable, printed and shown by the new Worker", async () => {
  const t = await gapOrder();
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_lines")[0].n, 0, "the premise: no line row");
  // 1. the buyer resumes payment
  const pay = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/checkout`, { cookie: t.cookie })).catch((e) => ({ status: `threw ${e.message}`, text: "" }));
  console.log("resume payment:", pay.status, pay.text.slice(0, 160));
  // 2. or had already opened the page under main's Worker, and pays now
  const s = await t.pay.createCheckoutSession({ idempotencyKey: `checkout:${t.orderId}:1`, orderId: t.orderId, attemptNo: 1, currency: "EUR", unitAmountMinor: 1234, productName: "x", taxCode: null, shippingAmountMinor: 111, shippingLabel: "x", deliveryDays: { min: null, max: null }, country: "DE", customerEmail: "", expiresAt: Math.floor(Date.now() / 1000) + 1800, successUrl: "", cancelUrl: "" });
  t.db.raw.prepare("UPDATE checkout_attempts SET status = 'open', session_id = ?, expires_at = ?").run(s.id, s.expiresAt);
  t.pay.complete(s.id);
  const evt = JSON.stringify({ id: "evt_gap", type: "checkout.session.completed", livemode: false, data: { object: { id: s.id } } });
  await quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  const paid = t.db.q("SELECT status s FROM orders")[0].s;
  const job = t.db.q("SELECT j.id, f.hold_until h FROM production_jobs j JOIN job_fulfilment f ON f.job_id = j.id")[0];
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: job.id }, job.h + 1));
  const o = (await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie })).json.order;
  const att = t.db.q("SELECT reason, detail_code, deadline_at d FROM order_attention")[0];
  const ops = (action) => quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, body: { action, params: {}, reason: "synthetic review action", idempotency_key: `rv-gap-${action}-0123456789`, operator: "ops-test" }, headers: { Authorization: `Bearer ${OPS}` } }));
  const re = await ops("resubmit"), close = await ops("close_job"), rp = await ops("reprint");
  console.log("after payment:", paid, "| after the hold:", o.status, JSON.stringify(att), "| items shown:", JSON.stringify(o.items), "| supplier orders:", t.sup.orders.size,
    "| resubmit", re.status, re.text, "| close_job", close.status, close.text, "| reprint", rp.status, rp.text);
  assert.equal(o.items.length, 1, "the order page shows the print");
  assert.equal(t.sup.orders.size, 1, "the paid print is ordered");
});
