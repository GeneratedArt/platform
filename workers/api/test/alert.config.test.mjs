// Alert deploy guard (REL-604b #81).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAlertConfig, parseSecretList } from "../scripts/check_alert_config.mjs";

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("fails when ALERT_MOCK is set", () => {
  const r = checkAlertConfig({ env: "production", vars: { ALERT_MOCK: "1", ALERT_EMAIL_TO: "ops@example.invalid" }, secrets: [] });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /ALERT_MOCK/);
});

test("fails when neither SLACK_WEBHOOK_URL nor ALERT_EMAIL_TO is configured", () => {
  const r = checkAlertConfig({ env: "production", vars: {}, secrets: ["JWT_SECRET"] });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /no alert channel/);
});

test("passes with a Slack secret, or with ALERT_EMAIL_TO", () => {
  assert.deepEqual(checkAlertConfig({ env: "production", vars: {}, secrets: ["SLACK_WEBHOOK_URL"] }), { problems: [], unverified: [] });
  assert.deepEqual(checkAlertConfig({ env: "production", vars: { ALERT_EMAIL_TO: "ops@example.invalid" }, secrets: null }), { problems: [], unverified: [] });
});

test("without the secret list the channel is UNVERIFIED, not passed", () => {
  const r = checkAlertConfig({ env: "production", vars: {}, secrets: null });
  assert.deepEqual(r.problems, []);
  assert.equal(r.unverified.length, 1);
});

test("parses wrangler secret list JSON (names only)", () => {
  assert.deepEqual(parseSecretList('[{"name":"SLACK_WEBHOOK_URL","type":"secret_text"},{"name":"JWT_SECRET","type":"secret_text"}]'), ["SLACK_WEBHOOK_URL", "JWT_SECRET"]);
});

test("CLI against the committed wrangler.toml: production has no alert mock; exit codes", () => {
  const dir = mkdtempSync(join(tmpdir(), "alertcfg-"));
  const none = join(dir, "none.json");
  const slack = join(dir, "slack.json");
  writeFileSync(none, '[{"name":"JWT_SECRET"}]');
  writeFileSync(slack, '[{"name":"SLACK_WEBHOOK_URL"}]');
  const run = (...a) => spawnSync(process.execPath, ["scripts/check_alert_config.mjs", ...a], { cwd: apiDir, encoding: "utf8" });
  assert.equal(run().status, 0);
  assert.equal(run("--require-channel").status, 2);
  assert.equal(run("--secrets-json", none).status, 1);
  assert.equal(run("--secrets-json", slack).status, 0);
  assert.equal(run("--env", "staging", "--secrets-json", slack).status, 0);
});

test("docs/release/alert-runbook.md has an anchor for every rule", async () => {
  const { readFileSync } = await import("node:fs");
  const { loadModule } = await import("./helpers/app.mjs");
  const R = await loadModule("src/jobs/alertRules.ts", "alertRules");
  const doc = readFileSync(join(apiDir, "..", "..", "docs/release/alert-runbook.md"), "utf8");
  for (const r of R.RULES) assert.ok(doc.includes(`<a id="${r.id}"></a>`), `missing anchor ${r.id}`);
});
