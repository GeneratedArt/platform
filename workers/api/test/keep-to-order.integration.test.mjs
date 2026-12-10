// Integration across the two stacks on the assembled tree, through the real
// routes only (no seeded proof rows): Keep (REL-303/305 #45, #46) → proof
// and verified master (REL-307/308 #53, #54) → server quote (REL-401) →
// order and hosted checkout (REL-402) → paid by the fake provider's
// webhook → the workflow's master copy (REL-404) is the very file the buyer
// approved. Also: samples and unapproved proofs never reach a quote.
// Synthetic inputs, mock renderer, fake payments; no network.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { caller, loadModule } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { makePng } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";
import { commerceDb, loadCommerceWorker, ADDRESSES, CATALOG, VARIANT_ID, WEBHOOK_SECRET, TOKEN_KEY, signWebhook } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const Ex = await loadModule("client/engine/examples.ts", "k2o-examples");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const variant = CATALOG.variants.find((v) => v.id === VARIANT_ID);

beforeEach(() => { W.resetFakePayments(new W.FakePayments()); W.resetMockSupplier(new W.MockSupplier()); });

function world() {
  const bucket = new R2Shim();
  const env = makeEnv({
    CONSUMER_DB: commerceDb(), CONSUMER_BUCKET: bucket,
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40),
    CONSUMER_KEEP_ENABLED: "1", MASTER_RENDER_MOCK: "1", PROOFS_ENABLED: "1",
    SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft",
    SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY,
    PUBLIC_API_BASE: "https://api.example.test",
  });
  return { env, bucket, db: env.CONSUMER_DB, call: caller(W.default, env) };
}
async function member(w, purposes = ["make_artwork", "keep_recipe", "print_and_send_to_printer"]) {
  const acct = seedMember(w.db, `k${randomBytes(4).toString("hex")}@example.test`);
  const s = seedSession(w.db, acct);
  const t = (await w.call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  for (const purpose of purposes) {
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await w.call("POST", "/v1/consents", { cookie: s.cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.ok(r.status === 200 || r.status === 201, r.text);
  }
  return { acct, ...s };
}
async function keep(w, cookie, { sample = false } = {}) {
  const r = sample ? Ex.EXAMPLES[0].recipe : syntheticRecipe(3);
  const k = await w.call("POST", "/v1/pieces", {
    cookie, headers: { "Idempotency-Key": randomUUID() },
    body: {
      schema_version: 1, engine_version: "1.0.0", style_id: sample ? Ex.EXAMPLES[0].painter : "flow", capture_t_ms: 12000,
      recipe: { points_q16: r.points.map((p) => Math.round(p * 65535)) },
      provenance: { source_class: "import", signal_kind: sample ? "other" : "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
      preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
    },
  });
  assert.equal(k.status, 201, k.text);
  return k.json.piece;
}
async function readyProof(w, cookie, pieceId) {
  const c = await w.call("POST", `/v1/pieces/${pieceId}/proofs`, { cookie, body: { variant_id: VARIANT_ID, crop: { x: 0, y: 0, scale: 1000 } } });
  assert.equal(c.status, 201, c.text);
  const g = await w.call("GET", `/v1/pieces/${pieceId}/proofs/${c.json.proof.id}`, { cookie });
  assert.equal(g.json.proof.state, "ready", g.text);
  return g.json.proof;
}

test("Keep → proof → approve → quote → order → paid: the ordered master is the approved file, byte for byte", async () => {
  const w = world();
  const a = await member(w);
  const piece = await keep(w, a.cookie);
  const proof = await readyProof(w, a.cookie, piece.id);

  // not approved yet: no quote
  const early = await w.call("POST", "/v1/quotes", { cookie: a.cookie, body: { proof_id: proof.id, ship_to: ADDRESSES.DE } });
  assert.equal(early.status, 409, early.text);
  assert.equal(early.json.error, "proof_not_approved");

  const ap = await w.call("POST", `/v1/pieces/${piece.id}/proofs/${proof.id}/approve`, { cookie: a.cookie, body: { acknowledged: true } });
  assert.equal(ap.status, 200, ap.text);
  const pr = w.db.raw.prepare("SELECT * FROM proofs WHERE id = ?").get(proof.id);
  const draft = w.bucket.objects.get(pr.master_key).bytes;
  assert.equal(sha(draft), pr.master_sha256, "approval binds the stored master's hash");

  // server price from the catalogue; nothing from the client
  const q = await w.call("POST", "/v1/quotes", { cookie: a.cookie, body: { proof_id: proof.id, ship_to: ADDRESSES.DE } });
  assert.equal(q.status, 201, q.text);
  assert.equal(q.json.quote.item.amount_minor, variant.unit_amount_minor);
  assert.equal(q.json.quote.total.amount_minor, q.json.quote.item.amount_minor + q.json.quote.shipping.amount_minor);
  assert.equal(q.json.quote.proof_id, proof.id);

  const o = await w.call("POST", "/v1/orders", { cookie: a.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": "k2o-0123456789abcdef-1" } });
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const snap = w.db.raw.prepare("SELECT * FROM order_snapshots WHERE order_id = ?").get(orderId);
  assert.equal(snap.proof_id, proof.id);
  assert.equal(snap.master_sha256, pr.master_sha256, "the snapshot carries the approved hash");
  assert.equal(snap.master_key, pr.master_key);
  assert.equal(snap.total_minor, q.json.quote.total.amount_minor);

  const sid = w.db.raw.prepare("SELECT session_id FROM checkout_attempts WHERE order_id = ?").get(orderId).session_id;
  W.fakePayments().complete(sid);
  const evt = JSON.stringify({ id: `evt_k2o_${randomBytes(3).toString("hex")}`, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
  const hook = await w.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } });
  assert.equal(hook.status, 200, hook.text);
  const view = await w.call("GET", `/v1/orders/${orderId}`, { cookie: a.cookie });
  assert.equal(view.json.order.display_state, "paid", view.text);

  const job = w.db.raw.prepare("SELECT * FROM production_jobs WHERE order_id = ?").get(orderId);
  const mc = await W.steps.stepMasterCopy(w.env, { order_id: orderId, job_id: job.id });
  assert.ok(mc.key?.startsWith(`masters/ordered/${orderId}/`), JSON.stringify(mc));
  assert.equal(sha(w.bucket.objects.get(mc.key).bytes), pr.master_sha256, "never re-rendered: the approved bytes");

  // the approved proof is frozen; the piece can't be deleted out from under the ordered copy
  assert.throws(() => w.db.raw.prepare("UPDATE proofs SET crop_json = '{}' WHERE id = ?").run(proof.id));
  const del = await w.call("DELETE", `/v1/pieces/${piece.id}`, { cookie: a.cookie });
  if (del.status === 200 || del.status === 204) {
    assert.ok(w.bucket.objects.get(mc.key), "deleting the piece keeps the ordered master");
    assert.ok(w.db.raw.prepare("SELECT 1 FROM order_snapshots WHERE order_id = ?").get(orderId), "and the order record");
  } else {
    assert.equal(del.status, 409, del.text);
  }
});

test("a sample never becomes a proof or a quote; another account's proof is not found", async () => {
  const w = world();
  const a = await member(w);
  const sample = await keep(w, a.cookie, { sample: true });
  const sp = await w.call("POST", `/v1/pieces/${sample.id}/proofs`, { cookie: a.cookie, body: { variant_id: VARIANT_ID, crop: { x: 0, y: 0, scale: 1000 } } });
  assert.equal(sp.status, 409, sp.text);

  const piece = await keep(w, a.cookie);
  const proof = await readyProof(w, a.cookie, piece.id);
  await w.call("POST", `/v1/pieces/${piece.id}/proofs/${proof.id}/approve`, { cookie: a.cookie, body: { acknowledged: true } });
  const b = await member(w);
  const other = await w.call("POST", "/v1/quotes", { cookie: b.cookie, body: { proof_id: proof.id, ship_to: ADDRESSES.DE } });
  assert.equal(other.status, 404, other.text);
});

test("print consent: without print_and_send_to_printer the proof and quote work but the order is refused until it is given", async () => {
  const w = world();
  const a = await member(w, ["make_artwork", "keep_recipe"]);
  const piece = await keep(w, a.cookie);
  const proof = await readyProof(w, a.cookie, piece.id);
  const ap = await w.call("POST", `/v1/pieces/${piece.id}/proofs/${proof.id}/approve`, { cookie: a.cookie, body: { acknowledged: true } });
  assert.equal(ap.status, 200, ap.text);
  const q = await w.call("POST", "/v1/quotes", { cookie: a.cookie, body: { proof_id: proof.id, ship_to: ADDRESSES.DE } });
  assert.equal(q.status, 201, q.text);
  const order = () => w.call("POST", "/v1/orders", { cookie: a.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": "k2o-0123456789abcdef-3" } });
  const refused = await order();
  assert.equal(refused.status, 403, refused.text);
  assert.equal(refused.json.error, "consent_required");
  assert.equal(w.db.raw.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 0, "no order row on refusal");
  const t = (await w.call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  const text = t.texts.find((x) => x.purpose === "print_and_send_to_printer");
  await w.call("POST", "/v1/consents", { cookie: a.cookie, body: { purpose: text.purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
  const ok = await order();
  assert.equal(ok.status, 201, ok.text);
});
