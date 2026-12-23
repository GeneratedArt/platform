// REL-405 (#59), from the review of #355: the checkout_started event and the checkout itself.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { caller } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";
const W = await loadCommerceWorker();
let pay;
beforeEach(() => { pay = new W.FakePayments(); W.resetFakePayments(pay); W.resetMockSupplier(new W.MockSupplier()); W.mockDatapoints.length = 0; });
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const started = () => W.mockDatapoints.filter((d) => d.blobs[0] === "checkout_started").length;
let n = 0;
async function setup() {
  const db = commerceDb();
  db.raw.prepare("UPDATE variants SET sku = 'GA-PRINT-GICLEE-30X40'").run();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", ANALYTICS_MOCK: "1" });
  const account = seedMember(db, `rv${++n}@example.test`);
  const cookie = seedSession(db, account).cookie;
  const call = caller(W.default, env);
  const { proofId } = seedOrderableProof(db, account);
  const q = await call("POST", "/v1/quotes", { cookie, body: { proof_id: proofId, ship_to: ADDRESSES.DE } });
  const create = () => quiet(() => call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `rv-${n}-0123456789abcdef` } }));
  return { db, env, call, cookie, create };
}
test("a failed read made only for the event does not refuse the buyer a payment page that is already open", async () => {
  const t = await setup();
  const prepare = t.db.prepare.bind(t.db);
  t.db.prepare = (sql) => { if (/^SELECT sku FROM variants WHERE id/.test(sql)) throw new Error("D1_ERROR: synthetic transient failure"); return prepare(sql); };
  const r = await t.create();
  assert.equal(t.db.q("SELECT status s FROM checkout_attempts")[0].s, "open");
  assert.equal(r.status, 201, r.text);
});
test("checkout_started is counted when the order's first payment page is attempt 2 (the provider was down for attempt 1)", async () => {
  const t = await setup();
  pay.script.createCheckoutSession = () => { throw new W.PaymentError("unavailable", "down"); };
  assert.equal((await t.create()).status, 502);
  // later: the provider refuses the old expiry, as openCreating() expects, and attempt 2 opens
  t.db.raw.exec("UPDATE checkout_attempts SET created_at = created_at - 7200");
  let first = true;
  pay.script.createCheckoutSession = () => { if (first) { first = false; delete pay.script.createCheckoutSession; throw new W.PaymentError("invalid_request", "expires_at", 400); } };
  const r = await t.create();
  assert.ok(r.json.checkout?.url, r.text);
  assert.deepEqual(t.db.q("SELECT attempt_no n, status s FROM checkout_attempts ORDER BY attempt_no").map((a) => `${a.n}:${a.s}`), ["1:expired", "2:open"]);
  assert.equal(started(), 1);
});
