// REL-110 (#33) templates: closed params, text + HTML, no artwork inputs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const reg = await loadModule("src/mail/templates/registry.ts", "mail-registry");

// Sentinel values in the style of REL-510a (#40): if any of these reached a
// template they would show up verbatim in its output.
const SENTINELS = ["61.8732", "1700000123", "Pixel Watch 9 SENTINEL", "0x5EED", "GA-EXAMPLE-K-0001", "heart_rate"];

test("registry: every template declares closed params with no artwork input", () => {
  const names = Object.keys(reg.TEMPLATES);
  assert.ok(names.includes("sign_in_code"));
  for (const name of names) {
    const def = reg.TEMPLATES[name];
    assert.equal(def.name, name);
    assert.ok(Number.isInteger(def.version) && def.version >= 1);
    for (const key of def.paramKeys) {
      for (const pat of reg.FORBIDDEN_PARAM_PATTERNS) {
        assert.ok(!pat.test(key), `${name}.${key} matches forbidden ${pat}`);
      }
    }
  }
});

test("registry: unknown template and unknown or forbidden params are refused", () => {
  assert.throws(() => reg.renderTemplate("nope", {}), /unknown_template/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "123456", expires_minutes: 10, recipe: [1, 2] }), /unknown_param:recipe/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "123456", expires_minutes: 10, device: "x" }), /unknown_param:device/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "12345", expires_minutes: 10 }), /bad_param:code/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "<b>12</b>", expires_minutes: 10 }), /bad_param:code/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "123456" }), /bad_param:expires_minutes/);
});

test("sign_in_code: code in text and HTML body, never in the subject; no link, image or tracking", () => {
  const { rendered, version } = reg.renderTemplate("sign_in_code", { code: "482910", expires_minutes: 10 });
  assert.equal(version, 1);
  assert.doesNotMatch(rendered.subject, /\d{6}/);
  assert.match(rendered.text, /482910/);
  assert.match(rendered.html, /482910/);
  assert.match(rendered.text, /10 minutes/);
  assert.match(rendered.text, /did not ask/);
  for (const part of [rendered.text, rendered.html]) {
    assert.doesNotMatch(part, /https?:\/\//, "no link");
    assert.doesNotMatch(part, /<img|<link|url\(|@import|<script/i, "no remote resource");
    for (const s of SENTINELS) assert.ok(!part.includes(s), `sentinel ${s}`);
  }
});

test("layout: HTML-escapes every interpolated string", async () => {
  const layout = await loadModule("src/mail/templates/layout.ts", "mail-layout");
  const r = layout.layout("<s>", { paragraphs: ["a <b>&\"'"], footer: "<i>" });
  assert.ok(!r.html.includes("<b>"));
  assert.ok(r.html.includes("&lt;b&gt;&amp;&quot;&#39;"));
  assert.ok(r.html.includes("<title>&lt;s&gt;</title>"));
});

// One valid set of params per template. A new template fails here until it is added.
const L = "https://generatedart.com";
const ORDER = { order_number: "GA-7K2QX9AB01", status_url: `${L}/orders/view/#t=synthetic` };
const NOTICE = { ...ORDER, item_name: "Art print", size_label: "30 × 40 cm", support_url: `${L}/support/` };
const PARAMS = {
  sign_in_code: { code: "482910", expires_minutes: 10 },
  order_lookup_code: { code: "482910", expires_minutes: 10 },
  consent_receipt: { receipt_id: "synthetic", purpose_title: "Keep", purpose_text: "Text", given_at: "2026-01-01", recipients: "Nobody", retention: "Until you delete it", withdraw_url: `${L}/account/privacy/`, policy_version: "v1" },
  account_deleted: { deletion_ref: "synthetic_ref", backups_days: 30, logs_days: 7, orders_in_production: 1 },
  export_ready: { expires_days: 7 },
  order_receipt: { ...ORDER, item_name: "Art print", size_label: "30 × 40 cm", item_minor: 4000, shipping_minor: 500, total_minor: 4500, currency: "EUR", ship_name: "Synthetic Buyer", ship_city: "Example City", ship_postal_code: "8000", ship_country: "CH", cancel_until: 1_900_000_000, terms_url: `${L}/terms/` },
  order_shipped: { ...ORDER, carrier: "Synthetic Post", tracking_url: "https://track.example.test/x" },
  order_cancelled: { ...ORDER, refund_minor: 4500, currency: "EUR" },
  order_in_production: NOTICE, order_delivered: NOTICE, order_delivery_check: NOTICE, order_issue_action_needed: NOTICE, order_reprint_started: NOTICE,
  support_received: { request_ref: "SR-0123456789", reply_within_days: 2, support_url: `${L}/support/` },
};

test("every template: text and HTML, nothing remote or executable, no token in a query, and artwork inputs are refused", () => {
  assert.deepEqual(Object.keys(PARAMS).sort(), Object.keys(reg.TEMPLATES).sort());
  for (const [name, p] of Object.entries(PARAMS)) {
    const { rendered } = reg.renderTemplate(name, p);
    assert.ok(rendered.subject.length > 0 && rendered.text.length > 0 && rendered.html.length > 0, name);
    assert.doesNotMatch(rendered.subject, /[\r\n]/, name);
    assert.doesNotMatch(rendered.html, /<img|<link|url\(|@import|<script|<iframe|\son[a-z]+=/i, name);
    for (const part of [rendered.text, rendered.html]) assert.doesNotMatch(part, /[?&]t=/, name);
    if (p.code) assert.ok(!rendered.subject.includes(p.code), `${name}: the code is not in the subject`);
    for (const [k, v] of Object.entries({ recipe: [61.8732], kept_number: "9e9e", piece_id: "x", style_id: "flow", signal_kind: SENTINELS[5], device: SENTINELS[2], window_start: 1700000123, preview_url: "x" })) {
      assert.throws(() => reg.renderTemplate(name, { ...p, [k]: v }), new RegExp(`unknown_param:${k}`), `${name} ${k}`);
    }
  }
});
