// S07 mail through S06's real adapter (src/mail/orderMail.ts, #189) and the
// REL-110 (#33) registry with the mock transport. Covers every S07 template
// beyond receipt and shipped: order_cancelled (#66), the five notices (#84)
// and support_received (#85). Synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { loadModule } from "./helpers/app.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const A = await loadModule("src/mail/orderMail.ts", "order-mail-s07");
const R = await loadModule("src/mail/templates/registry.ts", "mail-registry-s07");
const MAIL_ENV = { MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", ALERT_MOCK: "1", ANALYTICS_MOCK: "1", SUPPORT_INTAKE_ENABLED: "1" };
let sent, results;
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  sent = []; results = [];
  W.registerOrderMailer(async (m, env) => { sent.push(m); const r = await A.orderMailAdapter(m, env); results.push([m.template, r]); return r; });
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const outbox = (t, tpl) => t.db.raw.prepare("SELECT * FROM mail_mock_outbox WHERE template = ?").all(tpl);

test("registry: every S07 template is registered and none declares a forbidden param", () => {
  for (const name of ["order_receipt", "order_shipped", "order_cancelled", "order_in_production", "order_delivered", "order_delivery_check", "order_issue_action_needed", "order_reprint_started", "support_received"]) {
    assert.ok(R.TEMPLATES[name], `${name} is not registered`);
    for (const k of R.TEMPLATES[name].paramKeys) for (const re of R.FORBIDDEN_PARAM_PATTERNS) assert.ok(!re.test(k), `${name}.${k} matches ${re}`);
  }
});

test("order_cancelled: the cancel sends one mail through the adapter", async () => {
  const t = await paidOrder({ env: MAIL_ENV });
  const r = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/cancel`, { cookie: t.cookie, headers: { "Idempotency-Key": "k-cancel-0123456789abcdef" }, body: { reason_code: "changed_mind" } }));
  assert.equal(r.status, 200);
  assert.deepEqual(results.filter(([n]) => n === "order_cancelled").map(([, x]) => x), [{ ok: true }]);
  assert.equal(outbox(t, "order_cancelled").length, 1);
});

test("notices: every kind renders and sends through the adapter", async () => {
  const t = await paidOrder({ env: MAIL_ENV });
  const params = { order_number: "GA-0000000001", item_name: "Giclée print", size_label: "30 × 40 cm", status_url: "https://generatedart.com/orders/view/", support_url: "https://generatedart.com/support/" };
  for (const kind of W.NOTICE_KINDS ?? ["order_in_production", "order_delivered", "order_delivery_check", "order_issue_action_needed", "order_reprint_started"]) {
    const r = await A.orderMailAdapter({ template: kind, idempotencyKey: `${t.orderId}:${kind}:1`, to: t.email, params }, t.env);
    assert.deepEqual(r, { ok: true }, kind);
    assert.equal(outbox(t, kind).length, 1, kind);
  }
});

test("support_received: a general question sends one mail through the adapter", async () => {
  const t = await paidOrder({ env: { ...MAIL_ENV, TURNSTILE_MOCK: "1" } });
  const r = await quiet(() => t.call("POST", "/v1/support/requests", { body: { category: "order_question", description: "Synthetic question", contact_email: "someone@example.test", idempotency_key: "sup-e2e-0123456789abcdef", turnstile_token: "mock-pass:support_request" } }));
  assert.equal(r.status, 201, r.text);
  await quiet(() => W.drainSupportMail?.(t.env));
  assert.equal(outbox(t, "support_received").length, 1);
  assert.ok(!outbox(t, "support_received")[0].text.includes("Synthetic question"));
});
