#!/usr/bin/env node
// REL-608a (#69): production must not enable the test hooks, the fake payment
// client, the mock supplier or fault injection. Exits non-zero when
// [env.production.vars] sets any of:
//   TEST_HOOKS, TEST_HOOKS_KEY, FAULT_INJECT (any value)
//   PAYMENT_PROVIDER = "fake" (also #69's name PAYMENT_MODE = "fake")
//   SUPPLIER = "mock"         (also #69's name SUPPLIER_MODE = "mock")
// The Worker refuses these at runtime too (src/internal/testhooks.ts,
// payments/index.ts, suppliers/index.ts, lib/faults.ts); this stops the deploy.
// testHookConfigProblems() is exported for scripts/check_prod_config.mjs (REL-110 #33).
//
//   node scripts/check_test_hooks_config.mjs [--env production]

import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function testHookConfigProblems(vars = {}) {
  const problems = [];
  for (const k of ["TEST_HOOKS", "TEST_HOOKS_KEY", "FAULT_INJECT"]) if (vars[k] !== undefined && vars[k] !== "") problems.push(`${k} must not be set in production`);
  if (vars.PAYMENT_PROVIDER === "fake" || vars.PAYMENT_MODE === "fake") problems.push("fake payment client enabled in production (PAYMENT_PROVIDER/PAYMENT_MODE = fake)");
  if (vars.SUPPLIER === "mock" || vars.SUPPLIER_MODE === "mock") problems.push("mock supplier enabled in production (SUPPLIER/SUPPLIER_MODE = mock)");
  return problems;
}

async function main(argv) {
  const i = argv.indexOf("--env");
  const env = i >= 0 ? argv[i + 1] : "production";
  const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { unstable_readConfig } = await import("wrangler");
  const cfg = unstable_readConfig({ config: join(apiDir, "wrangler.toml"), env }, { hideWarnings: true });
  const problems = testHookConfigProblems(cfg.vars ?? {});
  for (const p of problems) console.log(`FAIL  ${env}: ${p}`);
  if (!problems.length) console.log(`ok    ${env}: no test hooks, fakes or fault injection in vars`);
  return problems.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    console.error(`error: ${e.message}`);
    process.exit(1);
  });
}
