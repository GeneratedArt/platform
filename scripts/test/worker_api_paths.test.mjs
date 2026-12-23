// REL-003 (GeneratedArt/platform#24): the Worker API workflow runs for every
// file its jobs consume, the same way on pull requests and on main.
// Matching follows GitHub's path filters: `*` stops at `/`, `**` does not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const yml = readFileSync(resolve(root, ".github/workflows/worker-api.yml"), "utf8");

// The two `paths:` lists under `on:` (no YAML dependency in scripts/).
function pathLists(text) {
  const on = text.slice(text.indexOf("\non:\n"), text.indexOf("\nconcurrency:"));
  const lists = {};
  let event = null, inPaths = false;
  for (const line of on.split("\n")) {
    const ev = line.match(/^  (pull_request|push|merge_group):/);
    if (ev) { event = ev[1]; inPaths = false; continue; }
    if (/^    paths:\s*$/.test(line)) { inPaths = true; lists[event] = []; continue; }
    if (/^    \S/.test(line)) { inPaths = false; continue; }
    const item = line.match(/^      - "([^"]+)"/);
    if (inPaths && item) lists[event].push(item[1]);
  }
  return lists;
}
const toRegex = (glob) =>
  new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*") + "$");
const triggers = (list, file) => list.some((g) => toRegex(g).test(file));

const lists = pathLists(yml);

test("pull_request and push (main) watch the same paths", () => {
  assert.ok(lists.pull_request?.length > 0, "no pull_request paths parsed");
  assert.deepEqual(lists.push, lists.pull_request);
});

const cases = [
  ["worker-only", "workers/api/src/index.ts", true],
  ["tests lockfile only", "tests/package-lock.json", true],
  ["tests package.json only", "tests/package.json", true],
  ["shared layout only", "_layouts/default.html", true],
  ["shared include", "_includes/header.html", true],
  ["site config", "_config.yml", true],
  ["site data", "_data/nav.yml", true],
  ["Gemfile.lock", "Gemfile.lock", true],
  ["checkout page only", "checkout/index.html", true],
  ["cart page only", "cart/index.html", true],
  ["checkout bundle", "assets/js/ga-checkout.js", true],
  ["order status bundle", "assets/js/ga-order-status.js", true],
  ["Slice A spec", "tests/e2e/slice-a/buyer.test.mjs", true],
  ["shared e2e harness", "tests/e2e/lib/harness.mjs", true],
  ["admin page", "admin/orders/index.html", true],
  ["shared browser installer", ".github/scripts/playwright-install.sh", true],
  ["proof page", "pieces/proof/index.html", true],
  ["unrelated journal post", "journal/2026-12-10-notes.md", false],
  ["unrelated site test", "tests/e2e/csp.test.mjs", false],
  ["unrelated script", "scripts/build_sitemap.mjs", false],
];
for (const [name, file, want] of cases) {
  test(`${want ? "runs" : "does not run"} for ${name} (${file})`, () => {
    for (const ev of ["pull_request", "push"]) assert.equal(triggers(lists[ev], file), want, `${ev}: ${file}`);
  });
}

test("glob semantics: * stops at a slash, ** does not", () => {
  assert.ok(triggers(["scripts/check_*.mjs"], "scripts/check_claims.mjs"));
  assert.ok(!triggers(["scripts/check_*.mjs"], "scripts/check_x/y.mjs"));
  assert.ok(triggers(["checkout/**"], "checkout/return/index.html"));
});
