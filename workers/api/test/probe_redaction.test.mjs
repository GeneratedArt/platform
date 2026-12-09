// REL-004a (#25): sandbox probes never write a credential or contact detail, and refuse
// anything that is not recognisably a sandbox. No network.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertSandboxPaymentKey,
  assertSandboxSupplierBase,
  redact,
  renderTranscript,
  writeTranscript,
  ProbeRefused,
} from "../scripts/lib/probe.mjs";
import { loadConfig, fill } from "../scripts/probe_supplier_sandbox.mjs";
import { sessionForm } from "../scripts/probe_payment_sandbox.mjs";

const FAKE_KEY = "sk_test_FAKEFAKEFAKE0123456789";
const FAKE_SUPPLIER_KEY = "supplier-fake-key-0000-1111";

test("payment guard accepts only test-mode keys", () => {
  assertSandboxPaymentKey(FAKE_KEY);
  assertSandboxPaymentKey("rk_test_abcdefabcdef");
  for (const bad of ["sk_live_abcdefabcdef", "rk_live_abcdefabcdef", "pk_test_abcdefabcdef", "", undefined, "sk_test_"]) {
    assert.throws(() => assertSandboxPaymentKey(bad), ProbeRefused, String(bad));
  }
});

test("supplier guard accepts only https sandbox hosts", () => {
  assertSandboxSupplierBase("https://api.sandbox.prodigi.com");
  assertSandboxSupplierBase("https://acme-sandbox.example.com/v1");
  for (const bad of [
    "https://api.prodigi.com",
    "http://api.sandbox.prodigi.com",
    "https://notsandboxy.example.com",
  ]) {
    assert.throws(() => assertSandboxSupplierBase(bad), ProbeRefused, bad);
  }
  assert.throws(() => assertSandboxSupplierBase("not a url"), ProbeRefused);
});

test("transcript writer removes keys, bearer headers, emails and address fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "ga-probe-"));
  const steps = [
    {
      step: "create",
      request: {
        method: "POST",
        headers: { authorization: `Bearer ${FAKE_KEY}`, "x-api-key": FAKE_SUPPLIER_KEY },
        body: { customer_email: "buyer@example.com", note: `key=${FAKE_KEY} contact a.person@example.org`, recipient: { name: "Test Recipient", line1: "1 Example Street", postal_code: "10115" } },
      },
      response: { status: 200, body: { echoed: `Authorization: Bearer ${FAKE_SUPPLIER_KEY}`, whsec: "whsec_abcdef123456" } },
    },
  ];
  const text = writeTranscript(join(dir, "t.json"), { probe: "x" }, steps, [FAKE_SUPPLIER_KEY]);
  const disk = readFileSync(join(dir, "t.json"), "utf8");
  assert.equal(text, disk);
  for (const needle of [FAKE_KEY, FAKE_SUPPLIER_KEY, "buyer@example.com", "a.person@example.org", "1 Example Street", "10115", "Test Recipient", "whsec_abcdef123456"]) {
    assert.ok(!disk.includes(needle), `transcript leaked ${needle}`);
  }
  assert.match(disk, /\[redacted/);
});

test("redact leaves non-sensitive structure intact", () => {
  const v = redact({ status: "expired", amount_total: 5000, currency: "eur", list: [1, "a"] });
  assert.deepEqual(v, { status: "expired", amount_total: 5000, currency: "eur", list: [1, "a"] });
});

test("renderTranscript refuses if an extra secret would survive", () => {
  // A secret shorter than the minimum is not scrubbed; one that is scrubbed never appears.
  const t = renderTranscript({}, [{ x: "abc-secret-xyz" }], ["abc-secret-xyz"]);
  assert.ok(!t.includes("abc-secret-xyz"));
});

test("supplier probe refuses an unread or non-sandbox config", () => {
  const dir = mkdtempSync(join(tmpdir(), "ga-probe-cfg-"));
  const example = JSON.parse(readFileSync(new URL("../scripts/probe_supplier_sandbox.example.json", import.meta.url), "utf8"));
  const p = join(dir, "c.json");
  writeFileSync(p, JSON.stringify(example));
  assert.throws(() => loadConfig(p), /reference_read_on/);
  writeFileSync(p, JSON.stringify({ ...example, reference_read_on: "2026-12-09", base_url: "https://api.prodigi.com" }));
  assert.throws(() => loadConfig(p), /not recognisably a sandbox/);
  writeFileSync(p, JSON.stringify({ ...example, reference_read_on: "2026-12-09", base_url: "https://api.sandbox.prodigi.com" }));
  assert.equal(loadConfig(p).sku, example.sku);
  assert.throws(() => loadConfig(undefined), ProbeRefused);
});

test("template fill and payment session form are deterministic", () => {
  assert.deepEqual(fill({ a: "{{x}}-{{y}}", b: ["{{x}}"] }, { x: 1, y: "z" }), { a: "1-z", b: ["1"] });
  const f = sessionForm({ country: "DE", currency: "eur", itemMinor: 4100, shippingMinor: 900, uiMode: "hosted_page", ref: "r" });
  assert.equal(f.get("adaptive_pricing[enabled]"), "false");
  assert.equal(f.get("shipping_address_collection[allowed_countries][0]"), "DE");
  assert.equal(f.get("line_items[0][price_data][tax_behavior]"), "inclusive");
  assert.equal(f.getAll("shipping_options[0][shipping_rate_data][fixed_amount][amount]").length, 1);
  assert.equal(f.get("customer_email"), "buyer@example.com");
});
