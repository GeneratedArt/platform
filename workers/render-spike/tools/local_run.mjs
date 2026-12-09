#!/usr/bin/env node
// REL-005 (#29) local runner: N consecutive full-size renders of one
// synthetic recipe in a local Playwright browser, each in a fresh page,
// with timing, file and pixel hashes, browser version, and optional
// parallelism. This is the local stand-in for the Browser Run test on
// staging; it does not touch any network service.
//
//   node tools/local_run.mjs [--n 20] [--recipe synthetic-01] [--style flow]
//        [--width 3600 --height 4800] [--t 12000] [--parallel 1]
//        [--browser chromium] [--out DIR] [--keep-png]
//
// Writes DIR/report.json (one row per render plus a summary).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { launch, loadPlaywright, openRef } from "../../api/test/browser/harness.mjs";
import { pixelSha256 } from "./png_master.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const n = Number(arg("n", 20)), recipeId = arg("recipe", "synthetic-01"), style = arg("style", "flow");
const width = Number(arg("width", 3600)), height = Number(arg("height", 4800)), captureT = Number(arg("t", 12000));
const parallel = Number(arg("parallel", 1)), browserName = arg("browser", "chromium");
const out = arg("out", join(process.cwd(), "out", `local-${browserName}-${style}-${width}x${height}-p${parallel}`));
const keepPng = process.argv.includes("--keep-png");
mkdirSync(out, { recursive: true });

const fixture = JSON.parse(readFileSync(new URL(`../fixtures/recipe.${recipeId}.json`, import.meta.url), "utf8"));
const pw = await loadPlaywright();
const { browser, skip } = await launch(pw, browserName);
if (skip) { console.error(skip); process.exit(3); }
const browser_version = `${browserName} ${browser.version()}`;

async function one(i) {
  const row = { n: i + 1, recipe_id: recipeId, style, width, height, capture_t_ms: captureT, browser_version };
  const t0 = Date.now();
  let close;
  try {
    const ref = await openRef(browser); close = ref.close;
    const r = await ref.page.evaluate((j) => window.__engineRef.render(j), { recipe: fixture.recipe, style, captureT, width, height });
    const png = await ref.page.evaluate(() => window.__engineRef.lastPng({ withBytes: true }));
    const bytes = Buffer.from(png.png_b64, "base64");
    Object.assign(row, {
      ms_render: Math.round(r.ms_render), ms_wall: Date.now() - t0, bytes: bytes.length,
      sha256_file: createHash("sha256").update(bytes).digest("hex"),
      sha256_pixels: r.sha256_pixels,
      sha256_pixels_decoded: pixelSha256(bytes),
      engine_version: r.engine_version, close_reason: null,
    });
    if (row.sha256_file !== png.sha256_file) row.note = "file hash differs between page and runner";
    if (keepPng) writeFileSync(join(out, `${i + 1}.png`), bytes);
  } catch (e) {
    Object.assign(row, { ms_wall: Date.now() - t0, close_reason: String(e.message).split("\n")[0] });
  } finally { await close?.(); }
  console.error(`#${row.n} ${row.close_reason ?? row.sha256_pixels.slice(0, 12)} ${row.ms_wall} ms`);
  return row;
}

const rows = [];
const started = Date.now();
for (let i = 0; i < n; i += parallel) {
  const batch = [];
  for (let k = i; k < Math.min(n, i + parallel); k++) batch.push(one(k));
  rows.push(...(await Promise.all(batch)));
}
await browser.close();

const ok = rows.filter((r) => !r.close_reason);
const times = ok.map((r) => r.ms_wall).sort((a, b) => a - b);
const q = (p) => times.length ? times[Math.min(times.length - 1, Math.ceil(p * times.length) - 1)] : null;
const summary = {
  renders: n, ok: ok.length, failed: n - ok.length, parallel,
  distinct_pixel_hashes: new Set(ok.map((r) => r.sha256_pixels)).size,
  distinct_file_hashes: new Set(ok.map((r) => r.sha256_file)).size,
  decoded_matches_page: ok.every((r) => r.sha256_pixels === r.sha256_pixels_decoded),
  ms_median: q(0.5), ms_p95: q(0.95), ms_total: Date.now() - started,
  bytes_median: ok.length ? ok.map((r) => r.bytes).sort((a, b) => a - b)[Math.floor(ok.length / 2)] : null,
  browser_version, synthetic: true,
};
writeFileSync(join(out, "report.json"), JSON.stringify({ summary, rows }, null, 2) + "\n");
console.log(JSON.stringify(summary));
