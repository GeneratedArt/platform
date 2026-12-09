// S07's order mail (receipt, shipped) through the REL-110 (#33) adapter:
// src/mail/orderMail.ts registered from src/index.ts. Real paid orders,
// fake payments, the mock mail transport; synthetic addresses only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { loadModule } from "./helpers/app.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const T = await loadModule("src/mail/templates/registry.ts", "mail-registry");
const A = await loadModule("src/mail/orderMail.ts", "order-mail");
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
});

const MAIL_ENV = { MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test" };
const outbox = (db, template) => db.raw.prepare("SELECT * FROM mail_mock_outbox WHERE template = ?").all(template);
const receiptRow = (db, id) => db.raw.prepare("SELECT state, attempts, last_error_code FROM order_mail WHERE order_id = ? AND kind = 'receipt'").get(id);

test("the paid claim sends exactly one receipt through the adapter; drains and replays add nothing", async () => {
  const t = await paidOrder({ env: MAIL_ENV });
  const sent = outbox(t.db, "order_receipt");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to_address, t.email);
  assert.match(sent[0].text, /Order GA-[0-9A-Z]{10} is paid/);
  assert.match(sent[0].text, /orders\/view\/#t=/, "status link token in the fragment");
  assert.equal(receiptRow(t.db, t.orderId).state, "sent");
  const msg = t.db.raw.prepare("SELECT status, template FROM mail_messages WHERE idempotency_key = ?").get(`receipt:${t.orderId}`);
  assert.deepEqual({ ...msg }, { status: "sent", template: "order_receipt" });
  for (let i = 0; i < 3; i++) await W.drainReceiptMail(t.env, Math.floor(Date.now() / 1000) + 120 * (i + 1));
  assert.equal(outbox(t.db, "order_receipt").length, 1);
});

test("a failed send is retried by the drain under the same key and delivered once", async () => {
  // First attempt refused by the non-production recipient guard.
  const t = await paidOrder({ env: { ...MAIL_ENV, MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.com" } });
  assert.equal(outbox(t.db, "order_receipt").length, 0);
  const first = receiptRow(t.db, t.orderId);
  assert.equal(first.state, "failed");
  assert.equal(first.last_error_code, "failed");
  // Configuration fixed; the next minute tick after the lease sends it.
  t.env.MAIL_ALLOWED_RECIPIENT_DOMAINS = "example.test";
  await W.drainReceiptMail(t.env, Math.floor(Date.now() / 1000) + 61);
  assert.equal(outbox(t.db, "order_receipt").length, 1);
  assert.equal(receiptRow(t.db, t.orderId).state, "sent");
  assert.equal(t.db.raw.prepare("SELECT COUNT(*) n FROM mail_messages WHERE idempotency_key = ?").get(`receipt:${t.orderId}`).n, 1, "one ledger row");
  await W.drainReceiptMail(t.env, Math.floor(Date.now() / 1000) + 200);
  assert.equal(outbox(t.db, "order_receipt").length, 1);
});

test("mail not configured: the receipt stays pending with a code, and nothing throws", async () => {
  const t = await paidOrder({ env: { MAIL_TRANSPORT: undefined } });
  const row = receiptRow(t.db, t.orderId);
  assert.notEqual(row.state, "sent");
  assert.equal(row.last_error_code, "mail_unconfigured");
});

test("order_shipped: registered, closed params, fragment-only status link, HTML escapes", () => {
  const p = { order_number: "GA-7K2QX9AB01", carrier: "Synthetic Post <b>", tracking_url: "https://track.example.test/x", status_url: "https://generatedart.com/orders/view/#t=abc" };
  const { rendered } = T.renderTemplate("order_shipped", p);
  assert.equal(rendered.subject, "Order GA-7K2QX9AB01 has shipped");
  assert.ok(rendered.html.includes("Synthetic Post &lt;b&gt;"));
  assert.ok(rendered.html.includes('href="https://track.example.test/x"'));
  assert.throws(() => T.renderTemplate("order_shipped", { ...p, status_url: "https://generatedart.com/orders/view/?t=abc" }), /status_url/);
  assert.throws(() => T.renderTemplate("order_shipped", { ...p, address: "x" }), /unknown_param/);
  assert.ok(T.TEMPLATES.order_receipt, "receipt registered too");
});

test("adapter: no env is a code, not a throw (a one-argument caller)", async () => {
  assert.deepEqual(await A.orderMailAdapter({ template: "order_shipped", idempotencyKey: "k", to: "a@example.test", params: {} }), { ok: false, code: "no_env" });
});
