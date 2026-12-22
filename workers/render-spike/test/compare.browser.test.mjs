// REL-005 (#29) comparison: the same recipe and style rendered at 900x1200 in
// each browser vs the reference master (3600x4800, Chromium) box-downscaled
// to 900x1200, and synthetic-01 vs synthetic-02 as the must-fail pair.
//   ENGINE_BROWSERS=chromium,firefox,webkit COMPARE_OUT=metrics.json npm run test:compare
// Pass rule (proposed): diff_ratio at 300x400 ≤ same_max for every browser;
// the 01/02 pair ≥ different_min. Unlaunchable browsers are skipped, not passed.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { BROWSERS, THRESHOLDS, launch, loadPlaywright, openRef } from "../../api/test/browser/harness.mjs";

const fx = (id) => JSON.parse(readFileSync(new URL(`../fixtures/recipe.${id}.json`, import.meta.url), "utf8")).recipe;
const STYLES = (process.env.COMPARE_STYLES || "flow,pigment,diffuse,light,geo,type").split(",");
const MASTER = { width: Number(process.env.MASTER_W || 3600), height: Number(process.env.MASTER_H || 4800) };
const T = 12000;
const pw = await loadPlaywright();
const rows = [];

async function shot(browser, recipe, style, size) {
  const { page, close } = await openRef(browser);
  try {
    const r = await page.evaluate((j) => window.__engineRef.render(j), { recipe, style, captureT: T, ...size });
    const d900 = await page.evaluate(() => window.__engineRef.lastDownscaled(900, 1200));
    const d300 = await page.evaluate(([w, h]) => window.__engineRef.lastDownscaled(w, h), [THRESHOLDS.compare_w, THRESHOLDS.compare_h]);
    return { sha: r.sha256_pixels, d900, d300 };
  } finally {
    await close().catch(() => {});
  }
}

const ref = await launch(pw, "chromium");
after(() => ref.browser?.close());
const masters = {};

test("reference masters (Chromium, full size)", { skip: ref.skip }, async () => {
  for (const style of STYLES) masters[style] = await shot(ref.browser, fx("synthetic-01"), style, MASTER);
});

for (const name of BROWSERS) {
  const { browser, skip } = await launch(pw, name);
  after(() => browser?.close());
  test(`[${name}] 900x1200 vs downscaled master within same_max; synthetic-01 vs -02 beyond different_min`, { skip: skip || ref.skip }, async () => {
    const { page, close } = await openRef(ref.browser);
    const fails = [];
    try {
      for (const style of STYLES) {
        const a = await shot(browser, fx("synthetic-01"), style, { width: 900, height: 1200 });
        const b = await shot(browser, fx("synthetic-02"), style, { width: 900, height: 1200 });
        const m = masters[style];
        const at900 = await page.evaluate(([x, y]) => window.__engineRef.compare(x, y, 16), [a.d900, m.d900]);
        const at300 = await page.evaluate(([x, y, c]) => window.__engineRef.compare(x, y, c), [a.d300, m.d300, THRESHOLDS.channel]);
        const pair = await page.evaluate(([x, y, c]) => window.__engineRef.compare(x, y, c), [a.d300, b.d300, THRESHOLDS.channel]);
        rows.push({ browser: `${name} ${browser.version()}`, style, vs_master_900: at900, vs_master_300: at300, pair_01_02_300: pair });
        if (at300.diff_ratio > THRESHOLDS.same_max) fails.push(`${style} vs master ${at300.diff_ratio.toFixed(4)}`);
        if (pair.diff_ratio < THRESHOLDS.different_min) fails.push(`${style} 01/02 only ${pair.diff_ratio.toFixed(4)}`);
      }
    } finally {
      await close().catch(() => {});
    }
    assert.deepEqual(fails, []);
  });
}

after(() => { if (process.env.COMPARE_OUT) writeFileSync(process.env.COMPARE_OUT, JSON.stringify(rows, null, 1)); });
