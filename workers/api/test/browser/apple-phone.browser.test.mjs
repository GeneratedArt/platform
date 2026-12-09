// REL-209b (#75) at phone width in the browser named by GA_BROWSER (chromium, the default, or
// webkit). The real import panel and the real Apple export Worker are mounted in the component
// harness (no S03 shell needed, so this also runs on #203's own base). Touch, isMobile, phone
// limits. Every archive is synthetic, written at test time and deleted after; sizes and timings
// are printed as one "APPLE-PHONE-RUN" line (and written to APPLE_RUN_OUT when set) so a run can
// be recorded. This is CI WebKit, not Safari on an iPhone: the physical-device run for gate G4
// stays a manual item on #75.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, "..", "..");
const repo = resolve(api, "..", "..");
const BROWSER = process.env.GA_BROWSER ?? "chromium";
let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch { /* skipped below */ }
const G = await import(join(repo, "scripts/fixtures/apple-export-fixture.mjs"));
const MB = 1024 * 1024;
const BIG_MB = Number(process.env.APPLE_PHONE_BIG_MB ?? 120);

const run = { browser: BROWSER, version: null, fixtures: {}, timings: {} };
const bundle = async (entry, format) => (await build({ entryPoints: [entry], bundle: true, format, target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;

if (!playwright) {
  test("apple phone", { skip: "playwright not installed" }, () => {});
} else {
  let server, base, browser, dir;
  const files = {};
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "ga-apple-phone-"));
    files.small = (await G.writeAppleFixture(join(dir, "export.zip"), { records: 3000 })).path;
    files.other = (await G.writeAppleFixture(join(dir, "export-2.zip"), { records: 1500, seed: 7 })).path;
    files.big = (await G.writeAppleFixture(join(dir, "export-big.zip"), { xmlBytes: BIG_MB * MB, store: true })).path;
    const whole = readFileSync(files.small);
    writeFileSync((files.cut = join(dir, "export-cut.zip")), whole.subarray(0, Math.floor(whole.length * 0.6)));
    for (const [k, p] of Object.entries(files)) run.fixtures[k] = statSync(p).size;

    const routes = {
      "/h.js": ["text/javascript", await bundle(join(here, "harness.ts"), "iife")],
      "/w.js": ["text/javascript", await bundle(join(api, "client/import/worker.ts"), "iife")],
      "/assets/js/ga-apple-worker.js": ["text/javascript", await bundle(join(api, "client/import/apple/worker.ts"), "iife")],
      "/ui.css": ["text/css", readFileSync(join(repo, "assets/css/ga-ui.css"), "utf8")],
      "/picker.css": ["text/css", readFileSync(join(repo, "assets/css/ga-window-picker.css"), "utf8")],
      "/": ["text/html", `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui.css"><link rel="stylesheet" href="/picker.css"></head><body class="ga-page"><main class="ga-wrap"><div id="import"></div><div id="picker"></div></main><script src="/h.js"></script></body></html>`],
    };
    server = createServer((req, res) => {
      const f = routes[new URL(req.url, "http://x").pathname];
      if (!f || req.method !== "GET") { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": f[0], "cache-control": "no-store" });
      res.end(f[1]);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await playwright[BROWSER].launch();
    run.version = browser.version();
  });
  after(async () => {
    await browser?.close();
    server?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    const line = JSON.stringify(run);
    console.log(`APPLE-PHONE-RUN ${line}`);
    if (process.env.APPLE_RUN_OUT) writeFileSync(process.env.APPLE_RUN_OUT, line + "\n");
  });

  /** The harness at a phone width, touch; the panel is mounted with phone limits. */
  async function open(width = 320) {
    const ctx = await browser.newContext({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const off = [];
    // WebKit reports the page's own in-memory blob: URLs (File/Blob reads) as requests; Chromium does not.
    // A blob: URL of this origin never leaves the browser, so only those are allowed besides the harness.
    page.on("request", (r) => { const u = r.url(); if (!u.startsWith(base) && !u.startsWith(`blob:${base}/`)) off.push(u); });
    await page.goto(base + "/");
    await page.evaluate(() => {
      window.series = null;
      window.showPicker = (series, line) => {
        const { candidates, dropped } = GA.segmentWindows(series);
        return GA.mountPicker(document.getElementById("picker"), { source_class: "import", source_line: line, candidates, status: "ok", dropped_runs: dropped }, { series, locale: "en-GB", deviceZone: "Europe/Zurich", statusDelayMs: 50, emit: () => {}, onContinue: () => {} });
      };
      window.client = new GA.ImportClient("/w.js");
      window.panel = GA.mountImportPanel(document.getElementById("import"), { client: window.client, phone: true, deviceZone: "Europe/Zurich", onSeries: (s, line) => { window.series = s; window.showPicker(s, line); } });
    });
    return { ctx, page, off };
  }
  const choose = (page, p) => page.locator("#import input[type=file]").setInputFiles(p);
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const marker = (page) => page.evaluate(() => sessionStorage.getItem("ga.apple.inflight"));
  const reading = (page) => page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector(".gk-import-pct")?.textContent ?? ""), null, { timeout: 120_000 });
  /** Everything the page could have kept: storage, IndexedDB, Cache Storage, the series, the DOM. */
  const kept = (page) => page.evaluate(async () => ({
    session: Object.keys(sessionStorage),
    local: Object.keys(localStorage),
    idb: indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [],
    caches: self.caches ? await caches.keys() : [],
    series: window.series !== null,
    windowsInDom: document.querySelectorAll("[data-apple-windows], [data-picker-heading]").length,
    labelsInText: /(Night|Workout)( \([a-z ]+\))? · /.test(document.body.innerText),
  }));
  const nothingKept = { session: [], local: [], idb: [], caches: [], series: false, windowsInDom: 0, labelsInText: false };

  for (const width of [390, 320]) {
    test(`[${BROWSER} ${width}px] index, read one window, change it, read another; no overflow; nothing requested off the page`, async () => {
      const { ctx, page, off } = await open(width);
      const t0 = Date.now();
      await choose(page, files.small);
      const list = page.locator("[data-apple-windows]");
      await list.waitFor({ timeout: 60_000 });
      run.timings[`index_small_${width}_ms`] = Date.now() - t0;
      assert.equal(await overflow(page), 0, "window list");
      const t1 = Date.now();
      await list.getByRole("button", { name: "Read this one" }).click();
      await page.locator("#picker [data-picker-heading]").waitFor({ timeout: 60_000 });
      run.timings[`read_window_${width}_ms`] = Date.now() - t1;
      assert.ok(await page.evaluate(() => window.series !== null));
      await page.locator("[data-apple-change]").click();
      await list.waitFor();
      const n = await list.locator("input[type=radio]").count();
      await list.locator("input[type=radio]").nth(n - 1).check();
      await list.getByRole("button", { name: "Read this one" }).click();
      await page.locator("#picker [data-picker-heading]").waitFor();
      assert.equal(await overflow(page), 0, "picker");
      assert.deepEqual(off, []);
      await ctx.close();
    });
  }

  test(`[${BROWSER} 320px] accessible progress: a named progress bar that advances, a polite status, a 44 px Cancel reached by keyboard`, async () => {
    const { ctx, page } = await open(320);
    await choose(page, files.big);
    await reading(page);
    const bar = page.getByRole("progressbar", { name: "Reading the file" });
    assert.equal(await bar.count(), 1);
    const v1 = Number(await bar.evaluate((b) => b.value));
    await page.waitForFunction((v) => Number(document.querySelector(".gk-import-progress progress")?.value ?? 0) > v, v1, { timeout: 60_000 });
    const status = page.locator("#import [role=status][aria-live=polite]");
    await page.waitForFunction(() => /Reading the file: \d+%/.test(document.querySelector("#import [role=status]")?.textContent ?? ""), null, { timeout: 10_000 });
    assert.equal(await status.count(), 1);
    const cancel = page.getByRole("button", { name: "Cancel" });
    const box = await cancel.boundingBox();
    assert.ok(box.height >= 44, `Cancel is ${box.height} px tall`);
    await cancel.focus();
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-import-cancel")), true);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => /Import cancelled/.test(document.querySelector("#import [role=status]")?.textContent ?? ""));
    assert.equal(await page.evaluate(() => document.activeElement?.matches("#import input[type=file]")), true, "focus returns to the file input");
    await ctx.close();
  });

  test(`[${BROWSER} 320px] cancel mid-index: stops within a second, keeps nothing, and the same export then reads; cancel during a window read returns to the list`, async () => {
    const { ctx, page } = await open(320);
    await choose(page, files.big);
    await reading(page);
    assert.equal(await marker(page), "1", "marker set while reading");
    const t0 = Date.now();
    await page.locator("[data-import-cancel]").click();
    await page.waitForFunction(() => /Import cancelled/.test(document.querySelector("#import [role=status]")?.textContent ?? ""));
    run.timings.cancel_ms = Date.now() - t0;
    assert.ok(run.timings.cancel_ms < 1000, `cancel took ${run.timings.cancel_ms} ms`);
    const pctAfter = await page.locator(".gk-import-pct").count();
    await page.waitForTimeout(1500);
    assert.equal(pctAfter + (await page.locator(".gk-import-pct").count()), 0, "no progress is shown or updated after the cancel");
    assert.deepEqual(await kept(page), nothingKept, "nothing is kept after the cancel");

    // Return: the same export, chosen again, is indexed by a fresh worker.
    const t1 = Date.now();
    await choose(page, files.big);
    await page.locator("[data-apple-windows]").waitFor({ timeout: 300_000 });
    run.timings.index_big_ms = Date.now() - t1;
    // A cancel during a window read goes back to the list (the export stays indexed) and keeps no series.
    await page.locator("[data-apple-windows]").getByRole("button", { name: "Read this one" }).click();
    await page.locator("[data-import-cancel]").waitFor();
    const t2 = Date.now();
    const readDone = await page.locator("#picker [data-picker-heading]").count();
    if (readDone === 0) {
      await page.locator("[data-import-cancel]").click();
      await page.locator("[data-apple-windows]").waitFor();
      run.timings.cancel_read_ms = Date.now() - t2;
      assert.equal(await page.evaluate(() => window.series), null, "no series after a cancelled read");
      assert.equal(await page.locator("[data-apple-windows] input:checked").count(), 1, "the chosen window is still selected");
    } else {
      run.timings.cancel_read_ms = "read finished first";
    }
    assert.equal(await marker(page), null);
    await ctx.close();
  });

  test(`[${BROWSER} 320px] retry another file: a cut-off archive shows the unreadable alert with focus; a different export then reads to the picker`, async () => {
    const { ctx, page } = await open(320);
    await choose(page, files.cut);
    await page.locator("#import [data-apple-error]").waitFor({ timeout: 60_000 });
    assert.equal(await page.locator("#import [data-apple-error]").getAttribute("data-apple-error"), "unreadable");
    assert.equal(await page.locator("#import [role=alert]").count(), 1);
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-import-heading")), true, "focus on the heading");
    assert.deepEqual(await kept(page), nothingKept, "nothing kept after the failure");
    await choose(page, files.other);
    await page.locator("[data-apple-windows]").waitFor({ timeout: 60_000 });
    assert.equal(await page.locator("#import [data-apple-error]").count(), 0, "the alert is gone");
    await page.locator("[data-apple-windows]").getByRole("button", { name: "Read this one" }).click();
    await page.locator("#picker [data-picker-heading]").waitFor();
    assert.equal(await overflow(page), 0);
    await ctx.close();
  });

  test(`[${BROWSER} 320px] recovery: a reload mid-parse gives the low-memory fallback once, then the next choice reads`, async () => {
    const { ctx, page } = await open(320);
    await choose(page, files.big);
    await reading(page);
    await page.reload();
    assert.equal(await marker(page), "1", "the marker survived the reload");
    await page.evaluate(() => {
      window.series = null;
      window.client = new GA.ImportClient("/w.js");
      window.panel = GA.mountImportPanel(document.getElementById("import"), { client: window.client, phone: true, deviceZone: "Europe/Zurich", onSeries: (s) => { window.series = s; } });
    });
    await choose(page, files.small);
    await page.locator("#import [data-apple-error]").waitFor();
    assert.equal(await page.locator("#import [data-apple-error]").getAttribute("data-apple-error"), "applelarge");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-import-heading")), true);
    const t0 = Date.now();
    await choose(page, files.small);
    await page.locator("[data-apple-windows]").waitFor({ timeout: 60_000 });
    run.timings.recovery_index_ms = Date.now() - t0;
    assert.equal(await marker(page), null, "the fallback was used once; the marker is gone after a clean read");
    await ctx.close();
  });
}
