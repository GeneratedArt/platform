// staging_preflight.mjs (#23, #80, #81): read-only and offline. The pure
// function is checked on synthetic configs; the CLI on this checkout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { preflight, parseAlertRules, G7 } from "../scripts/staging_preflight.mjs";

const API = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rules = parseAlertRules(readFileSync(join(API, "src/jobs/alertRules.ts"), "utf8"));
const files = (present) => ({ exists: (p) => present.includes(p), read: (p) => (present.includes(p) ? (p.endsWith(".sh") ? "refuses --env" : "[env.staging]") : null), rules });
const status = (out, item) => out.rows.find((r) => r.item.startsWith(item))?.status;

const staging = {
  name: "api-staging",
  routes: [{ pattern: "api.staging.example.test/*" }],
  d1_databases: [
    { binding: "DB", database_name: "m", database_id: "staging-pending-maker-d1", migrations_dir: "migrations" },
    { binding: "CONSUMER_DB", database_name: "c", database_id: "real-id-1", migrations_dir: "migrations-consumer" },
  ],
  kv_namespaces: [{ binding: "SESSIONS", id: "staging-pending-sessions" }, { binding: "RATE_LIMIT", id: "kv-2" }],
  r2_buckets: [{ binding: "CAPTURES", bucket_name: "a" }, { binding: "CONSUMER_BUCKET", bucket_name: "b", jurisdiction: "eu" }],
  workflows: [{ name: "bk", class_name: "BackupWorkflow" }],
  triggers: { crons: ["0 4 * * *"] },
  vars: { ENVIRONMENT: "staging", COOKIE_DOMAIN: ".s", ALLOWED_ORIGINS: "https://s" },
};

test("alert rules parse from alertRules.ts; every G7 condition names a rule", () => {
  assert.ok(rules.length >= 15, `${rules.length} rules`);
  for (const g of G7) assert.ok(rules.some((r) => r.code === g.rule), g.rule);
  assert.ok(rules.find((r) => r.code === "W1").pending === null);
});

test("placeholders are pending with OPS; real ids are ok; nothing shared with production is ok", () => {
  const out = preflight({ staging, production: { d1_databases: [{ database_id: "prod" }], r2_buckets: [{ bucket_name: "p" }] } }, files([]));
  assert.equal(status(out, "D1 DB "), "pending");
  assert.equal(out.rows.find((r) => r.item.startsWith("D1 DB ")).owner, "OPS");
  assert.equal(status(out, "D1 CONSUMER_DB"), "ok");
  assert.equal(status(out, "KV SESSIONS"), "pending");
  assert.equal(status(out, "KV RATE_LIMIT"), "ok");
  assert.equal(status(out, "staging shares no id"), "ok");
  assert.equal(status(out, "scripts/alert_drill.mjs"), "missing");
  assert.equal(status(out, "secret JWT_SECRET"), "gate");
});

test("a staging id or bucket shared with production, or a consumer bucket without EU, is missing", () => {
  const out = preflight({ staging: { ...staging, r2_buckets: [{ binding: "CONSUMER_BUCKET", bucket_name: "b" }] }, production: { d1_databases: [{ database_id: "real-id-1" }], r2_buckets: [{ bucket_name: "b" }] } }, files([]));
  assert.equal(status(out, "staging shares no id"), "missing");
  assert.match(out.rows.find((r) => r.item.startsWith("staging shares")).detail, /CONSUMER_DB, CONSUMER_BUCKET/);
  assert.equal(status(out, "R2 CONSUMER_BUCKET"), "missing");
});

test("the drill driver and records turn ok when present; the inventory follows", () => {
  const out = preflight({ staging, production: {} }, files(["workers/api/scripts/alert_drill.mjs", "workers/api/scripts/restore_drill.sh"]));
  assert.equal(status(out, "scripts/alert_drill.mjs"), "ok");
  assert.equal(status(out, "restore_drill.sh refuses"), "ok");
  assert.ok(out.drill.every((d) => d.staging === "alert_drill.mjs"));
  assert.ok(out.drill.find((d) => d.rule === "S6").local);
});

test("CLI on this checkout: read-only report, exit 0; --strict fails while anything is not ok", () => {
  const r = spawnSync(process.execPath, ["scripts/staging_preflight.mjs", "--json"], { cwd: API, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.ok(out.rows.length >= 40);
  assert.equal(out.drill.length, G7.length);
  const s = spawnSync(process.execPath, ["scripts/staging_preflight.mjs", "--strict"], { cwd: API, encoding: "utf8" });
  assert.equal(s.status, out.rows.every((x) => x.status === "ok") ? 0 : 1);
});

test("absent config fails by name: no [env.staging] exits 2 with one ::error:: line, before any report", () => {
  const dir = mkdtempSync(join(tmpdir(), "preflight-"));
  const cfg = join(dir, "wrangler.toml");
  writeFileSync(cfg, 'name = "synthetic"\nmain = "src/index.ts"\ncompatibility_date = "2025-01-01"\n\n[env.production]\nname = "synthetic-production"\n');
  const r = spawnSync(process.execPath, ["scripts/staging_preflight.mjs", "--config", cfg], { cwd: API, encoding: "utf8" });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stdout, "", "no partial report");
  const errs = r.stderr.split("\n").filter((l) => l.startsWith("::error::"));
  assert.equal(errs.length, 1, r.stderr);
  assert.match(errs[0], /No environment found in configuration with name "staging"/);
  const m = spawnSync(process.execPath, ["scripts/staging_preflight.mjs", "--config", join(dir, "missing.toml")], { cwd: API, encoding: "utf8" });
  assert.equal(m.status, 2, m.stderr);
  assert.match(m.stderr, /::error::staging preflight: cannot read the staging config/);
});

test("read-only: a run leaves the checkout byte-identical (git status and tracked file hashes)", () => {
  const git = (...a) => spawnSync("git", a, { cwd: API, encoding: "utf8" }).stdout;
  const before = [git("status", "--porcelain", "--untracked-files=all"), git("ls-files", "-s"), git("diff")].join("\0");
  for (const a of [["--json"], ["--strict"], []]) spawnSync(process.execPath, ["scripts/staging_preflight.mjs", ...a], { cwd: API, encoding: "utf8" });
  const after = [git("status", "--porcelain", "--untracked-files=all"), git("ls-files", "-s"), git("diff")].join("\0");
  assert.equal(after, before);
});
