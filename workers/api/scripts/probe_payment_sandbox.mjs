#!/usr/bin/env node
// REL-004a (#25) payment sandbox probe. Sandbox keys only; refuses anything else.
//
// Creates one hosted Checkout Session locked to one country with one shipping option,
// Adaptive Pricing off and tax-inclusive prices; reads it back; expires it; reads it back.
// Writes a redacted transcript to docs/release/transcripts/payment-<date>.json.
//
// Env:
//   STRIPE_SECRET_KEY   sandbox (sk_test_/rk_test_) key — never committed, never printed
//   STRIPE_API_VERSION  required: the pinned API version under test (no SDK default is assumed)
//   PROBE_UI_MODE       optional; defaults to the value recorded in D8 ("hosted_page")
//   PROBE_COUNTRY       optional; default DE
//   PROBE_CURRENCY      optional; default eur
// Nothing here is synthetic-looking by accident: the buyer is buyer@example.com and the
// amounts are probe amounts, not prices.

import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSandboxPaymentKey, writeTranscript, todayUtc, ProbeRefused } from "./lib/probe.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const API = "https://api.stripe.com";

export function sessionForm({ country, currency, itemMinor, shippingMinor, uiMode, ref }) {
  const f = new URLSearchParams();
  f.set("mode", "payment");
  f.set("ui_mode", uiMode);
  f.set("client_reference_id", ref);
  f.set("customer_email", "buyer@example.com");
  f.set("success_url", "https://staging.invalid/checkout/return/?order=probe");
  f.set("cancel_url", "https://staging.invalid/checkout/?order=probe");
  f.set("line_items[0][quantity]", "1");
  f.set("line_items[0][price_data][currency]", currency);
  f.set("line_items[0][price_data][unit_amount]", String(itemMinor));
  f.set("line_items[0][price_data][tax_behavior]", "inclusive");
  f.set("line_items[0][price_data][product_data][name]", "Probe print (synthetic)");
  f.set("shipping_address_collection[allowed_countries][0]", country);
  f.set("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
  f.set("shipping_options[0][shipping_rate_data][display_name]", "Tracked");
  f.set("shipping_options[0][shipping_rate_data][tax_behavior]", "inclusive");
  f.set("shipping_options[0][shipping_rate_data][fixed_amount][amount]", String(shippingMinor));
  f.set("shipping_options[0][shipping_rate_data][fixed_amount][currency]", currency);
  f.set("adaptive_pricing[enabled]", "false");
  return f;
}

async function call(key, version, method, path, form) {
  const res = await fetch(API + path, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "stripe-version": version,
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? form.toString() : undefined,
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

const pick = (s) =>
  s && {
    id: s.id, object: s.object, status: s.status, payment_status: s.payment_status,
    amount_total: s.amount_total, currency: s.currency, ui_mode: s.ui_mode,
    adaptive_pricing: s.adaptive_pricing, expires_at: s.expires_at, livemode: s.livemode,
    error: s.error ? { type: s.error.type, code: s.error.code, message: s.error.message } : undefined,
  };

async function main() {
  const key = process.env.STRIPE_SECRET_KEY;
  const version = process.env.STRIPE_API_VERSION;
  assertSandboxPaymentKey(key);
  if (!version) throw new ProbeRefused("STRIPE_API_VERSION is required (pin the version under test)");
  const p = {
    country: process.env.PROBE_COUNTRY ?? "DE",
    currency: (process.env.PROBE_CURRENCY ?? "eur").toLowerCase(),
    itemMinor: 4100,
    shippingMinor: 900,
    uiMode: process.env.PROBE_UI_MODE ?? "hosted_page",
    ref: `probe-${Date.now()}`,
  };
  const expected = p.itemMinor + p.shippingMinor;
  const steps = [];
  const create = await call(key, version, "POST", "/v1/checkout/sessions", sessionForm(p));
  steps.push({ step: "create", request: { method: "POST", path: "/v1/checkout/sessions", body: Object.fromEntries(sessionForm(p)) }, response: { status: create.status, body: pick(create.body) } });
  const id = create.body?.id;
  if (id) {
    for (const [step, method, path] of [
      ["retrieve", "GET", `/v1/checkout/sessions/${id}`],
      ["expire", "POST", `/v1/checkout/sessions/${id}/expire`],
      ["retrieve_after_expire", "GET", `/v1/checkout/sessions/${id}`],
    ]) {
      const r = await call(key, version, method, path, method === "POST" ? new URLSearchParams() : undefined);
      steps.push({ step, request: { method, path }, response: { status: r.status, body: pick(r.body) } });
    }
  }
  const last = steps.at(-1)?.response.body;
  const result = {
    amount_total_matches: create.body?.amount_total === expected,
    expected_amount_total: expected,
    closed_after_expire: last?.status === "expired",
    livemode: create.body?.livemode ?? null,
  };
  const out = resolve(ROOT, `docs/release/transcripts/payment-${todayUtc()}.json`);
  writeTranscript(out, { probe: "payment", issue: 25, api_version: version, run_on: todayUtc(), result }, steps, [key]);
  console.log(`probe_payment_sandbox: wrote ${out}`, result);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`probe_payment_sandbox: ${e.name}: ${e.message}`);
    process.exit(e instanceof ProbeRefused ? 2 : 1);
  });
}
