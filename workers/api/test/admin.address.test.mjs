// REL-509 (#76) × REL-506a (#67): the workbench "Retry the supplier order"
// action with a corrected address (params.address). Admin only; reason
// required; same country only; field errors name fields and codes, never
// values; one idempotency key is one request; the audit log is append-only
// and never holds the address. Test Access signer, mock supplier, fake
// payments, local D1; synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
const SKU = "SYN-GICLEE-30X40-EU";
let sup;
beforeEach(() => {
  W.resetAccessKeyCache();
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let n = 0;
const key = () => `addr-${++n}-0123456789abcdef`;
const holdUntil = (t) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;

// Synthetic, distinctive values so a leak into the audit log is easy to see.
const FIX = { name: "Ersatz Empfängerin QX7", line1: "Korrekturweg 77 QX7", line2: "", city: "Berlin", region: "", postal_code: "10117", country: "DE" };

async function heldForAddress() {
  const t = await paidOrder({ env: { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } });
  for (const [email, role] of [["admin@example.test", "admin"], ["admin2@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "test suite operator" }));
  }
  sup.skus[SKU].countries = ["FR"];
  const r = await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, holdUntil(t) + 1));
  assert.deepEqual(r, { ended: "job_on_hold" });
  sup.skus[SKU].countries = ["DE", "FR"];
  t.act = (email, body) => quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: asOperator(email), body }));
  return t;
}
const addresses = (t) => t.db.q("SELECT seq, ship_to_json, reason, actor FROM order_addresses WHERE order_id = ? ORDER BY seq", t.orderId);
const audit = (t) => t.db.q("SELECT * FROM audit_log WHERE target_kind = 'order' AND action = 'resubmit' ORDER BY at, rowid");
const body = (address, k = key(), reason = "Customer phoned with the corrected street (synthetic)") => ({ action: "resubmit", reason, idempotency_key: k, params: { address } });

test("admin: a corrected address resubmits once, adds one revision, and the audit rows hold no address", async () => {
  const t = await heldForAddress();
  const k = key();
  const r = await t.act("admin@example.test", body(FIX, k));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.result, "resubmitted");
  const rows = addresses(t);
  assert.equal(rows.length, 2);
  assert.equal(JSON.parse(rows[1].ship_to_json).line1, FIX.line1);
  assert.equal(rows[1].reason, "address_fix");
  assert.equal(rows[1].actor, "ops");
  const job = t.db.q("SELECT state, address_seq FROM production_jobs WHERE id = ?", t.jobId)[0];
  assert.equal(job.address_seq, 2);
  const a = audit(t);
  assert.deepEqual(a.map((x) => x.outcome), ["requested", "applied"]);
  assert.equal(JSON.parse(a[1].after_json).address_changed, true);
  for (const row of a) for (const v of [FIX.name, FIX.line1, "QX7", "10117"]) assert.ok(!JSON.stringify(row).includes(v), `audit row carries ${v}`);
  // Through the audit API too.
  const list = await quiet(() => t.call("GET", "/v1/admin/audit?target=order:" + t.orderId, { headers: asOperator("admin@example.test") }));
  assert.equal(list.status, 200, list.text);
  assert.ok(!list.text.includes("QX7"));
});

test("duplicate submit: the same key and params replay the outcome with no second revision or supplier order; changed params are 409", async () => {
  const t = await heldForAddress();
  const k = key();
  const [a, b] = await Promise.all([t.act("admin@example.test", body(FIX, k)), t.act("admin@example.test", body(FIX, k))]);
  assert.deepEqual([a.status, b.status].sort(), [200, 200]);
  const c = await t.act("admin@example.test", body(FIX, k));
  assert.equal(c.status, 200);
  assert.equal(c.json.audit_id, a.json.audit_id);
  assert.equal(addresses(t).length, 2, "one revision");
  assert.equal(audit(t).filter((x) => x.outcome === "requested").length, 1, "one requested row");
  const d = await t.act("admin@example.test", body({ ...FIX, line1: "Anderer Weg 1" }, k));
  assert.equal(d.status, 409);
  assert.equal(d.json.error, "idempotency_key_reused");
  const e = await t.act("admin2@example.test", body(FIX, k));
  assert.equal(e.status, 409, "another operator cannot reuse the key");
  assert.equal(addresses(t).length, 2);
});

test("validation: field errors name fields and codes only; a country change is refused; nothing is written", async () => {
  const t = await heldForAddress();
  const before = JSON.stringify([addresses(t), audit(t)]);
  const bad = await t.act("admin@example.test", body({ ...FIX, line1: "", postal_code: "x".repeat(17), city: "Ber lin" }));
  assert.equal(bad.status, 422);
  assert.equal(bad.json.error, "invalid_params");
  assert.deepEqual(
    bad.json.fields.map((f) => `${f.field}:${f.code}`).sort(),
    ["city:invalid_characters", "line1:required", "postal_code:too_long"],
  );
  assert.ok(!bad.text.includes("xxxxxxxx") && !bad.text.includes("Ber"), "no submitted value echoed");
  const fmt = await t.act("admin@example.test", body({ ...FIX, postal_code: "ABCDE" }));
  assert.equal(fmt.status, 422);
  assert.deepEqual(fmt.json.fields, [{ field: "postal_code", code: "invalid_format" }]);
  const country = await t.act("admin@example.test", body({ ...FIX, country: "FR", postal_code: "75001" }));
  assert.equal(country.status, 422);
  assert.deepEqual(country.json.fields, [{ field: "country", code: "country_change_not_allowed" }]);
  const extra = await t.act("admin@example.test", body({ ...FIX, phone: "+49 30 000000" }));
  assert.equal(extra.status, 422);
  assert.deepEqual(extra.json.fields, [{ field: "ship_to.phone", code: "unknown_field" }]);
  const shortReason = await t.act("admin@example.test", body(FIX, key(), "too short"));
  assert.equal(shortReason.status, 422);
  assert.equal(shortReason.json.error, "reason_required");
  assert.equal(JSON.stringify([addresses(t), audit(t)]), before, "no revision and no audit row");
  // A fixed form with the same key then goes through (nothing was recorded under it).
  const k = key();
  assert.equal((await t.act("admin@example.test", body({ ...FIX, line1: "" }, k))).status, 422);
  const ok = await t.act("admin@example.test", body(FIX, k));
  assert.equal(ok.status, 200, ok.text);
});

test("support: resubmit with an address is 403 with one denied row and no revision; the audit log is append-only", async () => {
  const t = await heldForAddress();
  const r = await t.act("support@example.test", body(FIX));
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "role_forbidden");
  assert.equal(addresses(t).length, 1);
  const denied = audit(t);
  assert.equal(denied.length, 1);
  assert.equal(denied[0].outcome, "denied");
  assert.equal(denied[0].actor_role, "support");
  assert.ok(!JSON.stringify(denied[0]).includes("QX7"));
  assert.throws(() => t.db.raw.exec(`UPDATE audit_log SET reason = 'edited' WHERE id = '${denied[0].id}'`), /append_only/);
  assert.throws(() => t.db.raw.exec(`DELETE FROM audit_log WHERE id = '${denied[0].id}'`), /append_only/);
});
