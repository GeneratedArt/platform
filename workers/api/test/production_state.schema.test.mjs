// REL-609 (GeneratedArt/platform#22): docs/release/production-state.json is
// the table REL-002, REL-608a and REL-611 act on. These checks keep it
// honest: 30 capabilities, dated evidence, no UNVERIFIED cell without a
// reason and an owner, a ledger row for every migration file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { listMigrationFiles, LEDGER_STATUSES } from "../scripts/lib/schema_snapshot.mjs";
import { looksLikeSecret } from "../scripts/prod_state_check.mjs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(pkgDir, "..", "..");
const raw = readFileSync(join(root, "docs", "release", "production-state.json"), "utf8");
const doc = JSON.parse(raw);
const schema = JSON.parse(readFileSync(join(root, "docs", "release", "schemas", "production-state.schema.json"), "utf8"));

const CELL = schema.$defs.cell.enum;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const REQUIRED_CAPABILITIES = [
  "d1", "kv_sessions", "kv_rate_limit", "r2_captures", "images", "workers_ai", "queues", "cron",
  "sentry", "logpush", "uptime", "metric_counters", "internal_stats", "admin_handles", "pinning",
  "mint_factory", "token_treasury", "github_site_repo", "ci", "static_deploy", "preview_deployments",
  "backups", "migrations", "rollback", "secrets", "cors_cookies", "rate_limit_coverage",
  "request_size_limits", "dependency_scanning", "csp_headers",
];

test("top-level fields and enums", () => {
  for (const k of schema.required) assert.ok(k in doc, `missing ${k}`);
  assert.equal(doc.schema_version, 1);
  assert.match(doc.generated_at, ISO);
  for (const k of ["site_deploy_path", "api_deployed_version", "connect_default_live"]) {
    assert.ok(schema.properties[k].enum.includes(doc[k]), `${k}=${doc[k]}`);
    if (doc[k] === "unknown") assert.ok(doc[`${k}_blocked_reason`], `${k} unknown without blocked reason`);
  }
});

test("one row for each of the 30 audit capabilities, each with dated evidence", () => {
  const ids = doc.capabilities.map((r) => r.id);
  assert.deepEqual([...ids].sort(), [...REQUIRED_CAPABILITIES].sort());
  for (const r of doc.capabilities) {
    for (const c of ["exists_in_code", "configured_in_repo", "configured_in_account", "exercised"]) {
      assert.ok(CELL.includes(r[c]), `${r.id}.${c}=${r[c]}`);
      if (r[c] === "UNVERIFIED") {
        assert.ok(r.blocked_reason || r[`${c}_blocked_reason`], `${r.id}.${c} UNVERIFIED without blocked_reason`);
        assert.ok(r.next_owner, `${r.id}.${c} UNVERIFIED without next_owner`);
      }
    }
    assert.ok(r.evidence.length >= 1, r.id);
    for (const e of r.evidence) {
      assert.ok(schema.$defs.evidence.properties.source.enum.includes(e.source), `${r.id} source ${e.source}`);
      assert.ok(e.command && e.result, `${r.id} evidence lacks command or result`);
      assert.match(e.at, ISO, `${r.id} evidence time`);
    }
    // Account and exercised cells marked yes/no/partial need a non-repo observation.
    for (const c of ["configured_in_account", "exercised"]) {
      if (["yes", "partial"].includes(r[c])) assert.ok(r.evidence.some((e) => e.source !== "repo"), `${r.id}.${c}=${r[c]} backed by repository reads only`);
    }
  }
});

test("route finding (d): items d1 to d6 each answered with evidence", () => {
  for (const id of ["d1", "d2", "d3", "d4", "d5", "d6"]) {
    const f = doc.findings_d[id];
    assert.ok(f, id);
    assert.ok(f.question && f.answer, id);
    assert.ok(f.evidence.length >= 1, id);
    if (f.answer === "unknown") assert.ok(f.blocked_reason && f.next_owner, id);
  }
});

test("ledger diff lists every migration file that existed when it was observed, with a status", () => {
  const files = listMigrationFiles(join(pkgDir, "migrations"));
  // The record is dated: a migration added later is simply not in it yet.
  const rows = doc.ledger_diff.rows.map((r) => r.migration);
  assert.ok(rows.length >= 21);
  assert.deepEqual(rows, files.slice(0, rows.length));
  for (const r of doc.ledger_diff.rows) {
    assert.ok(LEDGER_STATUSES.includes(r.status), `${r.migration}: ${r.status}`);
    assert.ok(Array.isArray(r.missing) && Array.isArray(r.differing));
  }
  if (!doc.ledger_diff.observed) assert.ok(doc.ledger_diff.blocked_reason && doc.ledger_diff.next_owner);
});

test("every site origin is listed against ALLOWED_ORIGINS", () => {
  const toml = readFileSync(join(pkgDir, "wrangler.toml"), "utf8");
  const allowed = /ALLOWED_ORIGINS\s*=\s*"([^"]+)"/.exec(toml)[1].split(",");
  for (const o of allowed) assert.ok(doc.origins.some((x) => x.origin === o), `origin ${o} missing`);
  for (const o of doc.origins) {
    assert.equal(o.in_allowed_origins, allowed.includes(o.origin), o.origin);
    if (o.preflight === "not observed") assert.ok(o.blocked_reason, o.origin);
  }
});

test("findings name an owner and an issue; the file holds no value-shaped strings", () => {
  for (const f of doc.findings) assert.ok(f.owner && /^#\d+$/.test(f.issue), f.id);
  assert.equal(looksLikeSecret(raw), false);
});

test("production-state.md is rendered from the JSON", () => {
  const r = spawnSync(process.execPath, [join(pkgDir, "scripts", "render_production_state.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
