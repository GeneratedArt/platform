// The third uptime probe must point at a page that exists (REL-604a #41).
// Checks the source page, and the built _site when present (the site job
// builds it before running tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(apiDir, "..", "..");
const toml = readFileSync(join(apiDir, "wrangler.toml"), "utf8");

function prodVar(name) {
  const block = toml.slice(toml.indexOf("[env.production.vars]"));
  const end = block.slice(1).search(/^\[/m);
  const m = new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m").exec(end > 0 ? block.slice(0, end + 1) : block);
  return m ? m[1] : undefined;
}

test("UPTIME_PROJECT_PROBE_URL is a site page that exists", () => {
  const url = prodVar("UPTIME_PROJECT_PROBE_URL");
  assert.ok(url, "UPTIME_PROJECT_PROBE_URL set in [env.production.vars]");
  const u = new URL(url);
  assert.equal(u.hostname, "generatedart.com");
  assert.ok(u.pathname.endsWith("/"), "a directory page");
  const rel = u.pathname.replace(/^\//, "");
  assert.ok(existsSync(join(repo, rel, "index.html")) || existsSync(join(repo, rel.replace(/\/$/, ".md"))), `${u.pathname} has no source page`);
  const built = join(repo, "_site");
  if (existsSync(built)) assert.ok(existsSync(join(built, rel, "index.html")), `${u.pathname} missing from _site`);
});

test("the probe uses /health, not /v1/health", () => {
  const src = readFileSync(join(apiDir, "src", "lib", "uptime.ts"), "utf8");
  assert.match(src, /\$\{base\}\/health`/);
  assert.ok(!src.includes("/v1/health"));
});

test("each environment has its own Analytics Engine dataset", () => {
  const sets = [...toml.matchAll(/^\[\[(env\.(\w+)\.)?analytics_engine_datasets\]\]\s*\nbinding\s*=\s*"ANALYTICS"\s*\ndataset\s*=\s*"([^"]+)"/gm)].map((m) => [m[2] || "dev", m[3]]);
  assert.deepEqual(sets.sort(), [["dev", "ga_events_dev"], ["production", "ga_events"], ["staging", "ga_events_staging"]]);
});
