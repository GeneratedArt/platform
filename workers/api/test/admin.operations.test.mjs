// What the operations pages read: why an order needs a person, the support
// requests linked to it, who acted in the audit log and on which order
// number, and the money queues with their amounts. Synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember, now } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, seedOrder, driveTo } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
let pay;
beforeEach(() => {
  W.resetAccessKeyCache();
  W.resetMockSupplier(new W.MockSupplier());
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.registerOrderMailer(null);
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
let n = 0;
const key = () => `ops-${++n}-0123456789abcdef`;
const ADMIN = "admin@example.test";
const SUPPORT = "support@example.test";

async function setup() {
  const t = await quiet(() => paidOrder({ env: { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1", SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1" } }));
  t.accounts = {};
  for (const [email, role] of [[ADMIN, "admin"], [SUPPORT, "support"]]) {
    t.accounts[email] = seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "operations page test" }));
  }
  t.number = t.db.q("SELECT public_number AS n FROM orders WHERE id = ?", t.orderId)[0].n;
  t.get = (email, path, headers = {}) => quiet(() => t.call("GET", path, { headers: { ...asOperator(email), ...headers }, origin: null }));
  t.act = (email, body) => quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: asOperator(email), body: { idempotency_key: key(), ...body } }));
  t.report = (body) => quiet(() => t.call("POST", "/v1/support/requests", { cookie: body.order_ref ? t.cookie : undefined, body: { idempotency_key: key(), ...body } })).then((r) => (assert.equal(r.status, 201, r.text), r.json.request_ref));
  return t;
}

test("order detail: the open attention with its reason, detail and deadline; none once it is resolved", async () => {
  const t = await setup();
  assert.equal((await t.get(SUPPORT, `/v1/admin/orders/${t.orderId}`)).json.attention, null);
  await quiet(() => W.openAttention(t.env, t.orderId, t.jobId, "address", "rejected_address"));
  const row = t.db.q("SELECT opened_at, deadline_at FROM order_attention WHERE order_id = ?", t.orderId)[0];
  const { attention } = (await t.get(SUPPORT, `/v1/admin/orders/${t.orderId}`)).json;
  assert.deepEqual(attention, { reason: "address", detail_code: "rejected_address", opened_at: row.opened_at, deadline_at: row.deadline_at, blocked_at: null });
  t.db.raw.prepare("UPDATE order_attention SET resolved_at = opened_at, resolution = 'cleared' WHERE order_id = ?").run(t.orderId);
  assert.equal((await t.get(SUPPORT, `/v1/admin/orders/${t.orderId}`)).json.attention, null);
});

test("order detail: the support requests of this order only, with text and photo numbers, and no contact email", async () => {
  const t = await setup();
  const ref = await t.report({ category: "damaged", order_ref: t.orderId, description: "The lower corner is bent." });
  await t.report({ category: "other", contact_email: "asker@example.test", description: "A general question.", turnstile_token: "mock-pass" });
  const id = t.db.q("SELECT id FROM support_requests WHERE ref = ?", ref)[0].id;
  for (const [seq, deleted] of [[1, null], [2, now()], [3, null]])
    t.db.raw.prepare("INSERT INTO support_photos (id, request_id, seq, order_id, uploader_session_hash, r2_key, content_type, bytes, sha256, created_at, deleted_at) VALUES (?, ?, ?, ?, 'h', ?, 'image/jpeg', 1, 'x', ?, ?)").run(`sph_${seq}`, id, seq, t.orderId, `support/sph_${seq}.jpg`, now(), deleted);
  for (const who of [SUPPORT, ADMIN]) {
    const r = await t.get(who, `/v1/admin/orders/${t.orderId}`);
    assert.deepEqual(r.json.support?.map(({ created_at, ...x }) => x), [{ ref, category: "damaged", state: "received", description: "The lower corner is bent.", photos: [1, 3] }]);
    assert.ok(!r.text.includes("asker@example.test") && !r.text.includes("r2_key"));
  }
});

test("support list: pages through every open request, each once, with or without an order", async () => {
  const t = await setup();
  const ins = t.db.raw.prepare("INSERT INTO support_requests (id, ref, category, description, contact_email, policy_flag, state, idempotency_key, created_at) VALUES (?, ?, 'other', 'q', 'asker@example.test', 'not_applicable', 'received', ?, ?)");
  for (let i = 0; i < 120; i++) ins.run(`sr_${i}`, `SR-${String(i).padStart(10, "0")}`, `k${i}`, 1000 + (i >> 2)); // four share each second
  const seen = [];
  let cursor = null;
  do {
    const r = await t.get(SUPPORT, `/v1/admin/support?state=open${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    assert.equal(r.status, 200, r.text);
    seen.push(...r.json.items.map((x) => x.ref));
    cursor = r.json.next_cursor;
  } while (cursor && seen.length < 500);
  assert.equal(seen.length, 120);
  assert.equal(new Set(seen).size, 120);
  assert.equal((await t.get(SUPPORT, "/v1/admin/support?cursor=nope")).status, 400);
});

test("support detail: the order number comes with the order id, and null without an order", async () => {
  const t = await setup();
  const a = await t.report({ category: "damaged", order_ref: t.orderId, description: "Bent." });
  const b = await t.report({ category: "other", contact_email: "asker@example.test", description: "Hello.", turnstile_token: "mock-pass" });
  assert.equal((await t.get(SUPPORT, `/v1/admin/support/${a}`)).json.request.public_number, t.number);
  assert.equal((await t.get(SUPPORT, `/v1/admin/support/${b}`)).json.request.public_number, null);
});

test("audit: who acted (sign-in email, null once it is gone), the order number and currency, no request fingerprint; support still gets 403", async () => {
  const t = await setup();
  const ref = await t.report({ category: "damaged", order_ref: t.orderId, description: "Bent." });
  assert.equal((await t.act(SUPPORT, { action: "note", reason: "customer called about delivery" })).status, 200);
  assert.equal((await t.act(ADMIN, { action: "refund", reason: "partial refund for a scuff", params: { amount_minor: 100 } })).status, 200);
  await quiet(() => t.call("POST", `/v1/admin/support/${ref}/state`, { headers: asOperator(SUPPORT), body: { state: "in_review", reason: "looking at the photos", idempotency_key: key() } }));
  const list = (await t.get(ADMIN, "/v1/admin/audit")).json.items;
  const of = (action, outcome) => list.find((x) => x.action === action && x.outcome === outcome);
  assert.equal(of("note", "applied").actor_email, SUPPORT);
  const refund = of("refund", "requested");
  assert.deepEqual([refund.actor_email, refund.order_ref, refund.order_id, refund.currency, refund.after.amount_minor], [ADMIN, t.number, t.orderId, "EUR", 100]);
  assert.deepEqual([of("support_in_review", "applied").order_ref, of("role_grant", "applied").actor_email], [null, null]);
  assert.ok(!JSON.stringify(list).includes("request_fp"));

  const s = await t.get(SUPPORT, "/v1/admin/audit");
  assert.deepEqual([s.status, s.json.error], [403, "role_forbidden"]);
  assert.ok(!s.text.includes("@") && !s.text.includes(t.number));
  // An address that is not verified is not the one they signed in with; a deleted one is gone.
  t.db.raw.prepare("UPDATE identities SET verified_at = NULL WHERE account_id = ?").run(t.accounts[SUPPORT]);
  assert.equal((await t.get(ADMIN, "/v1/admin/audit?action=note")).json.items[0].actor_email, null);
  t.db.raw.prepare("DELETE FROM identities WHERE account_id = ?").run(t.accounts[SUPPORT]);
  assert.equal((await t.get(ADMIN, "/v1/admin/audit?action=note")).json.items[0].actor_email, null);
});

test("audit: the filter takes an order number as people type it, an order id or a reference, from a header so it stays out of the address", async () => {
  const t = await setup();
  await t.act(ADMIN, { action: "note", reason: "customer called about delivery" });
  const { orderId: other } = await seedOrder(t.db, t.account);
  await driveTo(t.db, other, "paid");
  await quiet(() => t.call("POST", `/v1/admin/orders/${other}/actions`, { headers: asOperator(ADMIN), body: { action: "note", reason: "a note on another order", idempotency_key: key() } }));
  const targets = async (typed) => (await t.get(ADMIN, "/v1/admin/audit", { "X-Order-Ref": typed })).json.items.map((x) => x.target_id);
  for (const typed of [t.number, ` ${t.number.toLowerCase()} `, t.number.replace("-", " "), t.orderId]) assert.deepEqual(await targets(typed), [t.orderId], typed);
  assert.deepEqual(await targets("GA-0000000000"), []);
  assert.equal((await t.get(ADMIN, `/v1/admin/audit?target_id=${t.orderId}`)).json.items.length, 1);
  const pre = await quiet(() => t.call("OPTIONS", "/v1/admin/audit", { headers: { "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-order-ref" } }));
  assert.match(pre.headers.get("access-control-allow-headers"), /X-Order-Ref/i);
});

test("orders search: part of a number finds the order in any state for both roles, from a header; too short is refused; no role finds nothing", async () => {
  const t = await setup();
  const { orderId: other } = await seedOrder(t.db, t.account);
  await driveTo(t.db, other, "delivered");
  await seedOrder(t.db, t.account); // waits for payment: not an order the workbench lists
  const number = (id) => t.db.q("SELECT public_number AS n FROM orders WHERE id = ?", id)[0].n;
  t.db.raw.prepare("UPDATE orders SET public_number = 'GA-01ZZZZZZ04' WHERE id = ?").run(other);
  const find = (who, ref) => t.get(who, "/v1/admin/orders?queue=disputed", { "X-Order-Ref": ref });
  for (const who of [SUPPORT, ADMIN]) {
    for (const ref of [t.number, t.number.toLowerCase(), t.number.slice(4), ` ${t.number.replace("-", " ")} `]) {
      const r = await find(who, ref);
      assert.deepEqual(r.json.items.map((x) => x.id), [t.orderId], ref);
      assert.match(r.json.items[0].recipient_masked, /^.•••$/);
    }
    assert.deepEqual((await find(who, "olzz")).json.items.map((x) => x.id), [other], "O and L are read as 0 and 1");
    assert.deepEqual((await find(who, "GA-0000000000")).json.items, []);
    for (const bad of ["123", "%%%%", "GA-0000000000000", ""]) assert.equal((await find(who, bad)).status, 400, bad);
  }
  assert.equal(number(other), "GA-01ZZZZZZ04");
  seedMember(t.db, "norole@example.test");
  assert.equal((await find("norole@example.test", t.number)).status, 404);
  assert.equal((await quiet(() => t.call("GET", "/v1/admin/orders", { cookie: t.cookie, origin: null, headers: { "X-Order-Ref": t.number } }))).status, 404);
  const pre = await quiet(() => t.call("OPTIONS", "/v1/admin/orders", { headers: { "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-order-ref" } }));
  assert.match(pre.headers.get("access-control-allow-headers"), /X-Order-Ref/i);
});

test("queues: the longest wait comes first, over pages too; a row carries its cause and no typed text", async () => {
  const t = await setup();
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const { orderId } = await seedOrder(t.db, t.account);
    await driveTo(t.db, orderId, "needs_attention");
    t.db.raw.prepare("UPDATE orders SET created_at = ? WHERE id = ?").run(1000 + i, orderId);
    // The oldest order has waited the shortest; two share a second.
    t.db.raw.prepare("INSERT INTO order_attention (id, order_id, reason, detail_code, opened_at, deadline_at) VALUES (?, ?, 'address', 'rejected_address', ?, 9000000000)").run(`att_${i}`, orderId, 5000 - (i >> 1));
    ids.push(orderId);
  }
  const seen = [];
  let cursor = null;
  do {
    const r = await t.get(SUPPORT, `/v1/admin/orders?queue=needs_attention&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    seen.push(...r.json.items);
    cursor = r.json.next_cursor;
  } while (cursor && seen.length < 20);
  assert.deepEqual(seen.map((x) => x.id).sort(), [...ids].sort());
  assert.deepEqual(seen.map((x) => x.waiting_since), [4998, 4999, 4999, 5000, 5000]);
  assert.deepEqual(seen[0].attention, [{ reason: "address", detail_code: "rejected_address", deadline_at: 9000000000, blocked_at: null }]);

  const ref = await t.report({ category: "damaged", order_ref: t.orderId, description: "The lower corner is bent." });
  await t.act(SUPPORT, { action: "open_issue", reason: "asked for the street number", params: { type: "address" } });
  const q = await t.get(SUPPORT, "/v1/admin/orders?queue=issues");
  assert.deepEqual(q.json.items[0].issues.find((x) => x.support_ref), { type: "damage", source: "customer", support_ref: ref, photos: 0 });
  assert.equal(q.json.items[0].issues.length, 2);
  assert.ok(!/corner|street number/.test(q.text));
  const all = (await t.get(SUPPORT, "/v1/admin/orders?queue=all")).json.items;
  assert.deepEqual(all.at(-1).id, ids[0], "all orders: newest first, as before");
  assert.ok(!("waiting_since" in all[0]));
});

test("order detail: notes by role and not by name; support reads only the notes of support; a refused action is no note", async () => {
  const t = await setup();
  const ship = JSON.parse(t.db.q("SELECT ship_to_json AS s FROM order_snapshots WHERE order_id = ?", t.orderId)[0].s);
  const email = t.db.q("SELECT contact_email AS e FROM order_snapshots WHERE order_id = ?", t.orderId)[0].e;
  const surname = ship.name.split(" ").at(-1);
  assert.equal((await t.act(SUPPORT, { action: "note", reason: "customer called about delivery" })).status, 200);
  assert.equal((await t.act(ADMIN, { action: "note", reason: `Mail ${email.toUpperCase()} or other@example.test: ${surname}, ${ship.line1}, ${ship.postal_code} asked twice` })).status, 200);
  assert.equal((await t.act(SUPPORT, { action: "refund", reason: "support tries a refund" })).status, 403);
  const read = async (who) => (await t.get(who, `/v1/admin/orders/${t.orderId}`)).json.notes;
  const s = await read(SUPPORT);
  assert.deepEqual(s.map((x) => [x.role, x.text]), [["support", "customer called about delivery"], ["admin", null]]);
  assert.deepEqual(Object.keys(s[0]).sort(), ["at", "role", "text"]);
  assert.ok((await read(ADMIN))[1].text.includes(ship.line1));
  assert.equal((await t.get(SUPPORT, "/v1/admin/audit")).status, 403, "the audit log itself stays closed");
});

test("order detail: whatever an admin typed, support does not read it; in a support note the known details are blanked in the spellings people use", async () => {
  const t = await setup();
  const gb = { name: "Anna O'Neil", line1: "1 Example Road", line2: "--", city: "Example", region: "", postal_code: "SW1A 1AA", country: "GB" };
  const de = { ...gb, name: "Test Müller", line1: "Musterstraße 1", postal_code: "10115", country: "DE" };
  const add = t.db.raw.prepare("INSERT INTO order_addresses (order_id, seq, ship_to_json, reason, actor, created_at) VALUES (?, ?, ?, 'address_fix', 'ops', 1)");
  add.run(t.orderId, 2, JSON.stringify(gb));
  add.run(t.orderId, 3, JSON.stringify(de));
  const typed = [
    ["Send to 1 example road, SW1A1AA instead please", "Send to •••, ••• instead please"],
    ["Musterstrasse 1 and Musterstr. 1 are the same", "••• and ••• are the same"],
    ["Mu\u0308ller, Mueller  1  Example  Road; Example Road 1", "•••, •••  •••; ••• 1"],
    ["Anna O\u2019Neil and ONeil at sw1a-1aa called", "••• and ••• at ••• called"],
    ["Mail a.b@example.test about the frame - no hurry", "Mail ••• about the frame - no hurry"],
  ];
  const read = async (who) => (await t.get(who, `/v1/admin/orders/${t.orderId}`)).json.notes.map((x) => x.text);
  for (const [text] of [...typed, ["New address is 7 Other Lane, Leeds LS1 4AP"]]) assert.equal((await t.act(ADMIN, { action: "note", reason: text })).status, 200);
  assert.deepEqual(await read(SUPPORT), Array(6).fill(null));
  assert.equal((await read(ADMIN))[5], "New address is 7 Other Lane, Leeds LS1 4AP");
  for (const [text] of typed) assert.equal((await t.act(SUPPORT, { action: "note", reason: text })).status, 200);
  assert.deepEqual((await read(SUPPORT)).slice(6), typed.map((x) => x[1]));
  // Erased: nothing is known to blank by.
  const { orderId } = await seedOrder(t.db, t.account);
  await driveTo(t.db, orderId, "delivered");
  t.orderId = orderId;
  await t.act(SUPPORT, { action: "note", reason: "customer called about delivery" });
  assert.deepEqual(await read(SUPPORT), ["customer called about delivery"]);
  assert.equal(await W.eraseOrderContact(t.env, orderId, now()), "erased");
  assert.deepEqual(await read(SUPPORT), [null]);
});

test("stuck: a paid order says whether it has a print job; a cancel answers with the money it refunded, also when repeated", async () => {
  const t = await setup();
  const { orderId: bare } = await seedOrder(t.db, t.account);
  await driveTo(t.db, bare, "paid");
  t.db.raw.prepare("DELETE FROM production_jobs WHERE order_id = ?").run(bare);
  t.db.raw.exec("UPDATE orders SET updated_at = 1000");
  const items = (await t.get(SUPPORT, "/v1/admin/orders?queue=stuck")).json.items;
  assert.deepEqual(Object.fromEntries(items.map((x) => [x.id, x.has_print_job])), { [t.orderId]: true, [bare]: false });

  const left = (await t.get(ADMIN, `/v1/admin/orders/${t.orderId}`)).json.payment.refundable_minor;
  await t.act(ADMIN, { action: "refund", reason: "partial refund for a scuff", params: { amount_minor: 500 } });
  const body = { action: "cancel", reason: "customer changed their mind", idempotency_key: key() };
  for (let i = 0; i < 2; i++) assert.equal((await t.act(ADMIN, body)).json.amount_minor, left - 500);
});

test("order detail: what is left to refund counts a refund that is under way", async () => {
  const t = await setup();
  const left = async () => (await t.get(ADMIN, `/v1/admin/orders/${t.orderId}`)).json.payment.refundable_minor;
  const all = await left();
  await t.act(ADMIN, { action: "refund", reason: "partial refund for a scuff", params: { amount_minor: 100 } });
  assert.equal(await left(), all - 100);
});

test("audit: a full refund and a cancel of an order record the amount, also when the print is cancelled first", async () => {
  for (const [action, result] of [["refund", "refund_requested"], ["cancel", "cancelled"]]) {
    const t = await setup();
    const total = t.db.q("SELECT captured_minor AS c FROM orders WHERE id = ?", t.orderId)[0].c;
    assert.equal((await t.act(ADMIN, { action, reason: "customer changed their mind" })).status, 200);
    const row = (await t.get(ADMIN, `/v1/admin/audit?action=${action}`)).json.items.find((x) => x.outcome === "applied");
    assert.deepEqual([row.after.result, row.after.amount_minor], [result, total]);
  }
});

test("money queues: each failed refund still owed, and each open dispute, with amount, currency, cause and date", async () => {
  const t = await setup();
  await t.act(ADMIN, { action: "refund", reason: "partial refund for a scuff", params: { amount_minor: 500 } });
  const rf = t.db.q("SELECT id, provider_refund_id AS p FROM refunds")[0];
  pay.setRefund(rf.p, "failed", "expired_or_canceled_card");
  await quiet(() => W.applyRefundEvent(t.env, pay.refunds.get(rf.p)));
  const failedAt = t.db.q("SELECT updated_at AS u FROM refunds WHERE id = ?", rf.id)[0].u;
  const q = await t.get(SUPPORT, "/v1/admin/orders?queue=refund_failed");
  assert.deepEqual(q.json.items[0].refunds_failed, [{ amount_minor: 500, currency: "EUR", failure_code: "expired_or_canceled_card", failed_at: failedAt, second_payment: false }]);
  // Paid out by a later refund: no longer owed, so no longer listed.
  const again = await t.act(ADMIN, { action: "refund", reason: "second try for the scuff", params: { amount_minor: 500 } });
  assert.equal(again.status, 200, again.text);
  assert.equal((await t.get(SUPPORT, "/v1/admin/orders?queue=refund_failed")).json.items.length, 0);

  const { orderId } = await seedOrder(t.db, t.account);
  await driveTo(t.db, orderId, "disputed");
  const add = t.db.raw.prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, due_by, outcome, opened_at, closed_at, updated_at) VALUES (?, ?, 'pi_x', ?, 'EUR', ?, ?, ?, ?, 1, ?, 1)");
  add.run("dp_open", orderId, 1345, "fraudulent", "needs_response", 2_000_000_000, null, null);
  add.run("dp_closed", orderId, 99, "duplicate", "won", null, "won", 5);
  const d = await t.get(SUPPORT, "/v1/admin/orders?queue=disputed");
  assert.deepEqual(d.json.items[0].disputes, [{ amount_minor: 1345, currency: "EUR", reason_code: "fraudulent", status: "needs_response", due_by: 2_000_000_000 }]);
  const all = await t.get(SUPPORT, "/v1/admin/orders?queue=all");
  assert.ok(all.json.items.every((x) => !("disputes" in x) && !("refunds_failed" in x)), "only the money queues carry amounts");
});

test("money queues: a failed refund of a second payment says so, because Refund on the order pays back the first one", async () => {
  const t = await setup();
  t.db.raw.prepare("INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, failure_code, idempotency_key, requested_by, created_at, updated_at) VALUES ('rf_dup', ?, 'pi_second', 1345, 1345, 'EUR', 'duplicate_payment', 'failed', 'declined', 'refund:rf_dup', 'system', 5, 5)").run(t.orderId);
  const { items } = (await t.get(SUPPORT, "/v1/admin/orders?queue=refund_failed")).json;
  assert.deepEqual(items[0].refunds_failed, [{ amount_minor: 1345, currency: "EUR", failure_code: "declined", failed_at: 5, second_payment: true }]);
});

test("audit: a role change says whose role it is, by verified email; other entries carry none", async () => {
  const t = await setup();
  await t.act(ADMIN, { action: "note", reason: "customer called about delivery" });
  const emails = async () => Object.fromEntries((await t.get(ADMIN, "/v1/admin/audit")).json.items.map((x) => [x.after?.role ?? x.action, x.target_email]));
  assert.deepEqual(await emails(), { admin: ADMIN, support: SUPPORT, note: null });
  t.db.raw.prepare("DELETE FROM identities WHERE account_id = ?").run(t.accounts[SUPPORT]);
  assert.deepEqual(await emails(), { admin: ADMIN, support: null, note: null });
});

test("reconciliation: a mismatch on an order says the order's currency; a charge without an order keeps its own", async () => {
  const t = await setup();
  const add = t.db.raw.prepare("INSERT INTO ledger_mismatches (id, dedupe_key, run_id, kind, severity, provider, order_id, provider_ref, actual_json, first_seen_at, last_seen_at, state) VALUES (?, ?, 'lr_t', ?, 'critical', 'payment', ?, 'pi_x', '{\"amount_minor\":4200}', 1, 1, 'open')");
  add.run(`lm_${"a".repeat(24)}`, "a", "duplicate_charge", t.orderId);
  add.run(`lm_${"b".repeat(24)}`, "b", "orphan_charge", null);
  const { items } = (await t.get(SUPPORT, "/v1/admin/reconciliation")).json;
  assert.deepEqual(items.map((x) => [x.kind, x.order_ref, x.currency]).sort(), [["duplicate_charge", t.number, "EUR"], ["orphan_charge", null, null]]);
});
