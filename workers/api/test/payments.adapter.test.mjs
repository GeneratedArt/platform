// REL-403 (#59): hosted-checkout adapter request shape, error mapping,
// retries and the fail-closed selector. No network: fetch is injected.

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const S = await loadModule("src/payments/stripe.ts", "stripe");
const P = await loadModule("src/payments/index.ts", "payments");

const REQ = {
  idempotencyKey: "checkout:ord_1:1", orderId: "ord_1", attemptNo: 1, currency: "EUR", unitAmountMinor: 1234,
  productName: "Giclée print, 30 × 40 cm", taxCode: "txcd_99999999", shippingAmountMinor: 111, shippingLabel: "Tracked delivery",
  deliveryDays: { min: 3, max: 6 }, country: "DE", customerEmail: "buyer@example.test", expiresAt: 2_000_000_000,
  successUrl: "https://generatedart.com/checkout/return/?o=ord_1", cancelUrl: "https://generatedart.com/checkout/return/?o=ord_1",
};

function fakeFetch(responses) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  };
  f.calls = calls;
  return f;
}
const SESSION = { id: "cs_1", status: "open", payment_status: "unpaid", url: "https://checkout.example/x", expires_at: 2_000_000_000, amount_total: 1345, currency: "eur", metadata: { order_id: "ord_1" }, client_reference_id: "ord_1" };

test("create: one line item, one shipping option, one country, adaptive pricing off, explicit version and idempotency key", async () => {
  const f = fakeFetch([{ body: SESSION }]);
  const c = S.createStripeClient({ key: "sk_test_x", apiVersion: "2099-01-01", paymentMethodConfigId: "pmc_1" }, { fetch: f, sleep: async () => {} });
  const s = await c.createCheckoutSession(REQ);
  assert.equal(s.id, "cs_1");
  assert.equal(s.currency, "EUR");
  const { init, url } = f.calls[0];
  assert.equal(url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(init.headers["Stripe-Version"], "2099-01-01");
  assert.equal(init.headers["Idempotency-Key"], "checkout:ord_1:1");
  const form = new URLSearchParams(init.body);
  assert.equal(form.get("mode"), "payment");
  assert.equal(form.get("client_reference_id"), "ord_1");
  assert.equal(form.get("adaptive_pricing[enabled]"), "false");
  assert.equal(form.get("automatic_tax[enabled]"), "true");
  assert.equal(form.get("payment_method_configuration"), "pmc_1");
  assert.deepEqual(form.getAll("shipping_address_collection[allowed_countries][0]"), ["DE"]);
  assert.equal(form.get("line_items[0][price_data][unit_amount]"), "1234");
  assert.equal(form.get("line_items[0][price_data][tax_behavior]"), "inclusive");
  assert.equal(form.get("line_items[0][price_data][product_data][tax_code]"), "txcd_99999999");
  assert.equal(form.get("shipping_options[0][shipping_rate_data][fixed_amount][amount]"), "111");
  assert.equal(form.get("shipping_options[1][shipping_rate_data][fixed_amount][amount]"), null);
  assert.equal(form.get("customer_email"), "buyer@example.test");
  assert.equal(form.get("payment_method_types[0]"), null);
});

test("errors: 4xx no retry and no provider body; 5xx and network retried once with the same key", async () => {
  let f = fakeFetch([{ status: 400, body: { error: { message: "buyer@example.test invalid" } } }]);
  let c = S.createStripeClient({ key: "k", apiVersion: "v", paymentMethodConfigId: "p" }, { fetch: f, sleep: async () => {} });
  await assert.rejects(c.createCheckoutSession(REQ), (e) => e.code === "invalid_request" && !e.message.includes("@"));
  assert.equal(f.calls.length, 1);
  f = fakeFetch([{ status: 503 }, { body: SESSION }]);
  c = S.createStripeClient({ key: "k", apiVersion: "v", paymentMethodConfigId: "p" }, { fetch: f, sleep: async () => {} });
  await c.createCheckoutSession(REQ);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].init.headers["Idempotency-Key"], "checkout:ord_1:1");
  f = fakeFetch([new TypeError("net"), new TypeError("net")]);
  c = S.createStripeClient({ key: "k", apiVersion: "v", paymentMethodConfigId: "p" }, { fetch: f, sleep: async () => {} });
  await assert.rejects(c.retrieveSession("cs_1"), (e) => e.code === "unavailable");
  for (const [status, code] of [[401, "auth"], [404, "not_found"], [429, "rate_limited"]]) {
    f = fakeFetch([{ status }]);
    c = S.createStripeClient({ key: "k", apiVersion: "v", paymentMethodConfigId: "p" }, { fetch: f, sleep: async () => {} });
    await assert.rejects(c.expireSession("cs_1"), (e) => e.code === code);
  }
});

test("mapSession: payment intent, decline code, shipping country; malformed body refused", () => {
  const s = S.mapSession({ ...SESSION, status: "complete", payment_status: "paid", payment_intent: { id: "pi_1", last_payment_error: { code: "card_declined" } }, collected_information: { shipping_details: { address: { country: "DE" } } }, total_details: { amount_tax: 215 } });
  assert.deepEqual([s.paymentIntentId, s.lastPaymentError, s.shippingCountry, s.amountTaxMinor], ["pi_1", "card_declined", "DE", 215]);
  assert.throws(() => S.mapSession({ id: 1 }), (e) => e.code === "bad_response");
});

test("getPaymentClient fails closed: unset, unknown, fake in production, unverified adapter in production, missing config", () => {
  const code = (env) => { try { P.getPaymentClient(env); return "ok"; } catch (e) { return e.code; } };
  assert.equal(code({}), "unconfigured");
  assert.equal(code({ PAYMENT_PROVIDER: "other" }), "unconfigured");
  assert.equal(code({ PAYMENT_PROVIDER: "fake" }), "ok");
  assert.equal(code({ PAYMENT_PROVIDER: "fake", ENVIRONMENT: "production" }), "unconfigured");
  assert.equal(code({ PAYMENT_PROVIDER: "fake", SENTRY_ENVIRONMENT: "production" }), "unconfigured");
  assert.equal(code({ PAYMENT_PROVIDER: "stripe", STRIPE_API_VERSION: "v", PAYMENT_METHOD_CONFIG_ID: "p" }), "unconfigured");
  assert.equal(code({ PAYMENT_PROVIDER: "stripe", STRIPE_SECRET_KEY: "sk_test_x", STRIPE_API_VERSION: "v", PAYMENT_METHOD_CONFIG_ID: "p" }), "ok");
  assert.equal(code({ PAYMENT_PROVIDER: "stripe", STRIPE_SECRET_KEY: "sk_live_x", STRIPE_API_VERSION: "v", PAYMENT_METHOD_CONFIG_ID: "p", ENVIRONMENT: "production" }), "unconfigured");
  assert.equal(S.MAPPING_VERIFIED, false);
});

test("CI guard: fake/mock or a key under env.production fails; other envs pass", async () => {
  const { violations } = await import("../scripts/check_payment_config.mjs");
  assert.deepEqual(violations(`[vars]\nPAYMENT_PROVIDER = "fake"\n[env.staging.vars]\nPAYMENT_PROVIDER = "fake"\n`), []);
  assert.equal(violations(`[env.production.vars]\nPAYMENT_PROVIDER = "fake"\n`).length, 1);
  assert.equal(violations(`[env.production.vars]\nSUPPLIER = "mock"\n`).length, 1);
  assert.equal(violations(`[env.production.vars]\nSTRIPE_SECRET_KEY = "sk_live_1"\n`).length, 1);
  assert.equal(violations(`[env.production.vars]\nFAULT_INJECT = "x"\n`).length, 1);
  assert.deepEqual(violations(`[env.staging.vars]\nFAULT_INJECT = "x"\n`), []);
  const { readFileSync } = await import("node:fs");
  assert.deepEqual(violations(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8")), []);
});

// REL-410 (#61): refund and dispute re-fetch.
test("retrieveRefund, listRefunds, retrieveDispute: GET paths, metadata kept to ids, no evidence or cardholder fields", async () => {
  const refund = { id: "re_1", status: "failed", amount: 500, currency: "eur", payment_intent: "pi_1", failure_reason: "lost_or_stolen_card", metadata: { order_id: "ord_1", refund_id: "rf_1", note: "free text" } };
  const dispute = {
    id: "dp_1", status: "needs_response", amount: 1345, currency: "eur", payment_intent: { id: "pi_1" }, reason: "fraudulent",
    evidence_details: { due_by: 2_000_000_000 }, evidence: { customer_email_address: "buyer@example.test", shipping_address: "1 Street" },
    payment_method_details: { card: { last4: "4242" } },
  };
  const f = fakeFetch([{ body: refund }, { body: { data: [refund] } }, { body: dispute }]);
  const c = S.createStripeClient({ key: "sk_test_x", apiVersion: "2099-01-01", paymentMethodConfigId: "pmc_1" }, { fetch: f, sleep: async () => {} });
  const r = await c.retrieveRefund("re_1");
  assert.deepEqual(r, { id: "re_1", status: "failed", amountMinor: 500, paymentIntentId: "pi_1", currency: "EUR", metadata: { order_id: "ord_1", refund_id: "rf_1" }, failureReason: "lost_or_stolen_card" });
  const list = await c.listRefunds("pi_1");
  assert.equal(list.length, 1);
  const d = await c.retrieveDispute("dp_1");
  assert.deepEqual(d, { id: "dp_1", paymentIntentId: "pi_1", amountMinor: 1345, currency: "EUR", reason: "fraudulent", status: "needs_response", dueBy: 2_000_000_000 });
  assert.deepEqual(f.calls.map((x) => [x.init.method, x.url]), [
    ["GET", "https://api.stripe.com/v1/refunds/re_1"],
    ["GET", "https://api.stripe.com/v1/refunds?payment_intent=pi_1&limit=100"],
    ["GET", "https://api.stripe.com/v1/disputes/dp_1"],
  ]);
  assert.equal(S.mapDispute({ ...dispute, evidence_details: { due_by: 0 } }).dueBy, null, "0 means no response allowed");
  assert.throws(() => S.mapDispute({ ...dispute, status: "mystery" }), /bad_response/);
});
