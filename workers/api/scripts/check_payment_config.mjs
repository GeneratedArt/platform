#!/usr/bin/env node
// REL-403 (#59) / REL-502b (#62) CI guard: no fake or mock provider, no
// FAULT_INJECT and no secret under [env.production] in wrangler.toml.
// Exits 1 on a violation.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export function productionBlock(toml) {
  const lines = toml.split("\n");
  const out = [];
  let inProd = false;
  for (const l of lines) {
    const h = /^\s*\[\[?([^\]]+)\]\]?\s*$/.exec(l);
    if (h) inProd = h[1] === "env.production" || h[1].startsWith("env.production.");
    else if (inProd) out.push(l);
  }
  return out.join("\n");
}

export function violations(toml) {
  const prod = productionBlock(toml);
  const v = [];
  if (/PAYMENT_PROVIDER\s*=\s*"fake"/.test(prod)) v.push('PAYMENT_PROVIDER = "fake" under env.production');
  if (/SUPPLIER\s*=\s*"mock"/.test(prod)) v.push('SUPPLIER = "mock" under env.production');
  if (/FAULT_INJECT/.test(prod)) v.push("FAULT_INJECT under env.production");
  if (/SUPPLIER_TOKEN_KEY|SUPPLIER_API_KEY/.test(prod)) v.push("a supplier secret in wrangler.toml (use wrangler secret put)");
  if (/STRIPE_SECRET_KEY|sk_(test|live)_/.test(prod)) v.push("a payment secret in wrangler.toml (use wrangler secret put)");
  return v;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "wrangler.toml");
  const v = violations(readFileSync(path, "utf8"));
  if (v.length) {
    for (const x of v) console.error("payment config:", x);
    process.exit(1);
  }
  console.log("payment config ok");
}
