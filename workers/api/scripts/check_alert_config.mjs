#!/usr/bin/env node
// Alert deploy guard (REL-604b #81). Read-only.
//
// Fails for a deployed environment (production by default) when
//   - ALERT_MOCK is set in its vars (alerts would go to the in-memory mock), or
//   - no alert channel is configured: neither ALERT_EMAIL_TO in vars nor a
//     SLACK_WEBHOOK_URL / ALERT_WEBHOOK_URL secret.
// Secret names cannot be read from wrangler.toml. Pass the output of
//   npx wrangler secret list --env production --format json > secrets.json
// (names only, no values) with --secrets-json; without it the channel check
// prints UNVERIFIED and does not fail, unless --require-channel is given.
// The REL-110 (#33) production deploy guard can import checkAlertConfig().
//
//   node scripts/check_alert_config.mjs [--env production|staging] [--secrets-json f] [--require-channel]

import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CHANNEL_SECRETS = ["SLACK_WEBHOOK_URL", "ALERT_WEBHOOK_URL"];

/** @returns {{problems: string[], unverified: string[]}} */
export function checkAlertConfig({ env, vars = {}, secrets = null }) {
  const problems = [];
  const unverified = [];
  if (vars.ALERT_MOCK !== undefined && vars.ALERT_MOCK !== "") problems.push(`${env}: ALERT_MOCK is set; alerts would not leave the Worker`);
  if (vars.ANALYTICS_MOCK !== undefined && vars.ANALYTICS_MOCK !== "") problems.push(`${env}: ANALYTICS_MOCK is set`);
  const email = typeof vars.ALERT_EMAIL_TO === "string" && vars.ALERT_EMAIL_TO.includes("@");
  if (!email) {
    if (secrets === null) unverified.push(`${env}: alert channel (needs the secret list: ${CHANNEL_SECRETS.join(" or ")})`);
    else if (!CHANNEL_SECRETS.some((n) => secrets.includes(n))) problems.push(`${env}: no alert channel: neither ALERT_EMAIL_TO nor ${CHANNEL_SECRETS.join(" / ")} is configured`);
  }
  return { problems, unverified };
}

export function parseSecretList(text) {
  const j = JSON.parse(text);
  if (!Array.isArray(j)) throw new Error("secret list: expected a JSON array");
  return j.map((s) => (typeof s === "string" ? s : s?.name)).filter((n) => typeof n === "string");
}

async function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const env = arg("--env") ?? "production";
  if (!["production", "staging"].includes(env)) throw new Error("--env must be production or staging");
  const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { unstable_readConfig } = await import("wrangler");
  const cfg = unstable_readConfig({ config: join(apiDir, "wrangler.toml"), env }, { hideWarnings: true });
  const secretsFile = arg("--secrets-json");
  const secrets = secretsFile ? parseSecretList(readFileSync(secretsFile, "utf8")) : null;
  const { problems, unverified } = checkAlertConfig({ env, vars: cfg.vars ?? {}, secrets });
  for (const p of problems) console.log(`FAIL  ${p}`);
  for (const u of unverified) console.log(`UNVERIFIED  ${u}`);
  if (!problems.length) console.log(`ok    ${env}: no alert mock in vars${unverified.length ? "" : "; alert channel configured"}`);
  if (problems.length) return 1;
  if (unverified.length && argv.includes("--require-channel")) return 2;
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    console.error(`error: ${e.message}`);
    process.exit(1);
  });
}
