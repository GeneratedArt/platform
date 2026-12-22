// REL-505 (#84) acceptance: the order mails a buyer gets, end to end. Real
// supplier callback route, outbox, order mail adapter and mock transport;
// mock supplier, fake payments, injected clock. Synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { KVShim } from "./helpers/d1.mjs";
import { loadModule } from "./helpers/app.mjs";
import { paidOrder, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { RESERVED, WINDOW_START, sentinelRecipe, sentinelSeries } from "./leak/sentinels.mjs";
import { scan } from "./leak/scan.mjs";

const W = await loadCommerceWorker();
const { orderMailAdapter } = await loadModule("src/mail/orderMail.ts", "order-mail");
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test" };
const KINDS = ["order_in_production", "order_delivered", "order_delivery_check", "order_issue_action_needed", "order_reprint_started"];
let sup, sent;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  sent = [];
  W.registerOrderMailer((m, env) => (sent.push(m), orderMailAdapter(m, env)));
  W.mockAlerts.length = 0;
});
after(() => W.registerOrderMailer(null));

const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const tick = (t, now, jobId = t.jobId) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: jobId }, now));
const drain = (t, now) => quiet(() => W.drainOutbox(t.env, now));
const rows = (t, kind) => t.db.q("SELECT * FROM notifications WHERE order_id = ? AND kind = ? ORDER BY created_at, id", t.orderId, kind);
const status = (t) => t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status;
const outbox = (t) => t.db.q("SELECT * FROM mail_mock_outbox ORDER BY rowid");
const templates = (t) => outbox(t).map((m) => m.template);
const holdOf = (t, jobId = t.jobId) => t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", jobId)[0].h;
const soidOf = (t, jobId = t.jobId) => t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", jobId)[0].s;
const SHIPMENT = { id: "shp_1", tracking_url: "https://track.example.test/1" };

// Paid, past the hold and accepted by the supplier: status in_production,
// its notice written and not yet sent.
async function submitted(over = {}) {
  const t = await quiet(() => paidOrder({ env: ENV, ...over }));
  const at = holdOf(t) + 1;
  await tick(t, at);
  assert.equal(status(t), "in_production");
  assert.deepEqual(rows(t, "order_in_production").map((r) => r.state), ["pending"]);
  return { t, at, soid: soidOf(t) };
}
// A supplier callback through the public route. A fresh limiter stands for
// the 30 s between callbacks, so each one is re-fetched.
async function callback(t) {
  const { callbackUrl } = await W.jobTokens(t.env, t.jobId, t.db.q("SELECT token_version v FROM supplier_jobs WHERE job_id = ?", t.jobId)[0].v);
  t.env.RATE_LIMIT = new KVShim();
  const gets = sup.count("getOrder");
  const r = await quiet(() => t.call("POST", new URL(callbackUrl).pathname, { origin: null, body: '{"stage":"ignored"}' }));
  assert.equal(r.status, 200, r.text);
  assert.equal(sup.count("getOrder"), gets + 1, "the callback re-fetched the order");
}

test("paid to delivered: exactly receipt, in_production, shipped, delivered, in that order, to the order contact", async () => {
  const { t, at, soid } = await submitted();
  await drain(t, at + 1);
  sup.advance(soid, "in_production");
  await tick(t, at + 60);
  await drain(t, at + 61);
  sup.advance(soid, "shipped", SHIPMENT);
  await tick(t, at + 120);
  await drain(t, at + 121);
  sup.advance(soid, "delivered");
  await tick(t, at + 180);
  for (let i = 0; i < 3; i++) await drain(t, at + 181 + i * 3600);
  assert.equal(status(t), "delivered");
  const four = ["order_receipt", "order_in_production", "order_shipped", "order_delivered"];
  assert.deepEqual(sent.map((m) => m.template), four, "handed to the registered mailer");
  assert.deepEqual(templates(t), four, "accepted by the transport");
  assert.ok(outbox(t).every((m) => m.to_address === t.email));
});

for (const early of [false, true]) {
  test(`supplier callbacks out of order (shipped, then in-production twice), in-production notice ${early ? "already sent" : "still pending"} at shipping: one of each that applies, none for production after shipped`, async () => {
    const { t, at, soid } = await submitted();
    if (early) await drain(t, at + 1);
    sup.advance(soid, "shipped", SHIPMENT);
    await callback(t);
    assert.equal(t.db.q("SELECT stage FROM supplier_jobs WHERE job_id = ?", t.jobId)[0].stage, "shipped", "applied by the callback itself");
    await tick(t, at + 60);
    await drain(t, at + 61);
    assert.equal(status(t), "shipped");
    for (let i = 0; i < 2; i++) {
      sup.advance(soid, "in_production"); // a stale view from the supplier
      await callback(t);
      await tick(t, at + 120 + i * 60);
      await drain(t, at + 121 + i * 60);
      assert.equal(status(t), "shipped", "never moves back");
    }
    sup.advance(soid, "delivered");
    await callback(t);
    await tick(t, at + 300);
    await drain(t, at + 301);
    await drain(t, at + 7200);
    assert.deepEqual(templates(t), ["order_receipt", ...(early ? ["order_in_production"] : []), "order_shipped", "order_delivered"]);
    const p = rows(t, "order_in_production");
    assert.equal(p.length, 1);
    assert.deepEqual([p[0].state, p[0].last_error], early ? ["sent", null] : ["suppressed", "superseded"]);
    assert.equal(rows(t, "order_delivered").length, 1);
  });
}

test("crash after the transport accepted and before the row is marked sent: past the lease the row ends sent and the transport holds at most two", async () => {
  const { t, at } = await submitted();
  // Without the adapter's own dedupe: the outbox's at-least-once bound.
  const accepted = [];
  W.registerOrderMailer(async (m) => (accepted.push(m), { ok: true, id: `msg_${accepted.length}` }));
  const orig = t.db.prepare.bind(t.db);
  let crashed = 0;
  t.db.prepare = (sql) => {
    if (crashed || !/UPDATE notifications SET state = 'sent'/.test(sql)) return orig(sql);
    crashed++;
    return { bind: () => ({ run: async () => { throw new Error("injected crash before sent"); } }) };
  };
  await assert.rejects(drain(t, at + 1), /injected crash/);
  assert.equal(crashed, 1);
  assert.equal(accepted.length, 1);
  assert.equal(rows(t, "order_in_production")[0].state, "sending");
  await drain(t, at + 300);
  assert.equal(accepted.length, 1, "inside the lease nobody resends");
  await drain(t, at + 1 + 601);
  await drain(t, at + 7200);
  assert.equal(rows(t, "order_in_production")[0].state, "sent");
  assert.equal(accepted.length, 2);
  assert.equal(accepted[0].idempotencyKey, accepted[1].idempotencyKey, "a provider can drop the second");
});

test("the same crash with the real adapter: its key dedupe leaves one message in the transport", async () => {
  const { t, at } = await submitted();
  const orig = t.db.prepare.bind(t.db);
  let crashed = 0;
  t.db.prepare = (sql) => {
    if (crashed || !/UPDATE notifications SET state = 'sent'/.test(sql)) return orig(sql);
    crashed++;
    return { bind: () => ({ run: async () => { throw new Error("injected crash before sent"); } }) };
  };
  await assert.rejects(drain(t, at + 1), /injected crash/);
  await drain(t, at + 1 + 601);
  assert.equal(crashed, 1);
  assert.equal(rows(t, "order_in_production")[0].state, "sent");
  assert.equal(sent.filter((m) => m.template === "order_in_production").length, 2, "tried twice");
  assert.equal(templates(t).filter((x) => x === "order_in_production").length, 1, "sent once");
});

test("delivery check: says the date is an estimate and links to report a problem; not sent when the order needs attention", async () => {
  for (const attention of [false, true]) {
    const { t, at, soid } = await submitted();
    await drain(t, at + 1);
    sup.advance(soid, "shipped", SHIPMENT);
    await tick(t, at + 60);
    const [check] = rows(t, "order_delivery_check");
    assert.equal(check.state, "pending");
    if (attention) {
      assert.equal(await quiet(() => W.advanceOrderStatus(t.env, t.orderId, "needs_attention", { kind: "ops" }, { code: "problem_reported" })), "moved");
      assert.equal(status(t), "needs_attention");
    }
    await drain(t, check.send_after);
    const mails = outbox(t).filter((m) => m.template === "order_delivery_check");
    if (attention) {
      assert.equal(mails.length, 0);
      assert.equal(rows(t, "order_delivery_check")[0].state, "suppressed");
      continue;
    }
    assert.equal(mails.length, 1);
    const [m] = mails;
    const url = sent.at(-1).params.status_url;
    assert.match(url, /^https:\/\/generatedart\.com\/orders\/view\/#t=[A-Za-z0-9_-]{43}$/);
    for (const part of [m.text, m.html]) {
      assert.match(part, /should have arrived/);
      assert.match(part, /This is an estimate/);
    }
    assert.ok(m.text.split("\n").some((l) => /Report a problem: /.test(l) && l.endsWith(url)), "text link");
    assert.ok(m.html.includes(`<a href="${url}">Order status and Report a problem</a>`), "HTML link");
  }
});

test("five transport failures: the row fails and alerts, the order is untouched", async () => {
  const { t, at } = await submitted();
  const order = () => t.db.q("SELECT status, version, updated_at FROM orders WHERE id = ?", t.orderId)[0];
  const events = () => t.db.q("SELECT COUNT(*) n FROM order_events WHERE order_id = ?", t.orderId)[0].n;
  const before = [order(), events()];
  let tries = 0;
  W.registerOrderMailer(async () => (tries++, { ok: false, code: "provider_5xx" }));
  let now = at + 1;
  for (let i = 1; i <= 5; i++) {
    await drain(t, now);
    assert.equal(tries, i);
    assert.deepEqual([order(), events()], before, `after failure ${i}`);
    now = rows(t, "order_in_production")[0].send_after;
  }
  assert.equal(rows(t, "order_in_production")[0].state, "failed");
  assert.equal(W.mockAlerts.filter((a) => a.key === "notification_failed:order_in_production").length, 1);
  await drain(t, now + 7200);
  assert.equal(tries, 5);
  assert.equal(status(t), "in_production");
});

test("reprint (seq 2): reprint_started once, then its own in-production notice once", async () => {
  const { t, at, soid } = await submitted();
  await drain(t, at + 1);
  sup.advance(soid, "shipped", SHIPMENT);
  sup.advance(soid, "delivered");
  await tick(t, at + 60);
  await drain(t, at + 61);
  assert.equal(status(t), "delivered");
  const job = await quiet(() => W.createReprintJob(t.env, t.orderId, "notify-reprint-1", at + 100));
  assert.equal(job.seq, 2);
  await drain(t, at + 101);
  await drain(t, at + 102);
  const keys = (template) => outbox(t).filter((m) => m.template === template).map((m) => m.idempotency_key);
  assert.deepEqual(keys("order_reprint_started"), [`${t.orderId}:order_reprint_started:2`]);
  assert.deepEqual(keys("order_in_production"), [`${t.orderId}:order_in_production:1`], "not before the reprint is in production");
  const at2 = Math.max(holdOf(t, job.id), at + 102) + 1;
  await tick(t, at2, job.id);
  await drain(t, at2 + 1);
  sup.advance(soidOf(t, job.id), "in_production");
  for (let i = 1; i <= 2; i++) {
    await tick(t, at2 + i * 60, job.id);
    await drain(t, at2 + i * 60 + 1);
  }
  assert.deepEqual(keys("order_in_production"), [`${t.orderId}:order_in_production:1`, `${t.orderId}:order_in_production:2`]);
  assert.deepEqual(keys("order_reprint_started"), [`${t.orderId}:order_reprint_started:2`]);
  const order = templates(t);
  assert.ok(order.indexOf("order_reprint_started") < order.lastIndexOf("order_in_production"));
});

test("leak: all five notices of a sentinel order, as the transport got them, carry no artwork input, title, address, image or attachment; each has text and HTML", async () => {
  const PREVIEW = "GA-SENTINEL-PREVIEW-0001";
  const TITLE = "Sentinel Piece Title 6Q";
  const ship = { ...ADDRESSES.DE, name: "Kundin Sentinel-Name-6Q", line1: RESERVED.postal_line, line2: "Hinterhaus 6Q", city: "Sentinelstadt" };
  const { t, at } = await submitted({ ship });
  await drain(t, at + 1);
  // Plant what the order was made from.
  const run = (sql, ...a) => assert.equal(Number(t.db.raw.prepare(sql).run(...a).changes), 1, sql);
  const inputs = JSON.stringify({ series: sentinelSeries(), recipe: sentinelRecipe(), preview_number: PREVIEW });
  run("UPDATE piece_inputs SET kept_number = ? WHERE piece_id = ?", RESERVED.kept_number, t.proof.pieceId);
  run("INSERT INTO drafts (account_id, draft_id, entry_path, style_id, step, created_at, updated_at, expires_at) VALUES (?, ?, 'import', ?, 3, ?, ?, ?)", t.account, PREVIEW, inputs, WINDOW_START, WINDOW_START, 9_999_999_999);
  run("INSERT INTO certificates (id, order_id, product_name, size_label, paper, order_month, public_title, status, issued_at) VALUES (?, ?, 'x', 'x', 'x', '2026-01', ?, 'valid', 1)", `GA-C-${"A".repeat(17)}`, t.orderId, TITLE);
  t.db.raw.exec("DROP TRIGGER order_snapshots_immutable; DROP TRIGGER order_snapshots_sealed;");
  run("UPDATE order_snapshots SET crop_json = ? WHERE order_id = ?", inputs, t.orderId);
  run("INSERT INTO order_attention (id, order_id, job_id, reason, opened_at, deadline_at) VALUES ('att_leak', ?, ?, 'address', ?, ?)", t.orderId, t.jobId, at, at + 86400);
  const plain = { kept_number: RESERVED.kept_number, preview_number: PREVIEW, piece_title: TITLE, piece_id: t.proof.pieceId, name: ship.name, line1: ship.line1, line2: ship.line2, city: ship.city, postal_code: ship.postal_code, email: t.email };
  const hits = (text) => [...new Set([...scan([{ name: "mail", kind: "mail", content: text }]).map((f) => f.sentinel), ...Object.keys(plain).filter((k) => text.includes(plain[k]))])].sort();
  const stored = JSON.stringify(["piece_inputs", "drafts", "certificates", "order_snapshots"].map((n) => t.db.q(`SELECT * FROM ${n}`)));
  assert.deepEqual(hits(stored), [...Object.keys(plain), "device_label", "provider_label", "recipe_fragment", "sample_value", "window_start"].sort(), "planted, and the search finds each");

  await t.db.batch(KINDS.map((kind) => W.notificationStatement(t.db, { orderId: t.orderId, kind, dedupeKey: `leak:${kind}`, now: at + 10 })));
  const n = sent.length;
  await drain(t, at + 10);
  const mails = outbox(t).filter((m) => m.idempotency_key.startsWith("leak:"));
  assert.deepEqual(mails.map((m) => m.template).sort(), [...KINDS].sort());
  const number = t.db.q("SELECT public_number p FROM orders WHERE id = ?", t.orderId)[0].p;
  for (const m of mails) {
    assert.ok(m.text.includes(number) && m.html.includes(number), `${m.template}: both parts are about this order`);
    assert.match(m.html, /<p>/);
    assert.doesNotMatch(m.text, /<[a-z]/i);
    // The status token is random; blank it so chance cannot match a needle.
    const all = [m.subject, m.text, m.html].join("\n").replace(/#t=[A-Za-z0-9_-]{43}/g, "#t=");
    assert.deepEqual(hits(all), [], m.template);
    assert.doesNotMatch(all, /<img|<svg|<picture|background|data:|cid:|\.(png|jpe?g|webp|gif)\b|attach|track\.example/i, m.template);
  }
  for (const m of sent.slice(n)) {
    assert.deepEqual(Object.keys(m).sort(), ["idempotencyKey", "params", "template", "to"], "no attachment field");
    assert.deepEqual(Object.keys(m.params).sort(), ["item_name", "order_number", "size_label", "status_url", "support_url"]);
  }
});

test("a supplier issue on a shipped order keeps needs_attention over repeated polls: no status flapping, no delivery check; the order goes on once the supplier clears it", async () => {
  const { t, at, soid } = await submitted();
  sup.advance(soid, "shipped", SHIPMENT);
  await tick(t, at + 60);
  sup.flag(soid, { has_issue: true });
  for (let i = 0; i < 3; i++) await tick(t, at + 120 + i * 60);
  assert.equal(status(t), "needs_attention");
  const moves = () => t.db.q("SELECT to_status s FROM order_events WHERE order_id = ? AND kind = 'status_changed' ORDER BY seq", t.orderId).map((x) => x.s);
  assert.equal(moves().filter((x) => x === "needs_attention").length, 1);
  assert.equal(moves().filter((x) => x === "shipped").length, 1);
  await drain(t, rows(t, "order_delivery_check")[0].send_after);
  assert.equal(outbox(t).filter((m) => m.template === "order_delivery_check").length, 0);
  sup.flag(soid, { has_issue: false });
  await tick(t, at + 600);
  assert.equal(status(t), "shipped");
});
