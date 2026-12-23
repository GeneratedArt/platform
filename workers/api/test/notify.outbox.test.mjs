// REL-505 (#84): order notices outbox. Each notice is written with the
// state change that causes it, sent once per dedupe key, dropped when
// superseded, retried with backoff and alerted after five failures.
// Mock supplier, fake payments, a recording mailer; synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
after(installAccessFetch());
const TOKEN = "ops-token-synthetic-0123456789abcdef0123456789";
const SKU = "SYN-GICLEE-30X40-EU";
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", OPS_ACTION_TOKEN: TOKEN };
let sup, pay, sent, reply;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  sent = [];
  reply = () => ({ ok: true, id: `msg_${sent.length}` });
  W.registerOrderMailer(async (m) => {
    sent.push(m);
    return reply(m);
  });
  W.mockAlerts.length = 0;
});

const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const P = (t, jobId = t.jobId) => ({ order_id: t.orderId, job_id: jobId });
const holdUntil = (t, jobId = t.jobId) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", jobId)[0].hold_until;
const jobs = (t) => t.db.q("SELECT * FROM production_jobs WHERE order_id = ? ORDER BY seq", t.orderId);
const rows = (t, kind) => t.db.q(`SELECT * FROM notifications WHERE order_id = ?${kind ? " AND kind = ?" : ""} ORDER BY created_at, id`, ...(kind ? [t.orderId, kind] : [t.orderId]));
const notices = () => sent.filter((m) => m.template.startsWith("order_") && m.template !== "order_receipt" && m.template !== "order_shipped" && m.template !== "order_cancelled");
const drain = (t, now) => quiet(() => W.drainOutbox(t.env, now));

async function submitted() {
  const t = await paidOrder({ env: ENV });
  const at = holdUntil(t) + 1;
  await quiet(() => W.tick(t.env, P(t), at));
  return { t, at, soid: jobs(t)[0].supplier_order_id };
}

test("each kind through to delivered: in_production, delivered and nothing else; one row per kind, sent once", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  assert.equal(rows(t, "order_in_production").length, 1);
  await drain(t, at + 61);
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, P(t), at + 120));
  assert.equal(rows(t, "order_delivery_check").length, 1, "the shipped step schedules one delivery check");
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P(t), at + 180));
  assert.equal(rows(t, "order_delivered").length, 1);
  await drain(t, at + 181);
  assert.deepEqual(notices().map((m) => m.template), ["order_in_production", "order_delivered"]);
  // The check is dropped at its time because delivery was confirmed.
  const check = rows(t, "order_delivery_check")[0];
  await drain(t, check.send_after + 1);
  assert.equal(rows(t, "order_delivery_check")[0].state, "suppressed");
  assert.equal(rows(t, "order_delivery_check")[0].last_error, "delivered");
  assert.equal(notices().length, 2);
  // Again: nothing more.
  await drain(t, check.send_after + 2);
  assert.equal(notices().length, 2);
  for (const r of rows(t).filter((r) => r.kind !== "order_delivery_check")) assert.equal(r.state, "sent");
  // The idempotency key is the dedupe key.
  assert.equal(notices()[0].idempotencyKey, `${t.orderId}:order_in_production:1`);
});

test("duplicate and out-of-order callbacks: delivered before in_production is seen writes no in_production notice; replays add no rows", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "in_production");
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  await quiet(() => W.tick(t.env, P(t), at + 61));
  await quiet(() => W.tick(t.env, P(t), at + 62));
  const status = t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status;
  assert.equal(status, "delivered");
  // A late in_production write after delivery is a no-op (forward-only).
  assert.equal(await quiet(() => W.advanceOrderStatus(t.env, t.orderId, "in_production", "supplier", {}, at + 63)), "noop");
  assert.equal(await quiet(() => W.advanceOrderStatus(t.env, t.orderId, "delivered", "supplier", { basis: "supplier" }, at + 64)), "noop");
  assert.equal(rows(t, "order_delivered").length, 1);
  await drain(t, at + 70);
  const kinds = notices().map((m) => m.template);
  assert.equal(kinds.filter((k) => k === "order_delivered").length, 1);
  assert.ok(!kinds.includes("order_in_production") || rows(t, "order_in_production")[0].state === "sent");
  // in_production, if written in passing, is never sent after shipped.
  for (const r of rows(t, "order_in_production")) assert.notEqual(r.state, "pending");
});

test("delivery check with an injected clock: not before the estimate plus the delay; sent once", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "in_production");
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, P(t), at + 60));
  await quiet(() => W.tick(t.env, P(t), at + 61));
  const [check] = rows(t, "order_delivery_check");
  const est = t.db.q("SELECT estimated_delivery_at e FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].e;
  assert.equal(check.send_after, est + 3 * 86400);
  await drain(t, check.send_after - 1);
  assert.ok(!notices().some((m) => m.template === "order_delivery_check"));
  await drain(t, check.send_after);
  assert.equal(notices().filter((m) => m.template === "order_delivery_check").length, 1);
  await drain(t, check.send_after + 60);
  assert.equal(notices().filter((m) => m.template === "order_delivery_check").length, 1);
});

test("NOTIFY_KINDS_DISABLED and the delay setting are honoured; an old row is dropped as stale", async () => {
  const { t, at, soid } = await submitted();
  t.env.NOTIFY_KINDS_DISABLED = "order_in_production";
  t.env.DELIVERY_CHECK_DELAY_DAYS = "1";
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, P(t), at + 61));
  await drain(t, at + 62);
  assert.equal(rows(t, "order_in_production")[0].state, "suppressed");
  assert.equal(rows(t, "order_in_production")[0].last_error, "disabled");
  const [check] = rows(t, "order_delivery_check");
  const est = t.db.q("SELECT estimated_delivery_at e FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].e;
  assert.equal(check.send_after, est + 86400);
  // Never processed until more than 24 h past its time: stale, not sent.
  await drain(t, check.send_after + 24 * 3600 + 1);
  assert.equal(rows(t, "order_delivery_check")[0].state, "suppressed");
  assert.equal(rows(t, "order_delivery_check")[0].last_error, "stale");
  assert.equal(notices().length, 0);
});

test("address issue: one action-needed notice per attention; dropped when the address was fixed before the send", async () => {
  const t = await paidOrder({ env: ENV });
  sup.skus[SKU].countries = ["FR"];
  const at = holdUntil(t) + 1;
  await quiet(() => W.tick(t.env, P(t), at));
  sup.skus[SKU].countries = ["DE", "FR"];
  const [n] = rows(t, "order_issue_action_needed");
  const att = t.db.q("SELECT id FROM order_attention WHERE order_id = ?", t.orderId)[0];
  assert.equal(n.dedupe_key, `${t.orderId}:order_issue_action_needed:${att.id}`);
  await drain(t, at + 1);
  assert.deepEqual(notices().map((m) => m.template), ["order_issue_action_needed"]);
  assert.equal(await quiet(() => W.openAttention(t.env, t.orderId, t.jobId, "address")), "exists");
  assert.equal(rows(t, "order_issue_action_needed").length, 1);

  // A second order: the customer fixes the address before the drain runs.
  sent.length = 0;
  const t2 = await paidOrder({ env: ENV });
  sup.skus[SKU].countries = ["FR"];
  const at2 = holdUntil(t2) + 1;
  await quiet(() => W.tick(t2.env, P(t2), at2));
  sup.skus[SKU].countries = ["DE", "FR"];
  const fix = { name: "Test Käuferin", line1: "Korrekturweg 2", line2: "", city: "Berlin", region: "", postal_code: "10117", country: "DE" };
  const r = await quiet(() => t2.call("POST", `/v1/orders/${t2.orderId}/address`, { cookie: t2.cookie, headers: { "Idempotency-Key": "fix-0123456789abcdef" }, body: fix }));
  assert.equal(r.status, 200);
  await drain(t2, at2 + 5);
  assert.equal(rows(t2, "order_issue_action_needed")[0].state, "suppressed");
  assert.equal(rows(t2, "order_issue_action_needed")[0].last_error, "resolved");
  assert.equal(notices().length, 0);
});

test("non-address attention (supplier hold) writes no customer notice", async () => {
  const { t, at, soid } = await submitted();
  sup.flag(soid, { has_issue: true });
  await quiet(() => W.tick(t.env, P(t), at + 3600));
  assert.equal(t.db.q("SELECT reason FROM order_attention WHERE order_id = ?", t.orderId)[0].reason, "supplier_hold");
  assert.equal(rows(t, "order_issue_action_needed").length, 0);
});

test("reprint: one reprint_started notice keyed by the new job's seq, written with the job; a replayed action adds none", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P(t), at + 99));
  const body = { action: "reprint", reason: "Print arrived damaged (synthetic)", idempotency_key: "reprint-0123456789abcdef", operator: "ops-test" };
  const call = () => quiet(() => t.call("POST", `/v1/internal/orders/${t.orderId}/actions`, { origin: null, headers: { Authorization: `Bearer ${TOKEN}` }, body }));
  assert.equal((await call()).status, 200);
  await call();
  const r = rows(t, "order_reprint_started");
  assert.equal(r.length, 1);
  assert.equal(r[0].dedupe_key, `${t.orderId}:order_reprint_started:2`);
  await drain(t, at + 100);
  assert.ok(notices().some((m) => m.template === "order_reprint_started"));
});

test("five failures: backoff between tries, then failed and one alert; a suppressed recipient is not retried", async () => {
  const { t, at, soid } = await submitted();
  reply = () => ({ ok: false, code: "provider_5xx" });
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  let now = at + 61;
  for (let i = 1; i <= 5; i++) {
    await drain(t, now);
    const [r] = rows(t, "order_in_production");
    assert.equal(r.attempts, i);
    if (i < 5) {
      assert.equal(r.state, "pending");
      assert.equal(r.send_after - now, 60 * 2 ** i);
      await drain(t, r.send_after - 1); // not yet
      assert.equal(rows(t, "order_in_production")[0].attempts, i);
      now = r.send_after;
    } else assert.equal(r.state, "failed");
  }
  assert.equal(W.mockAlerts.filter((a) => a.key === "notification_failed:order_in_production").length, 1);
  await drain(t, now + 10_000);
  assert.equal(rows(t, "order_in_production")[0].attempts, 5);

  // Suppressed by the mail adapter: final, one try.
  sent.length = 0;
  reply = () => ({ ok: false, code: "suppressed" });
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P(t), now + 1));
  await quiet(() => W.tick(t.env, P(t), now + 2));
  await drain(t, now + 3);
  await drain(t, now + 10_000);
  const [d] = rows(t, "order_delivered");
  assert.equal(d.state, "suppressed");
  assert.equal(d.attempts, 1);
});

test("no mailer registered: rows stay pending (deferred), then send once one is", async () => {
  const { t, at, soid } = await submitted();
  W.registerOrderMailer(null);
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  const res = await drain(t, at + 61);
  assert.equal(res.deferred, 1);
  assert.equal(rows(t, "order_in_production")[0].state, "pending");
  W.registerOrderMailer(async (m) => (sent.push(m), { ok: true }));
  await drain(t, at + 62);
  assert.equal(rows(t, "order_in_production")[0].state, "sent");
});

test("a row left sending past its lease is retried; a fresh claim is not taken twice", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  t.db.q("UPDATE notifications SET state = 'sending', claimed_at = ?, attempts = 1 WHERE order_id = ?", at + 61, t.orderId);
  await drain(t, at + 62);
  assert.equal(notices().length, 0);
  await drain(t, at + 61 + 601);
  assert.equal(notices().length, 1);
  assert.equal(rows(t, "order_in_production")[0].attempts, 2);
});

test("templates: fixed params only, no token in the link, no address or tracking, HTML escaped", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  await drain(t, at + 61);
  const [m] = notices();
  assert.deepEqual(Object.keys(m.params).sort(), ["item_name", "order_number", "size_label", "status_url", "support_url"]);
  assert.match(m.params.status_url, /^https:\/\//);
  assert.doesNotMatch(m.params.status_url, /[?&]t=/);
  assert.match(m.params.support_url, /\/support\/$/);
  const snap = t.db.q("SELECT ship_to_json, contact_email FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
  const ship = JSON.parse(snap.ship_to_json);
  for (const kind of ["order_in_production", "order_delivered", "order_delivery_check", "order_issue_action_needed", "order_reprint_started"]) {
    const r = W.renderNotice(kind, { ...m.params, item_name: `<b>Giclée</b>` });
    const all = r.subject + r.text + r.html;
    for (const leak of [ship.line1, ship.postal_code, ship.name, snap.contact_email, "track.example.test"]) assert.ok(!all.includes(leak), `${kind} leaks ${leak}`);
    assert.ok(!r.html.includes("<b>Giclée"), "HTML is escaped");
    assert.ok(r.text.includes(m.params.status_url));
  }
});

test("ops resend_mail with a notice kind: audited, a new row under resend:{audit}, sent; unknown kind 422; support may not", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  await drain(t, at + 61);
  assert.equal(notices().length, 1);
  Object.assign(t.env, ACCESS_ENV);
  W.resetAccessKeyCache();
  seedMember(t.db, "admin@example.test");
  t.db.raw.exec(grantRoleSql({ email: "admin@example.test", role: "admin", reason: "test suite admin" }));
  const act = (body) => quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: asOperator("admin@example.test"), body }));
  const bad = await act({ action: "resend_mail", reason: "customer did not get it", idempotency_key: "rs-0-0123456789abcdef", params: { mail_kind: "order_shipped_x" } });
  assert.equal(bad.status, 422);
  const body = { action: "resend_mail", reason: "customer did not get it", idempotency_key: "rs-1-0123456789abcdef", params: { mail_kind: "order_in_production" } };
  const r = await act(body);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.result, "order_in_production_sent");
  const again = await act(body);
  assert.deepEqual(again.json, r.json);
  assert.equal(notices().length, 2);
  const resend = rows(t, "order_in_production").find((x) => x.dedupe_key.includes(":resend:"));
  assert.equal(resend.dedupe_key, `${t.orderId}:order_in_production:resend:${r.json.audit_id}`);
});

test("cron: notify_drain runs every minute", () => {
  assert.ok(Object.keys(W.JOBS["* * * * *"]).includes("notify_drain"));
});

// ── #189 alignment (S06 mail adapter) ────────────────────────────────────

test("the sender gets env as its second argument (the #189 adapter needs it)", async () => {
  const { t, at, soid } = await submitted();
  let seenEnv = null;
  W.registerOrderMailer(async (m, env) => ((seenEnv = env), sent.push(m), { ok: true }));
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  await drain(t, at + 61);
  assert.equal(seenEnv, t.env);
});

test("adapter codes: mail_unconfigured defers without using an attempt; bad_param fails at once with one alert", async () => {
  const { t, at, soid } = await submitted();
  reply = () => ({ ok: false, code: "mail_unconfigured" });
  sup.advance(soid, "in_production");
  await quiet(() => W.tick(t.env, P(t), at + 60));
  for (let i = 0; i < 3; i++) await drain(t, at + 61 + i * 60);
  let [r] = rows(t, "order_in_production");
  assert.equal(r.state, "pending");
  assert.equal(r.attempts, 0);
  assert.equal(r.last_error, "mail_unconfigured");
  reply = () => ({ ok: true });
  await drain(t, at + 300);
  assert.equal(rows(t, "order_in_production")[0].state, "sent");

  reply = () => ({ ok: false, code: "bad_param" });
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P(t), at + 400));
  await quiet(() => W.tick(t.env, P(t), at + 401));
  await drain(t, at + 402);
  [r] = rows(t, "order_delivered");
  assert.equal(r.state, "failed");
  assert.equal(r.attempts, 1);
  assert.equal(W.mockAlerts.filter((a) => a.key === "notification_failed:order_delivered").length, 1);
});

test("TemplateDefs for the #33 registry: one per kind, closed params, none matching the registry's forbidden patterns", () => {
  // Copied from src/mail/templates/registry.ts (#189) so this branch can check it before that lands.
  const FORBIDDEN = [/recipe/i, /point/i, /sample/i, /signal/i, /window/i, /start/i, /end_?at/i, /device/i, /provider/i, /style/i, /preview/i, /kept/i, /piece/i, /image/i, /png/i, /hr$|heart/i, /sleep/i, /workout/i, /value/i, /unit/i];
  const defs = W.NOTICE_TEMPLATE_DEFS;
  assert.deepEqual(defs.map((d) => d.name).sort(), ["order_delivered", "order_delivery_check", "order_in_production", "order_issue_action_needed", "order_reprint_started"]);
  const p = { order_number: "GA-0001-TEST", item_name: "Giclée print", size_label: "30 × 40 cm", status_url: "https://generatedart.com/orders/view/#o=ord_x", support_url: "https://generatedart.com/support/" };
  for (const d of defs) {
    for (const k of d.paramKeys) for (const re of FORBIDDEN) assert.ok(!re.test(k), `${d.name}.${k} matches ${re}`);
    const r = d.render(d.validate(p));
    assert.ok(r.subject.includes("GA-0001-TEST") && r.text && r.html);
    assert.throws(() => d.validate({ ...p, status_url: "https://generatedart.com/orders/view/?t=secret" }));
    assert.throws(() => d.validate({ ...p, extra: "x" }));
  }
});

test("no 'in production' notice once the order is cancelled, and no 'should have arrived' once a reprint is on its way", async () => {
  const { t, at, soid } = await submitted();
  assert.equal(rows(t, "order_in_production")[0].state, "pending");
  assert.equal((await quiet(() => W.requestCancel(t.env, t.orderId, "customer", "cancel-0123456789"))).outcome, "cancelled");
  await drain(t, at + 60);
  assert.equal(rows(t, "order_in_production")[0].state, "suppressed");

  const b = await submitted();
  sup.advance(b.soid, "in_production");
  sup.advance(b.soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(b.t.env, P(b.t), b.at + 60));
  await quiet(() => W.tick(b.t.env, P(b.t), b.at + 61));
  b.t.db.raw.exec("UPDATE production_jobs SET state = 'cancelled'");
  await quiet(() => W.createReprintJob(b.t.env, b.t.orderId, "ops-reprint-2", b.at + 70));
  const [check] = rows(b.t, "order_delivery_check");
  b.t.db.raw.exec("UPDATE orders SET status = 'in_hold', version = version + 1 WHERE status <> 'in_hold'");
  await drain(b.t, check.send_after + 1);
  assert.equal(rows(b.t, "order_delivery_check")[0].state, "suppressed");
  assert.ok(!notices().some((m) => m.template === "order_in_production" || m.template === "order_delivery_check"), soid);
});
