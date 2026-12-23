// REL-603 (#96): the perf-budget script fails, naming the page and the
// bundle, when a consumer page grows or loads a wallet bundle or a third
// party; maker bundles fail past the pinned growth. Fixture sites only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/perf_budget.mjs", import.meta.url));

function fixture({ pageHtml, files = {}, budget }) {
  const dir = mkdtempSync(join(tmpdir(), "perf-"));
  const site = join(dir, "_site");
  mkdirSync(join(site, "assets/js"), { recursive: true });
  mkdirSync(join(site, "make"), { recursive: true });
  writeFileSync(join(site, "index.html"), "<!doctype html><title>x</title>");
  writeFileSync(join(site, "make/index.html"), pageHtml);
  for (const [p, b] of Object.entries(files)) writeFileSync(join(site, p), b);
  const budgetPath = join(dir, "budget.json");
  writeFileSync(budgetPath, JSON.stringify(budget));
  const r = spawnSync(process.execPath, [SCRIPT, site], { env: { ...process.env, PERF_BUDGET: budgetPath }, encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}
const consumer = { routes: ["/make/"], script_gzip_max: 153600, style_gzip_max: 40960, third_party_origins_max: 0, forbidden_scripts: ["/assets/js/ga-auth.js"] };
const page = (body) => `<!doctype html><head>${body}</head><body></body>`;

test("within budget passes", () => {
  const r = fixture({ pageHtml: page('<script type="module" src="/assets/js/ga-make.js"></script>'), files: { "assets/js/ga-make.js": "x".repeat(50_000) }, budget: { consumer, maker: { growth_pct: 5, bundles_gzip: {} } } });
  assert.equal(r.code, 0, r.out);
});

test("a consumer bundle 50 KB over the limit fails, naming the page and the bundle", () => {
  // Random bytes do not compress: 200 KB raw is ~200 KB gzip.
  const r = fixture({ pageHtml: page('<script type="module" src="/assets/js/ga-make.js"></script>'), files: { "assets/js/ga-make.js": randomBytes(203_600) }, budget: { consumer, maker: { growth_pct: 5, bundles_gzip: {} } } });
  assert.equal(r.code, 1);
  assert.match(r.out, /\/make\/: scripts \d+ B gzip > 153600 \(\/assets\/js\/ga-make\.js \d+\)/);
});

test("a wallet bundle or a third-party stylesheet on a consumer page fails", () => {
  const r = fixture({
    pageHtml: page('<script type="module" src="/assets/js/ga-auth.js"></script><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" />'),
    files: { "assets/js/ga-auth.js": "x" },
    budget: { consumer, maker: { growth_pct: 5, bundles_gzip: {} } },
  });
  assert.equal(r.code, 1);
  assert.match(r.out, /\/make\/: loads \/assets\/js\/ga-auth\.js/);
  assert.match(r.out, /\/make\/: third-party origins https:\/\/fonts\.googleapis\.com/);
});

test("a page in a consumer section that is not on the route list fails by name; one outside is left alone", () => {
  const maker = { growth_pct: 5, bundles_gzip: {} };
  const missed = fixture({ pageHtml: page(""), budget: { consumer: { ...consumer, routes: [], sections: ["/make/"] }, maker } });
  assert.equal(missed.code, 1);
  assert.match(missed.out, /\/make\/: consumer page not listed in perf-budget\.json/);
  const other = fixture({ pageHtml: page(""), budget: { consumer: { ...consumer, routes: [], sections: ["/pieces/"] }, maker } });
  assert.equal(other.code, 0, other.out);
});

test("a maker bundle that grows past growth_pct fails; one within it passes", () => {
  const bytes = randomBytes(10_000);
  const base = { consumer: { ...consumer, routes: [] }, maker: { growth_pct: 5, bundles_gzip: { "/assets/js/ga-studio.js": 9_000 } } };
  const grew = fixture({ pageHtml: page(""), files: { "assets/js/ga-studio.js": bytes }, budget: base });
  assert.equal(grew.code, 1);
  assert.match(grew.out, /\/assets\/js\/ga-studio\.js: \d+ B gzip > baseline 9000 \+ 5%/);
  const ok = fixture({ pageHtml: page(""), files: { "assets/js/ga-studio.js": bytes }, budget: { ...base, maker: { growth_pct: 5, bundles_gzip: { "/assets/js/ga-studio.js": 10_000 } } } });
  assert.equal(ok.code, 0, ok.out);
});
