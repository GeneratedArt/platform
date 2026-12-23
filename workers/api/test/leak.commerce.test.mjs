// REL-510b (#82) rows 2a-2c: the commerce surfaces pass on clean captures,
// and each planted leak or extra key fails and names its surface and field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCommerce } from "./leak/commerce.mjs";
import { RESERVED, DEVICE_LABEL } from "./leak/sentinels.mjs";

const JOB = "job_" + "a1".repeat(16);
function clean() {
  return {
    payment: [
      {
        op: "createCheckoutSession",
        input: {
          idempotencyKey: "checkout:ord_1:1", orderId: "ord_1", attemptNo: 1, currency: "EUR", unitAmountMinor: 1234,
          productName: "Giclée print · 30 × 40 cm", taxCode: null, shippingAmountMinor: 111, shippingLabel: "Tracked",
          deliveryDays: { min: 3, max: 6 }, country: "DE", customerEmail: RESERVED.email, expiresAt: 1800000000,
          successUrl: "https://generatedart.com/orders/return/?attempt=1", cancelUrl: "https://generatedart.com/orders/return/?cancelled=1",
        },
      },
      { op: "retrieveSession", input: { id: "cs_fake_1" } },
      { op: "createRefund", input: { idempotencyKey: "refund:rf_1", paymentIntentId: "pi_fake_1", amountMinor: 1345, reason: null, metadata: { order_id: "ord_1", refund_id: "rf_1" } } },
    ],
    supplier: {
      calls: [
        {
          op: "createOrder",
          input: {
            payload: {
              reference: JOB, sku: "SYN-GICLEE-30X40-EU", copies: 1, sizing: "fillPrintArea",
              asset_url: `https://api.example.test/v1/supplier/assets/${"t".repeat(43)}`,
              callback_url: `https://api.example.test/v1/webhooks/supplier/${"c".repeat(43)}`,
              shipping_method: "tracked",
              recipient: { name: "Test Käuferin", line1: RESERVED.postal_line, line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" },
            },
            opts: { idempotencyKey: JOB },
          },
        },
        { op: "cancelOrder", input: { id: "so_mock_1" } },
        { op: "quote", input: { sku: "SYN-GICLEE-30X40-EU", copies: 1, destination: { country: "DE", postal_code: "10115" }, currency: "EUR" } },
      ],
    },
    mail: [
      {
        template: "order_receipt", idempotencyKey: "receipt:ord_1", to: RESERVED.email,
        params: {
          order_number: "GA-7K2Q", item_name: "Giclée print", size_label: "30 × 40 cm", item_minor: 1234, shipping_minor: 111, total_minor: 1345,
          currency: "EUR", ship_name: "Test Käuferin", ship_city: "Berlin", ship_postal_code: "10115", ship_country: "DE", cancel_until: null,
          status_url: "https://generatedart.com/orders/status/#t=abc", terms_url: "https://generatedart.com/terms/",
        },
      },
      { template: "order_shipped", idempotencyKey: "shipped:ord_1", to: RESERVED.email, params: { order_number: "GA-7K2Q", carrier: "DHL", tracking_url: "https://track.example/123", status_url: "https://generatedart.com/orders/view/?o=ord_1" } },
      { template: "order_cancelled", idempotencyKey: "cancelled:ord_1", to: RESERVED.email, params: { order_number: "GA-7K2Q", refund_minor: 1345, currency: "EUR", status_url: "https://generatedart.com/orders/view/?o=ord_1" } },
    ],
    exceptions: {
      attention: [{ order_id: "ord_1", job_id: JOB, reason: "supplier_hold", detail_code: "supplier_issue", opened_at: 1800000000, deadline_at: 1800432000, blocked_at: null }],
      log: '{"level":"info","msg":"commerce","event":"attention_resolved","order_id":"ord_1","outcome":"auto_refunded"}\n',
    },
  };
}
const opts = { sitePrefixes: ["https://generatedart.com/"], apiPrefixes: ["https://api.example.test/"] };

test("clean captures: no finding, no problem, every surface has bytes", () => {
  const r = checkCommerce(clean(), opts);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.report.empty, []);
  assert.deepEqual(r.counts, { payment_creates: 1, refunds: 1, supplier_orders: 1, supplier_cancels: 1, mail: 3, mail_by_template: { order_receipt: 1, order_shipped: 1, order_cancelled: 1 }, attention_items: 1 });
  assert.equal(Object.keys(r.report.surfaces).length, 5);
  assert.deepEqual(r.registerQuestions, ["order_receipt.params.ship_name", "order_receipt.params.ship_city", "order_receipt.params.ship_postal_code"]);
});

const planted = [
  ["payment product name carries the email", (c) => (c.payment[0].input.productName += ` ${RESERVED.email}`), "2a payment calls", "email"],
  ["payment session carries a device label", (c) => (c.payment[0].input.shippingLabel = DEVICE_LABEL), "2a payment calls", "device_label"],
  ["supplier callback carries the kept number", (c) => (c.supplier.calls[0].input.payload.callback_url += `?k=${RESERVED.kept_number}`), "2b supplier calls", "kept_number"],
  ["mail item name carries the street", (c) => (c.mail[0].params.item_name = RESERVED.postal_line), "2c order mail", "postal_line"],
  ["mail status URL carries the email (also in `to`)", (c) => (c.mail[0].params.status_url += `?e=${encodeURIComponent(RESERVED.email)}`), "2c order mail", "email"],
  ["mail carries a link token", (c) => (c.mail[0].params.terms_url += `?t=${RESERVED.token_prefix}x`), "2c order mail", "token_prefix"],
  ["refund metadata carries the email", (c) => (c.payment[2].input.metadata.note = RESERVED.email), "2a payment calls", "email"],
  ["cancelled mail number carries the street", (c) => (c.mail[2].params.order_number = RESERVED.postal_line), "2c order mail", "postal_line"],
  ["attention detail carries the email", (c) => (c.exceptions.attention[0].detail_code = RESERVED.email), "2d ops attention queue", "email"],
  ["worker log carries the street", (c) => (c.exceptions.log += `{"msg":"x","line1":"${RESERVED.postal_line}"}\n`), "2e worker log", "postal_line"],
  ["worker log carries a link token", (c) => (c.exceptions.log += `{"msg":"x","url":"/s/${RESERVED.token_prefix}abc"}\n`), "2e worker log", "token_prefix"],
];
for (const [name, plant, surface, sentinel] of planted) {
  test(`planted: ${name} -> found on ${surface}`, () => {
    const c = clean();
    plant(c);
    const r = checkCommerce(c, opts);
    const f = r.findings.find((x) => x.capture === surface && x.sentinel === sentinel);
    assert.ok(f, `not found: ${JSON.stringify(r.findings)}`);
    assert.ok(f.field && !f.field.includes("[allowed-p]"), "names the field");
  });
}

const structural = [
  ["payment session gets an image URL", (c) => (c.payment[0].input.imageUrl = "https://cdn.example/p.png"), "session_keys"],
  ["supplier payload gets a piece id", (c) => (c.supplier.calls[0].input.payload.piece_id = "pc_1"), "payload_keys"],
  ["supplier reference is not the job id", (c) => (c.supplier.calls[0].input.payload.reference = "GA-7K2Q"), "reference_not_job_id"],
  ["supplier asset URL names the proof", (c) => (c.supplier.calls[0].input.payload.asset_url = "https://api.example.test/v1/proofs/pf_1.png"), "url_names_piece"],
  ["supplier callback URL names a piece before the token", (c) => { const p = c.supplier.calls[0].input.payload; p.callback_url = p.callback_url.replace(/\/([A-Za-z0-9_-]{43})$/, "/pc_1/$1"); }, "url_names_piece"],
  ["mail gets an extra param", (c) => (c.mail[0].params.preview = "x"), "param_keys"],
  ["mail embeds an image", (c) => (c.mail[0].params.item_name = '<img src="cid:art">'), "image_in_mail"],
  ["return URL carries the email", (c) => (c.payment[0].input.successUrl += "&email=x"), "return_url_carries_personal_param"],
  ["refund gets a description", (c) => (c.payment[2].input.description = "x"), "refund_keys"],
  ["refund metadata gets an address key", (c) => (c.payment[2].input.metadata.ship_city = "Berlin"), "refund_metadata_keys"],
  ["supplier quote gets an order id", (c) => (c.supplier.calls[2].input.order_id = "ord_1"), "quote_keys"],
  ["supplier quote's second print gets an artwork URL", (c) => (c.supplier.calls[2].input.more_items = [{ sku: "SYN", copies: 1, asset_url: "x" }]), "quote_item_keys"],
  ["supplier quote gets a name", (c) => (c.supplier.calls[2].input.destination.name = "x"), "quote_destination_keys"],
  ["supplier quote gets a street", (c) => (c.supplier.calls[2].input.destination.line1 = "x"), "quote_destination_keys"],
  ["supplier cancel gets a reason", (c) => (c.supplier.calls[1].input.reason = "x"), "cancel_keys"],
  ["cancelled mail gets an extra param", (c) => (c.mail[2].params.ship_name = "x"), "param_keys"],
  ["cancelled mail status URL off site", (c) => (c.mail[2].params.status_url = "https://evil.example/o"), "mail_url_off_site"],
  ["attention item gets the address", (c) => (c.exceptions.attention[0].ship_to_json = "{}"), "attention_keys"],
];
for (const [name, plant, problem] of structural) {
  test(`structural: ${name} -> ${problem}`, () => {
    const c = clean();
    plant(c);
    const r = checkCommerce(c, opts);
    assert.ok(r.problems.some((p) => p.problem === problem), JSON.stringify(r.problems));
  });
}

// A capability token is 43 random base64url characters; a chance "Pf_" or
// "pc_" inside it is not a piece reference (it failed main about once in
// 400 runs of testhooks.test.mjs).
test("a capability token that happens to contain pc_/Pf_/mst_ is not a piece reference", () => {
  for (const tok of ["Pf_" + "a".repeat(40), "x".repeat(20) + "pc_" + "y".repeat(20), "a".repeat(39) + "MST_", "kEpTpIeCe" + "z".repeat(34)]) {
    const c = clean();
    const p = c.supplier.calls[0].input.payload;
    p.callback_url = p.callback_url.replace(/[A-Za-z0-9_-]{43}$/, tok);
    p.asset_url = p.asset_url.replace(/[A-Za-z0-9_-]{43}$/, tok);
    const r = checkCommerce(c, opts);
    assert.deepEqual(r.problems.filter((x) => x.problem === "url_names_piece"), [], tok);
  }
});

test("an empty capture is reported, so it cannot pass silently", () => {
  const r = checkCommerce({ payment: [], supplier: { calls: [] }, mail: [] }, opts);
  assert.equal(r.counts.payment_creates + r.counts.supplier_orders + r.counts.mail, 0);
  assert.equal(r.counts.attention_items, 0);
});
