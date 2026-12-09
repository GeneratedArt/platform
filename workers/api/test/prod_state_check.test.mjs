// REL-609 (GeneratedArt/platform#22): the production state check must stay
// read-only and must never print a secret. Everything here runs against a
// stubbed runner; no network, no wrangler, no Cloudflare credential.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildPlan,
  assertAllowed,
  runPlan,
  redact,
  looksLikeSecret,
  ledgerDiff,
  READ_SUBCOMMANDS,
  D1_STATEMENT,
} from "../scripts/prod_state_check.mjs";
import { expectedSteps, classifyLedger, snapshotFromDb, openMemoryDb, listMigrationFiles } from "../scripts/lib/schema_snapshot.mjs";
import { readFileSync } from "node:fs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(pkgDir, "migrations");

const FAKE_SECRET = "sk_live_" + "Ab3".repeat(12);
const FAKE_TOKEN = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855aa";

test("every planned step is read-only and allow-listed", () => {
  const plan = buildPlan();
  assert.ok(plan.length > 30);
  for (const s of plan) {
    assert.doesNotThrow(() => assertAllowed(s), s.id);
    if (s.kind === "http") assert.ok(["GET", "HEAD", "OPTIONS"].includes(s.method), s.id);
    if (s.kind === "rest" || s.kind === "gh") assert.equal(s.method, "GET", s.id);
    if (s.kind === "wrangler") {
      assert.ok(READ_SUBCOMMANDS.some((sub) => sub.every((w, i) => s.args[i] === w)), s.id);
      if (s.args[1] === "execute") {
        const sql = s.args[s.args.indexOf("--command") + 1];
        assert.match(sql, D1_STATEMENT, s.id);
      }
    }
  }
  // The SIWE nonce route writes a KV key; it must never be probed.
  assert.ok(!plan.some((s) => (s.url || "").includes("/auth/siwe/nonce")));
});

test("the allow-list refuses writes", () => {
  const refused = [
    { kind: "http", method: "POST", url: "https://api.generatedart.com/v1/auth/siwe/nonce" },
    { kind: "http", method: "DELETE", url: "https://api.generatedart.com/v1/x" },
    { kind: "wrangler", args: ["d1", "migrations", "apply", "generatedart", "--remote"] },
    { kind: "wrangler", args: ["secret", "put", "JWT_SECRET"] },
    { kind: "wrangler", args: ["d1", "execute", "generatedart", "--remote", "--command", "DELETE FROM users"] },
    { kind: "wrangler", args: ["d1", "execute", "generatedart", "--remote", "--command", "SELECT 1; DROP TABLE users"] },
    { kind: "wrangler", args: ["d1", "execute", "generatedart", "--remote", "--file", "x.sql", "--command", "SELECT 1"] },
    { kind: "wrangler", args: ["d1", "time-travel", "restore", "generatedart"] },
    { kind: "wrangler", args: ["deploy"] },
    { kind: "rest", method: "PUT", path: "/zones/{z}/dns_records" },
    { kind: "rest", method: "GET", path: "/accounts/{a}/workers/scripts/x/secrets" },
    { kind: "gh", method: "PATCH", path: "repos/GeneratedArt/platform" },
  ];
  for (const s of refused) assert.throws(() => assertAllowed(s), JSON.stringify(s));
});

test("--dry-run prints the plan and executes nothing", () => {
  const r = spawnSync(process.execPath, ["--no-warnings", join(pkgDir, "scripts", "prod_state_check.mjs"), "--dry-run"], {
    encoding: "utf8",
    // No proxy, no token: if anything were executed it would fail or hang.
    env: { PATH: process.env.PATH, HTTPS_PROXY: "http://127.0.0.1:9", CLOUDFLARE_API_TOKEN: "" },
    timeout: 20000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /read-only steps; nothing executed \(--dry-run\)/);
  assert.match(r.stdout, /d1_ledger/);
});

function stubIo(calls) {
  return {
    now: () => "2026-12-09T00:00:00.000Z",
    async http(step) {
      calls.push(step);
      if (step.method === "OPTIONS") return { status: 204, headers: { "access-control-allow-origin": step.headers.Origin, "access-control-allow-credentials": "true" }, body: "" };
      if (step.url.endsWith("/health")) return { status: 200, headers: {}, body: JSON.stringify({ ok: true, service: "generatedart-api", ts: 1 }) };
      return { status: 200, headers: { server: "cloudflare" }, body: `<html>api ${FAKE_TOKEN} localhost:8787</html>` };
    },
    async wrangler(step) {
      calls.push(step);
      if (step.id === "secrets_api") return [{ name: "JWT_SECRET", type: "secret_text", value: FAKE_SECRET }, { name: "RENDER_MOCK", type: "secret_text" }];
      if (step.id === "whoami") return ["Getting User settings...", `You are logged in with an API Token, associated with the email someone@example.com. ${FAKE_TOKEN}`];
      if (step.id === "d1_ledger") return [{ results: [{ name: "0001_init.sql" }], success: true }];
      if (step.id === "d1_master" || step.id === "d1_columns") return [{ results: [], success: true }];
      if (step.id === "r2_list") return [{ name: "generatedart-assets" }];
      return [{ name: "thing", token: FAKE_TOKEN }];
    },
    async rest(step) {
      calls.push(step);
      if (step.id === "settings_generatedart-api")
        return {
          success: true,
          result: {
            bindings: [
              { name: "DB", type: "d1", id: FAKE_TOKEN },
              { name: "JWT_SECRET", type: "secret_text", text: FAKE_SECRET },
              { name: "COOKIE_DOMAIN", type: "plain_text", text: ".generatedart.com" },
              { name: "AI_MOCK", type: "plain_text", text: "1" },
            ],
          },
        };
      if (step.id === "dns") return { success: true, result: [{ type: "TXT", name: "generatedart.com", content: "v=spf1 include:x ~all" }, { type: "TXT", name: "k._domainkey.generatedart.com", content: `v=DKIM1; p=${"MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA".repeat(2)}` }] };
      throw new Error(`api error with token ${FAKE_SECRET}`);
    },
    async gh(step) {
      calls.push(step);
      return { workflows: [] };
    },
  };
}

test("output carries names only; stubbed secret values and tokens never appear", async () => {
  const calls = [];
  const obs = await runPlan(buildPlan(), stubIo(calls));
  const text = JSON.stringify(obs);
  assert.ok(!text.includes(FAKE_SECRET), "secret value leaked");
  assert.ok(!text.includes(FAKE_TOKEN), "token leaked");
  assert.ok(!text.includes("someone@example.com"), "account e-mail leaked");
  assert.ok(!text.includes("MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A"), "DKIM key leaked");
  assert.equal(looksLikeSecret(text), false);

  const by = Object.fromEntries(obs.map((o) => [o.id, o]));
  assert.deepEqual(by.secrets_api.result.names, ["JWT_SECRET", "RENDER_MOCK"]);
  assert.deepEqual(by.secrets_api.result.mock_flags_present, ["RENDER_MOCK"]);
  assert.deepEqual(by["settings_generatedart-api"].result.secret_names, ["JWT_SECRET"]);
  assert.deepEqual(by["settings_generatedart-api"].result.mock_flags_present, ["AI_MOCK"]);
  assert.deepEqual(by["settings_generatedart-api"].result.public_vars, { COOKIE_DOMAIN: ".generatedart.com" });
  assert.equal(by.whoami.result.authenticated, true);
  assert.equal(by["page_generatedart.com/connect/"].result.contains_localhost_8787, true);
  assert.equal(by["cors_generatedart.com"].result.origin_echoed, true);
  assert.deepEqual(by.dns.result.records.map((r) => r.kind), ["spf", "dkim"]);
  // A failed call is recorded as `could not observe`, with the reason redacted.
  assert.match(by.zone.error, /^could not observe: api error with token \[redacted\]/);
  // Every observation is dated.
  assert.ok(obs.every((o) => o.at === "2026-12-09T00:00:00.000Z"));
});

test("redact keeps our own body hashes and identifiers but drops value-shaped strings", () => {
  const hash = "a".repeat(64);
  const out = redact({ body_sha256: hash, name: "0012_fts_triggers_display_name_and_explore_indexes.sql", v: `Bearer ${FAKE_SECRET}` });
  assert.equal(out.body_sha256, hash);
  assert.equal(out.name, "0012_fts_triggers_display_name_and_explore_indexes.sql");
  assert.ok(!out.v.includes(FAKE_SECRET));
  assert.equal(looksLikeSecret(JSON.stringify({ x: "ghp_abcdefghijklmnop" })), true);
  assert.equal(looksLikeSecret(JSON.stringify({ x: "Dc52+J0hqVAa0oiOlm2y/SGHcVpkFcKf9xQ" })), true);
  assert.equal(looksLikeSecret(JSON.stringify({ x: "repos/GeneratedArt/platform/commits/d6d2141/check-runs" })), false);
  assert.equal(looksLikeSecret(JSON.stringify({ x: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc" })), true);
});

test("ledger diff: a fresh apply classifies every migration as present", async () => {
  const { steps, final } = await expectedSteps(migrationsDir);
  assert.equal(steps.length, listMigrationFiles(migrationsDir).length);
  const rows = classifyLedger(steps, steps.map((s) => s.migration), final, final);
  assert.deepEqual(rows.filter((r) => r.status !== "ledger_row_present"), []);
});

// Synthetic stand-in for the state the 2026-08-16 memory note describes:
// the ledger stops after 0001 because `projects.license` already existed.
// Built locally from the repository's own SQL; no production data.
test("ledger diff: legacy column without ledger row, partial migration and absent tail", async () => {
  const { steps, final } = await expectedSteps(migrationsDir);
  const db = await openMemoryDb();
  db.exec(readFileSync(join(migrationsDir, "0001_init.sql"), "utf8"));
  db.exec("ALTER TABLE projects ADD COLUMN license TEXT"); // pre-existing legacy column
  db.exec(readFileSync(join(migrationsDir, "0003_user_profile_extras.sql"), "utf8"));
  db.exec("ALTER TABLE briefs ADD COLUMN industry TEXT"); // 0006 half applied
  const observed = snapshotFromDb(db);
  db.close();
  const rows = Object.fromEntries(classifyLedger(steps, ["0001_init"], observed, final).map((r) => [r.migration, r]));
  assert.equal(rows["0001_init.sql"].status, "ledger_row_present");
  assert.equal(rows["0002_projects_extras.sql"].status, "drift");
  assert.ok(rows["0002_projects_extras.sql"].missing.includes("column projects.engine"));
  assert.equal(rows["0003_user_profile_extras.sql"].status, "schema_present_without_ledger_row");
  assert.equal(rows["0004_seed_demo_users.sql"].status, "absent");
  assert.equal(rows["0006_briefs_extras.sql"].status, "drift");
  assert.equal(rows["0021_signal_core.sql"].status, "absent");
});

test("ledger diff from observations that could not be read is all unknown with a reason", async () => {
  const diff = await ledgerDiff([{ id: "d1_master", ok: false, error: "could not observe: no token" }]);
  assert.equal(diff.observed, false);
  assert.match(diff.blocked_reason, /no token/);
  assert.ok(diff.rows.every((r) => r.status === "unknown"));
});
