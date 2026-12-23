#!/usr/bin/env node
// Production config guard (REL-110 #33; also covers REL-102 #42's
// TURNSTILE_MOCK rule). Reads workers/api/wrangler.toml and exits non-zero
// when [env.production.vars]:
//   - has MAIL_TRANSPORT missing or equal to "mock", or MAIL_FALLBACK_TRANSPORT = "mock"
//   - contains any *_MOCK variable (RENDER_MOCK, TRAINING_MOCK, AI_MOCK,
//     GITHUB_MOCK, PINNING_MOCK, TURNSTILE_MOCK, CONNECT_MOCK, …)
//   - opens the checkout while an owner value is pending, a policy page is a
//     draft, or TERMS_VERSION is not the registered version (REL-408 #56)
//   - contains a test-only switch from the runbook's "must be absent in
//     production" list (docs/release/runbook.md, S02): TEST_HOOKS,
//     FAULT_INJECT, LOG_STRICT, PAYMENT_MODE/PAYMENT_PROVIDER = "fake",
//     SUPPLIER_MODE/SUPPLIER = "mock" (#69, #55, #59, #40)
//   - has CHECKOUT_ENABLED = "1" without REQUIRE_SAMPLE_APPROVAL = "1" (#83)
//   - has MAKER_ORIGIN_CHECK = "report" (#97)
// Wired as `predeploy:prod`, so `npm run deploy:prod` cannot proceed.
//
// Usage: node scripts/check_prod_config.mjs [path/to/wrangler.toml]
// Only the one table is parsed (`key = "value"` lines), which is all this
// check needs; no TOML dependency is added.
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { check as checkCommerceData } from "../../../scripts/check_commerce_data.mjs";

export function parseTableVars(toml, table) {
  const vars = {};
  let inTable = false;
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (line === "" || line.startsWith("#")) continue;
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line);
    if (header) {
      inTable = header[1] === table && !line.startsWith("[[");
      continue;
    }
    if (!inTable) continue;
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    const q = /^"((?:[^"\\]|\\.)*)"$/.exec(v) || /^'([^']*)'$/.exec(v);
    if (q) v = q[1];
    vars[kv[1]] = v;
  }
  return vars;
}

export function checkProductionVars(vars, { commerceErrors = () => checkCommerceData({ release: true, termsVersion: vars.TERMS_VERSION ?? "" }) } = {}) {
  const errors = [];
  const t = vars.MAIL_TRANSPORT;
  if (!t) errors.push("MAIL_TRANSPORT is not set in [env.production.vars]");
  else if (t === "mock") errors.push("MAIL_TRANSPORT = \"mock\" in production");
  if (vars.MAIL_FALLBACK_TRANSPORT === "mock") errors.push("MAIL_FALLBACK_TRANSPORT = \"mock\" in production");
  for (const k of Object.keys(vars)) {
    if (/_MOCK$/.test(k)) errors.push(`${k} must not be set in production`);
  }
  // Runbook "must be absent in production" (S02, docs/release/runbook.md).
  for (const k of ["TEST_HOOKS", "TEST_HOOKS_KEY", "FAULT_INJECT", "LOG_STRICT"]) {
    if (vars[k] !== undefined) errors.push(`${k} is non-production only; remove it from production`);
  }
  if (vars.CHECKOUT_ENABLED === "1" && vars.REQUIRE_SAMPLE_APPROVAL !== "1") {
    errors.push("CHECKOUT_ENABLED needs REQUIRE_SAMPLE_APPROVAL = \"1\" in production: no print is sold before its sample is approved (#83)");
  }
  for (const k of ["PAYMENT_MODE", "PAYMENT_PROVIDER"]) {
    if (vars[k] === "fake") errors.push(`${k} = "fake" in production`);
  }
  for (const k of ["SUPPLIER_MODE", "SUPPLIER"]) {
    if (vars[k] === "mock") errors.push(`${k} = "mock" in production`);
  }
  if (vars.MAKER_ORIGIN_CHECK === "report") errors.push("MAKER_ORIGIN_CHECK = \"report\" lets cross-site maker requests through in production");
  if (vars.MAIL_ALLOWED_RECIPIENT_DOMAINS !== undefined) {
    errors.push("MAIL_ALLOWED_RECIPIENT_DOMAINS is a non-production guard; remove it from production");
  }
  if (vars.CHECKOUT_ENABLED === "1") for (const e of commerceErrors()) errors.push(`CHECKOUT_ENABLED = "1" but ${e}`);
  return errors;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = process.argv[2] ? resolve(process.argv[2]) : resolve(here, "..", "wrangler.toml");
  const vars = parseTableVars(readFileSync(path, "utf8"), "env.production.vars");
  const errors = checkProductionVars(vars);
  if (errors.length) {
    for (const e of errors) console.error(`check_prod_config: ${e}`);
    process.exit(1);
  }
  console.log("check_prod_config: production vars ok");
}
