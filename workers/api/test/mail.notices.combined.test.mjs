// REL-407b (#79) × REL-505 (#84) × REL-110 (#33, S06 #226/#227): one paid
// order end to end through the REAL order mail adapter (src/mail/orderMail.ts)
// and the mock mail transport, the notices outbox and the daily ledger match.
// Checks dedupe across both mail paths, retry under the same key, redaction
// (no address or email in logs, the mail ledger, notices or mismatches) and
// that ledger runs send nothing. Mock supplier, fake payments; synthetic data.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { installAccessFetch } from "./helpers/access.mjs";
import { loadModule } from "./helpers/app.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const A = await loadModule("src/mail/orderMail.ts", "order-mail");
after(installAccessFetch());
const ENV = { MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", ALERT_MOCK: "1", ANALYTICS_MOCK: "1", LEDGER_MATCH_ENABLED: "1" };
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(A.orderMailAdapter);
  W.mockAlerts.length = 0;
});
after(() => W.registerOrderMailer(null));

test("receipt, shipped and the delivered notice each sent once through the adapter; a refused first try is retried under the same key; ledger runs send nothing; nothing private in logs or ledgers", async () => {
  const lines = [];
  const q = async (fn) => {
    const r = await captureLogs(fn);
    lines.push(...r.lines);
    return r.result;
  };
  const t = await paidOrder({ env: ENV });
  const P = { order_id: t.orderId, job_id: t.jobId };
  const hu = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
  await q(() => W.tick(t.env, P, hu + 1));
  const soid = t.db.q("SELECT supplier_order_id FROM production_jobs WHERE id = ?", t.jobId)[0].supplier_order_id;
  sup.advance(soid, "in_production");
  await q(() => W.tick(t.env, P, hu + 30));
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await q(() => W.tick(t.env, P, hu + 60));
  sup.advance(soid, "delivered");
  await q(() => W.tick(t.env, P, hu + 120));

  // First drain refused by the non-production recipient guard: retried, not failed.
  t.env.MAIL_ALLOWED_RECIPIENT_DOMAINS = "example.com";
  const first = await q(() => W.drainOutbox(t.env, hu + 121));
  assert.equal(first.sent, 0);
  assert.equal(first.retried, 1);
  t.env.MAIL_ALLOWED_RECIPIENT_DOMAINS = "example.test";
  let sent = 0;
  for (let i = 1; i <= 6; i++) sent += (await q(() => W.drainOutbox(t.env, hu + 121 + i * 3600))).sent;
  assert.equal(sent, 1);

  const outbox = Object.fromEntries(t.db.q("SELECT template, COUNT(*) n FROM mail_mock_outbox GROUP BY template").map((r) => [r.template, r.n]));
  assert.deepEqual(outbox, { order_delivered: 1, order_receipt: 1, order_shipped: 1 }, "in_production superseded by delivered; nothing twice");
  const notice = t.db.q("SELECT state, attempts FROM notifications WHERE kind = 'order_delivered'")[0];
  assert.deepEqual({ ...notice }, { state: "sent", attempts: 2 });
  assert.equal(t.db.q("SELECT state FROM notifications WHERE kind = 'order_in_production'")[0].state, "suppressed");
  assert.deepEqual(t.db.q("SELECT status FROM mail_messages WHERE template = 'order_delivered'").map((r) => r.status), ["sent"], "one mail ledger row");

  // Ledger: three daily runs agree, open nothing and send no mail.
  for (let i = 0; i < 3; i++) {
    const r = await q(() => W.runLedgerMatch(t.env, { start: true, now: hu + 3 * 86400 + i * 86400 }));
    assert.equal(r.state, "ok");
    assert.equal(r.opened, 0);
  }
  assert.equal(t.db.q("SELECT COUNT(*) n FROM mail_mock_outbox")[0].n, 3);
  assert.deepEqual(W.mockAlerts, []);

  // Redaction: the email and the street appear in no log line and no ledger row.
  const s = t.db.q("SELECT contact_email, ship_to_json FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
  const needles = [s.contact_email, JSON.parse(s.ship_to_json).line1, JSON.parse(s.ship_to_json).name];
  const blob = JSON.stringify(lines) + JSON.stringify(t.db.q("SELECT * FROM mail_messages")) + JSON.stringify(t.db.q("SELECT * FROM notifications")) + JSON.stringify(t.db.q("SELECT * FROM ledger_mismatches")) + JSON.stringify(t.db.q("SELECT * FROM ledger_runs"));
  assert.ok(lines.length > 0);
  for (const n of needles) assert.ok(!blob.includes(n), "no contact value outside the snapshot and the mock outbox");
  assert.ok(t.db.q("SELECT to_hmac FROM mail_messages").every((r) => /^[0-9a-f]{64}$/.test(r.to_hmac)), "recipient stored as HMAC only");
});
