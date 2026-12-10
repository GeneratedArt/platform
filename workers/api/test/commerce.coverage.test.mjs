// S07 commerce coverage (#57-#67, #79, #84, #85): cases the per-issue suites
// leave implicit, each stated as the contract it pins. Fake payments, mock
// supplier, local D1, synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { caller } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession, captureLogs } from "./helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES, paidOrder } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
let pay, sup;
beforeEach(() => {
  W.resetAccessKeyCache();
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

let n = 0;
function setup(over = {}) {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", ...over });
  const email = `cov${++n}@example.test`;
  const account = seedMember(db, email);
  const s = seedSession(db, account);
  return { db, env, account, email, cookie: s.cookie, call: caller(W.default, env) };
}
async function quote(t, proofId, ship = ADDRESSES.DE) {
  const r = await t.call("POST", "/v1/quotes", { cookie: t.cookie, body: { proof_id: proofId, ship_to: ship } });
  assert.equal(r.status, 201, r.text);
  return r.json.quote;
}
const order = (t, quoteId, k) => t.call("POST", "/v1/orders", { cookie: t.cookie, body: { quote_id: quoteId }, headers: { "Idempotency-Key": k } });

// ── #59 order creation ───────────────────────────────────────────────────
test("#59: two different keys racing on one quote redeem it once: one order, one attempt, one provider session", async () => {
  const t = setup();
  const { proofId } = seedOrderableProof(t.db, t.account);
  const q = await quote(t, proofId);
  const rs = await quiet(() => Promise.all(["race-key-a-0123456789", "race-key-b-0123456789", "race-key-c-0123456789"].map((k) => order(t, q.id, k))));
  const ids = new Set(rs.filter((r) => r.status === 200 || r.status === 201).map((r) => r.json.order?.id).filter(Boolean));
  assert.equal(ids.size, 1, JSON.stringify(rs.map((r) => [r.status, r.json.error ?? r.json.order?.id])));
  for (const r of rs) assert.ok([200, 201, 409].includes(r.status), r.text);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders")[0].n, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM checkout_attempts")[0].n, 1);
  assert.equal(pay.count("createCheckoutSession"), 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM quotes WHERE id = ? AND redeemed_at IS NOT NULL", q.id)[0].n, 1);
});

// ── #62 fulfilment ───────────────────────────────────────────────────────
test("#62: the job is persisted as submitting (attempt counted) before the supplier create is called; a lost create retries once by reference", async () => {
  const t = await paidOrder();
  const seen = [];
  sup.script.createOrder = () => {
    // Read the job row as the supplier is being called.
    seen.push(t.db.q("SELECT j.state, s.submit_attempts FROM production_jobs j JOIN supplier_jobs s ON s.job_id = j.id WHERE j.id = ?", t.jobId)[0]);
    throw new W.SupplierError("unavailable", "lost response");
  };
  await assert.rejects(quiet(() => W.submitJob(t.env, t.jobId)));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].state, "submitting", "write-ahead: the row says submitting before any create");
  assert.ok(seen[0].submit_attempts >= 1, "the attempt is counted before the call");
  delete sup.script.createOrder;
  const r = await quiet(() => W.submitJob(t.env, t.jobId, { leaseSeconds: 0 }));
  assert.equal(r.state, "submitted");
  const ops = sup.calls.map((c) => c.op).filter((o) => o === "findOrdersByReference" || o === "createOrder");
  assert.deepEqual(ops, ["findOrdersByReference", "createOrder", "findOrdersByReference", "createOrder"], "lookup before every create");
});

// ── #79 ledger match ─────────────────────────────────────────────────────
test("#79: a repeated ledger run over the same critical mismatches sends no second alert and opens nothing new", async () => {
  W.mockAlerts.length = 0;
  const env = { LEDGER_MATCH_ENABLED: "1", ALERT_MOCK: "1", ANALYTICS_MOCK: "1" };
  const t = await paidOrder({ env });
  const hold = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 1));
  pay.orphanCharge(4200); // provider-only charge
  sup.injectOrder("job_not_ours_0000000000000000"); // supplier-only order
  const now = Math.floor(Date.now() / 1000) + 3600;
  const r1 = await quiet(() => W.runLedgerMatch(t.env, { start: true, now }));
  assert.ok(r1.opened >= 2, JSON.stringify(r1));
  const pages = () => W.mockAlerts.filter((a) => String(a.key).startsWith("ledger_mismatch:")).map((a) => a.key).sort();
  const first = pages();
  assert.ok(first.includes("ledger_mismatch:orphan_charge"), JSON.stringify(first));
  assert.equal(new Set(first).size, first.length, "one alert per kind");
  const rows = t.db.q("SELECT COUNT(*) n FROM ledger_mismatches")[0].n;
  const r2 = await quiet(() => W.runLedgerMatch(t.env, { start: true, now: now + 60 }));
  assert.equal(r2.opened, 0, JSON.stringify(r2));
  assert.deepEqual(pages(), first, "second run adds no alert");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM ledger_mismatches")[0].n, rows);
});

// ── #85 support ──────────────────────────────────────────────────────────
const SUPPORT_ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1", ...ACCESS_ENV };
let sk = 0;
const skey = () => `cov-sup-${++sk}-0123456789abcdef`;
async function supportSetup() {
  W.registerOrderMailer(async () => ({ ok: true }));
  W.mockAlerts.length = 0;
  const t = await paidOrder({ env: SUPPORT_ENV });
  for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "coverage test operator" }));
  }
  t.A = () => asOperator("admin@example.test");
  t.S = () => asOperator("support@example.test");
  return t;
}

test("#85: an anonymous general question is queued for support with no order and no order issue; the stored record has the documented shape", async () => {
  const t = await supportSetup();
  const issuesBefore = t.db.q("SELECT COUNT(*) n FROM order_issues")[0].n;
  const r = await quiet(() => t.call("POST", "/v1/support/requests", { body: { category: "order_question", description: "When do frames ship?", contact_email: "asker@example.test", idempotency_key: skey(), turnstile_token: "mock-pass:support_request" } }));
  assert.equal(r.status, 201, r.text);
  assert.match(r.json.request_ref, /^SR-[0-9A-Z]{10}$/);
  const [row] = t.db.q("SELECT * FROM support_requests WHERE ref = ?", r.json.request_ref);
  assert.equal(row.order_id, null);
  assert.equal(row.account_id, null);
  assert.equal(row.order_issue_id, null);
  assert.equal(row.category, "order_question");
  assert.equal(row.state, "received");
  assert.equal(row.contact_email, "asker@example.test");
  assert.ok(row.idempotency_key && row.created_at > 0);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_issues")[0].n, issuesBefore, "no order issue for a general question");
  assert.equal(W.mockAlerts.filter((a) => String(a.key).startsWith("order_issue_reported")).length, 0);
  const q = await quiet(() => t.call("GET", "/v1/admin/support", { headers: t.S(), origin: null }));
  assert.equal(q.status, 200);
  const item = q.json.items.find((i) => i.ref === r.json.request_ref);
  assert.ok(item, "listed in the open support queue");
  assert.equal(item.order_id, null);
  assert.equal(item.category, "order_question");
  assert.equal(item.state, "received");
});

test("#85: a signed-in request naming another member's order is refused like an unknown order and stores nothing", async () => {
  const t = await supportSetup();
  const other = await paidOrder({ env: SUPPORT_ENV });
  const ask = (ref) => quiet(() => t.call("POST", "/v1/support/requests", { cookie: t.cookie, body: { category: "damaged", order_ref: ref, description: "bent corner", idempotency_key: skey() } }));
  const theirs = await ask(other.orderId);
  const unknown = await ask("ord_" + "0".repeat(32));
  assert.equal(theirs.status, 404, theirs.text);
  assert.equal(theirs.json.error, unknown.json.error);
  assert.deepEqual(Object.keys(theirs.json).sort(), Object.keys(unknown.json).sort());
  assert.equal(t.db.q("SELECT COUNT(*) n FROM support_requests")[0].n, 0);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_issues WHERE order_id = ? AND source = 'customer'", other.orderId)[0].n, 0);
});

test("#85: an operator resolve refused before the order action leaves no audit row; the retry with the same key records exactly the given reason once", async () => {
  const t = await supportSetup();
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h + 1));
  const ref = (await quiet(() => t.call("POST", "/v1/support/requests", { cookie: t.cookie, body: { category: "quality", order_ref: t.orderId, description: "colour off", idempotency_key: skey() } }))).json.request_ref;
  const k = skey();
  const reason = "quality below standard, partial refund agreed";
  const resolve = () => quiet(() => t.call("POST", `/v1/admin/support/${ref}/state`, { headers: t.A(), body: { state: "resolved", resolution: "refund", reason, idempotency_key: k } }));
  const audits = () => t.db.q("SELECT id, action, reason, outcome FROM audit_log WHERE target_kind = 'support_request' AND target_id = ?", ref);
  const first = await resolve();
  assert.equal(first.status, 409);
  assert.equal(first.json.error, "resolution_not_applied");
  assert.deepEqual(audits(), []);
  const rf = await quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: t.A(), body: { action: "refund", reason: "quality below standard, partial", idempotency_key: skey(), params: { amount_minor: 100 } } }));
  assert.equal(rf.status, 200, rf.text);
  const retry = await resolve();
  assert.equal(retry.status, 200, JSON.stringify(retry.json));
  const again = await resolve();
  assert.equal(again.json.audit_id, retry.json.audit_id, "a replay returns the same audit");
  const rows = audits();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].action, rows[0].reason, rows[0].outcome], ["support_resolved", reason, "applied"]);
  assert.equal(t.db.q("SELECT resolve_audit_id FROM support_requests WHERE ref = ?", ref)[0].resolve_audit_id, rows[0].id);
});
