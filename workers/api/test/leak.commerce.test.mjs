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
    ],
    supplier: {
      calls: [
        {
          op: "createOrder",
          input: {
            payload: {
              reference: JOB, sku: "SYN-GICLEE-30X40-EU", copies: 1, sizing: "fillPrintArea",
              asset_url: `https://api.example.test/v1/supplier/assets/${"t".repeat(40)}`,
              callback_url: `https://api.example.test/v1/webhooks/supplier/${"c".repeat(40)}`,
              shipping_method: "tracked",
              recipient: { name: "Test Käuferin", line1: RESERVED.postal_line, line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" },
            },
            opts: { idempotencyKey: JOB },
          },
        },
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
    ],
  };
}
const opts = { sitePrefixes: ["https://generatedart.com/"], apiPrefixes: ["https://api.example.test/"] };

test("clean captures: no finding, no problem, every surface has bytes", () => {
  const r = checkCommerce(clean(), opts);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.report.empty, []);
  assert.deepEqual(r.counts, { payment_creates: 1, supplier_orders: 1, mail: 1 });
  assert.equal(Object.keys(r.report.surfaces).length, 3);
  assert.deepEqual(r.registerQuestions, ["order_receipt.params.ship_name", "order_receipt.params.ship_city", "order_receipt.params.ship_postal_code"]);
});

const planted = [
  ["payment product name carries the email", (c) => (c.payment[0].input.productName += ` ${RESERVED.email}`), "2a payment calls", "email"],
  ["payment session carries a device label", (c) => (c.payment[0].input.shippingLabel = DEVICE_LABEL), "2a payment calls", "device_label"],
  ["supplier callback carries the kept number", (c) => (c.supplier.calls[0].input.payload.callback_url += `?k=${RESERVED.kept_number}`), "2b supplier calls", "kept_number"],
  ["mail item name carries the street", (c) => (c.mail[0].params.item_name = RESERVED.postal_line), "2c order mail", "postal_line"],
  ["mail status URL carries the email (also in `to`)", (c) => (c.mail[0].params.status_url += `?e=${encodeURIComponent(RESERVED.email)}`), "2c order mail", "email"],
  ["mail carries a link token", (c) => (c.mail[0].params.terms_url += `?t=${RESERVED.token_prefix}x`), "2c order mail", "token_prefix"],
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
  ["mail gets an extra param", (c) => (c.mail[0].params.preview = "x"), "param_keys"],
  ["mail embeds an image", (c) => (c.mail[0].params.item_name = '<img src="cid:art">'), "image_in_mail"],
  ["return URL carries the email", (c) => (c.payment[0].input.successUrl += "&email=x"), "return_url_carries_personal_param"],
];
for (const [name, plant, problem] of structural) {
  test(`structural: ${name} -> ${problem}`, () => {
    const c = clean();
    plant(c);
    const r = checkCommerce(c, opts);
    assert.ok(r.problems.some((p) => p.problem === problem), JSON.stringify(r.problems));
  });
}

test("an empty capture is reported, so it cannot pass silently", () => {
  const r = checkCommerce({ payment: [], supplier: { calls: [] }, mail: [] }, opts);
  assert.deepEqual(r.counts, { payment_creates: 0, supplier_orders: 0, mail: 0 });
});
