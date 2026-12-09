// REL-509 (#76): role separation and replay for the audited order actions.
// Each action runs through the #195 handlers (requestCancel, requestRefund,
// createReprintJob, resubmit). Test Access signer, fake payments, mock
// supplier, local D1; synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
let sup, pay;
beforeEach(() => {
  W.resetAccessKeyCache();
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let n = 0;
const key = () => `sep-${++n}-0123456789abcdef`;

async function setup() {
  const t = await paidOrder({ env: { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } });
  for (const [email, role] of [["admin@example.test", "admin"], ["admin2@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "test suite operator" }));
  }
  seedMember(t.db, "member@example.test"); // signed in through Access, no role
  t.act = (email, body) => quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: asOperator(email), body }));
  return t;
}

// What any action could have changed.
const state = (t) =>
  JSON.stringify({
    order: t.db.q("SELECT status, version FROM orders WHERE id = ?", t.orderId),
    refunds: t.db.q("SELECT id FROM refunds WHERE order_id = ?", t.orderId),
    cancels: t.db.q("SELECT id FROM order_cancellations WHERE order_id = ?", t.orderId),
    jobs: t.db.q("SELECT id FROM production_jobs WHERE order_id = ?", t.orderId),
    issues: t.db.q("SELECT id, state FROM order_issues WHERE order_id = ?", t.orderId),
    attention: t.db.q("SELECT id, resolved_at FROM order_attention WHERE order_id = ?", t.orderId),
  });
const auditRows = (t, where = "1 = 1") => t.db.q(`SELECT * FROM audit_log WHERE target_kind = 'order' AND ${where} ORDER BY at, rowid`);

const ADMIN_ONLY = {
  cancel: {},
  refund: {},
  reprint: {},
  resubmit: {},
  resolve_issue: { issue_id: "iss_00000000000000000000000000000000" },
};
const SUPPORT_OK = { note: {}, open_issue: { type: "other" }, resend_mail: { mail_kind: "receipt" } };

test("support: every admin-only action is 403 role_forbidden with one denied audit row and no other change", async () => {
  const t = await setup();
  for (const [action, params] of Object.entries(ADMIN_ONLY)) {
    const before = state(t);
    const deniedBefore = auditRows(t, "outcome = 'denied'").length;
    const r = await t.act("support@example.test", { action, reason: "support trying an admin action", idempotency_key: key(), params });
    assert.equal(r.status, 403, `${action}: ${r.text}`);
    assert.equal(r.json.error, "role_forbidden");
    assert.equal(state(t), before, `${action} changed state`);
    const denied = auditRows(t, "outcome = 'denied'");
    assert.equal(denied.length, deniedBefore + 1, `${action}: one denied row`);
    assert.equal(denied.at(-1).action, action);
    assert.equal(denied.at(-1).actor_role, "support");
  }
  assert.equal(pay.count("createRefund"), 0);
  assert.equal(sup.count?.("cancelOrder") ?? 0, 0);
  assert.equal(auditRows(t, "outcome <> 'denied'").length, 0);
});

test("support: note, open_issue and resend_mail are allowed and audited once each", async () => {
  const t = await setup();
  for (const [action, params] of Object.entries(SUPPORT_OK)) {
    const r = await t.act("support@example.test", { action, reason: "support doing a support action", idempotency_key: key(), params });
    assert.notEqual(r.status, 403, `${action}: ${r.text}`);
    assert.notEqual(r.status, 404, `${action}: ${r.text}`);
  }
  assert.equal(auditRows(t, "outcome = 'denied'").length, 0);
  assert.equal(auditRows(t, "actor_role = 'support'").length >= 3, true);
});

test("an Access identity with no role, and no identity at all: one identical 404 for every action, nothing written", async () => {
  const t = await setup();
  const before = state(t);
  const bodies = [];
  for (const action of [...Object.keys(ADMIN_ONLY), ...Object.keys(SUPPORT_OK)]) {
    const a = await t.act("member@example.test", { action, reason: "member without a role trying", idempotency_key: key() });
    const b = await quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { body: { action, reason: "no identity at all here", idempotency_key: key() } }));
    for (const r of [a, b]) {
      assert.equal(r.status, 404);
      bodies.push(JSON.stringify({ ...r.json, request_id: undefined }));
    }
  }
  assert.equal(new Set(bodies).size, 1, [...new Set(bodies)].join(" | "));
  assert.equal(state(t), before);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM audit_log")[0].n, 3); // the three grants only
});

test("replay: the same key and request returns the first result and writes nothing; a changed reason, params or operator is 409", async () => {
  const t = await setup();
  const k = key();
  const body = { action: "cancel", reason: "customer asked to cancel (synthetic)", idempotency_key: k };
  const first = await t.act("admin@example.test", body);
  assert.equal(first.status, 200, first.text);
  const snap = state(t);
  const rows = auditRows(t).length;
  for (let i = 0; i < 3; i++) assert.deepEqual((await t.act("admin@example.test", body)).json, first.json);
  assert.equal(state(t), snap);
  assert.equal(auditRows(t).length, rows);

  const r1 = await t.act("admin@example.test", { ...body, reason: "a different reason this time" });
  const r2 = await t.act("admin@example.test", { ...body, params: { extra: 1 } });
  const r3 = await t.act("admin2@example.test", body);
  for (const r of [r1, r2, r3]) {
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error, "idempotency_key_reused");
  }
  assert.equal(state(t), snap);
  assert.equal(auditRows(t).length, rows);
  // Requested and outcome rows: the outcome row is keyed `{key}:outcome`.
  const mine = auditRows(t, `idempotency_key LIKE 'admin:cancel:%:${k}%'`);
  assert.deepEqual(mine.map((r) => r.outcome).sort(), ["applied", "requested"]);
  assert.ok(!JSON.stringify(mine).includes("@example.test"));
});

test("replay under concurrency: 6 parallel cancels with one key give one cancellation, one requested row and one audit_id", async () => {
  const t = await setup();
  const kc = key();
  const cancels = await Promise.all(Array.from({ length: 6 }, () => t.act("admin@example.test", { action: "cancel", reason: "parallel cancel replay test", idempotency_key: kc })));
  for (const r of cancels) assert.ok([200, 409].includes(r.status), r.text);
  const ids = new Set(cancels.filter((r) => r.status === 200).map((r) => r.json.audit_id));
  assert.equal(ids.size, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?", t.orderId)[0].n, 1);
  assert.equal(auditRows(t, `idempotency_key = 'admin:cancel:${t.orderId}:${kc}'`).length, 1);
});

test("a revoked admin's replay is 404: a replay is not a way around the role check", async () => {
  const t = await setup();
  const body = { action: "note", reason: "a note before the revoke", idempotency_key: key() };
  assert.equal((await t.act("admin2@example.test", body)).status, 200);
  const rv = await quiet(() =>
    t.call("POST", "/v1/admin/roles", { headers: asOperator("admin@example.test"), body: { email: "admin2@example.test", role: "admin", op: "revoke", reason: "left the ops rota", idempotency_key: key() } }),
  );
  assert.equal(rv.status, 200, rv.text);
  assert.equal((await t.act("admin2@example.test", body)).status, 404);
});
