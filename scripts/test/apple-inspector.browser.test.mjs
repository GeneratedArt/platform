// REL-209a (#30) browser acceptance for the offline inspector, in Chromium via Playwright.
// Skips (with a message) when the playwright package is not installed.
//
// Large-file run: APPLE_INSPECTOR_XML_MB=1536 node --test scripts/test/apple-inspector.browser.test.mjs
// (default 96 MB uncompressed export.xml so CI stays fast). The archive is generated in a temp
// directory at test time and deleted afterwards; it is never committed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SENTINELS, writeAppleFixture } from "../fixtures/apple-export-fixture.mjs";
import { lintStructureReport } from "../lib/apple-structure.mjs";

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require("playwright")); } catch { /* not installed */ }
const skip = chromium ? false : "playwright is not installed";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pageUrl = pathToFileURL(join(root, "tools/apple-export-inspector/index.html")).href;
const tmp = mkdtempSync(join(tmpdir(), "ga-apple-browser-"));
const XML_MB = Number(process.env.APPLE_INSPECTOR_XML_MB || 96);
const HEAP_LIMIT_MB = Number(process.env.APPLE_INSPECTOR_HEAP_MB || 192);
let browser;
const small = join(tmp, "small.zip");
const large = join(tmp, "large.zip");

before(async () => {
  if (skip) return;
  browser = await chromium.launch();
  await writeAppleFixture(small, { records: 3000 });
  await writeAppleFixture(large, { xmlBytes: XML_MB * 1048576, level: 1 });
});
after(async () => {
  await browser?.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function open({ offline = false } = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const requests = [];
  page.on("request", (r) => { if (r.url() !== pageUrl) requests.push(r.url()); });
  await page.goto(pageUrl);
  if (offline) await context.setOffline(true);
  return { context, page, requests };
}

test("browser: report has no sentinels, digit masks only, bands only; zero network requests while offline", { skip }, async () => {
  const { context, page, requests } = await open({ offline: true });
  await page.setInputFiles("#file", small);
  await page.click("#start");
  await page.waitForSelector("#out:not([hidden])");
  const text = await page.textContent("#report");
  const report = JSON.parse(text);
  for (const v of Object.values(SENTINELS)) assert.ok(!text.includes(v), `sentinel ${v} leaked`);
  assert.deepEqual(report.main_xml.time_format_masks, ["9999-99-99 99:99:99 +9999"]);
  assert.equal(report.run.completed, true);
  assert.deepEqual(lintStructureReport(report), []);
  assert.deepEqual(requests, []);
  // Focus moves to the report heading.
  assert.equal(await page.evaluate(() => document.activeElement?.id), "out-h");
  await context.close();
});

test("browser: CSP blocks a connection attempt from the page", { skip }, async () => {
  const { context, page } = await open();
  const blocked = await page.evaluate(async () => {
    try { await fetch("https://example.com/"); return false; } catch { return true; }
  });
  assert.equal(blocked, true);
  await context.close();
});

test(`browser: ${XML_MB} MB export.xml completes with heap under ${HEAP_LIMIT_MB} MB, offline`, { skip, timeout: 30 * 60 * 1000 }, async () => {
  const { context, page, requests } = await open({ offline: true });
  const cdp = await context.newCDPSession(page);
  let maxHeap = 0;
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      try { const h = await cdp.send("Runtime.getHeapUsage"); maxHeap = Math.max(maxHeap, h.usedSize); } catch { /* page busy */ }
      await new Promise((r) => setTimeout(r, 200));
    }
  })();
  await page.setInputFiles("#file", large);
  await page.click("#start");
  await page.waitForSelector("#out:not([hidden])", { timeout: 30 * 60 * 1000 });
  sampling = false;
  await sampler;
  const report = JSON.parse(await page.textContent("#report"));
  assert.equal(report.run.completed, true, JSON.stringify(report.run));
  assert.deepEqual(lintStructureReport(report), []);
  assert.deepEqual(requests, []);
  const mb = maxHeap / 1048576;
  console.log(`# max JS heap ${mb.toFixed(1)} MB for ${XML_MB} MB export.xml (${report.main_xml.uncompressed_size_band})`);
  assert.ok(mb < HEAP_LIMIT_MB, `heap ${mb.toFixed(1)} MB over ${HEAP_LIMIT_MB} MB`);
  await context.close();
});

test("browser: Cancel stops processing within one second and returns focus to the file control", { skip, timeout: 10 * 60 * 1000 }, async () => {
  const { context, page } = await open({ offline: true });
  await page.setInputFiles("#file", large);
  await page.click("#start");
  await page.waitForFunction(() => document.getElementById("progress").value > 0.05, null, { timeout: 120000 });
  const t0 = Date.now();
  await page.click("#cancel");
  await page.waitForSelector("#cancel", { state: "hidden", timeout: 1000 });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed <= 1000, `cancel took ${elapsed} ms`);
  assert.match(await page.textContent("#alert"), /Cancelled/);
  assert.equal(await page.isHidden("#out"), true);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "file");
  await context.close();
});
