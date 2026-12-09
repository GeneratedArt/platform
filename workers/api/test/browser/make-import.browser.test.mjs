// REL-206 (#50) / REL-208 (#51) on the mounted /make/ (S03's REL-106 shell, #201): the import panel
// and picker as the shipped page mounts them, at 320 px with touch. Served from the Jekyll build
// (`npm run build:make && npm run build:import-worker`, then `bundle exec jekyll build`); every other
// origin is refused, so the test also shows the import needs no request. Skips when the build has
// no import mount (before #201 lands). Synthetic data only, generated here.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(here, "..", "..", "..", "..", "_site");
const MAKE = join(SITE, "make/index.html");
const mounted = existsSync(MAKE) && readFileSync(MAKE, "utf8").includes("data-import-host");
let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch { /* skipped below */ }
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".map": "application/json" };
const SENTINEL = { value: "173.31", file: "SENTINEL-FILE-NAME.csv", column: "SENTINEL_COLUMN" };

const csv = (n, { column = "hr", start = Date.UTC(2026, 0, 1), every = 30, offset = "+01:00", sentinelAt = -1 } = {}) =>
  `timestamp,${column}\n` + Array.from({ length: n }, (_, i) => {
    const d = new Date(start + i * every * 1000);
    const iso = d.toISOString().slice(0, 19) + offset;
    return `${iso},${i === sentinelAt ? SENTINEL.value : 60 + 8 * Math.sin(i / 40) + (i % 5)}`;
  }).join("\n");

if (!playwright) {
  test("make-import e2e", { skip: "playwright not installed" }, () => {});
} else if (!mounted) {
  test("make-import e2e", { skip: "_site/make/ has no import mount yet (S03 #201): build make, the import worker and the site first" }, () => {});
} else {
  let server, base, browser;
  before(async () => {
    server = createServer((req, res) => {
      let f = join(SITE, decodeURIComponent(new URL(req.url, "http://x").pathname));
      if (!f.startsWith(SITE)) { res.writeHead(403); res.end(); return; }
      if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
      if (!existsSync(f)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(readFileSync(f));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await playwright.chromium.launch();
  });
  after(async () => { await browser?.close(); server?.close(); });

  /** /make/ at 320 px, touch, phone; only the page's own origin answers. */
  async function open() {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    const off = [];
    await ctx.route("**/*", (route) => {
      const u = route.request().url();
      if (u.startsWith(base)) return route.continue();
      off.push({ url: u, body: route.request().postData() ?? "" });
      return route.abort();
    });
    const page = await ctx.newPage();
    await page.goto(base + "/make/");
    await page.locator('button[data-path="import"]').click();
    await page.locator("[data-import-host] input[type=file]").waitFor({ state: "attached" });
    return { ctx, page, off };
  }
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const smallTargets = (page, scope) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} button, ${sel} input[type=radio], ${sel} label.ga-btn, ${sel} a.ga-btn`)]
    .filter((e) => e.offsetParent !== null)
    .map((e) => { const r = (e.matches("input[type=radio]") ? (e.closest("label") ?? e) : e).getBoundingClientRect(); return { t: (e.textContent || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 40), h: Math.round(r.height) }; })
    .filter((x) => x.h < 44), scope);
  const pick = (page, name, text) => page.locator("[data-import-host] input[type=file]").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });

  test("320 px, touch: the phone limits are stated before a file is chosen; a CSV reads in the worker; the shell's picker continues to step 2; no sideways scroll, 44 px targets, no request", async () => {
    const { ctx, page, off } = await open();
    assert.match(await page.locator("[data-import-host]").innerText(), /on this phone/, "the phone limit is stated before a file is chosen");
    assert.equal(await overflow(page), 0, "import panel");
    assert.deepEqual(await smallTargets(page, "[data-import-host]"), []);
    await pick(page, SENTINEL.file, csv(900, { column: SENTINEL.column, sentinelAt: 7 }));
    const picker = page.locator("[data-picker-host]");
    await picker.locator("[data-picker-heading]").waitFor();
    assert.equal(await overflow(page), 0, "picker");
    assert.deepEqual(await smallTargets(page, "[data-picker-host]"), []);
    await picker.locator("input[type=radio]").first().check();
    await picker.getByRole("button", { name: "Make the artwork" }).click();
    await page.locator('[data-step="2"]').waitFor({ state: "visible" });
    assert.equal(await overflow(page), 0, "step 2");
    const leaked = off.filter((r) => [SENTINEL.value, SENTINEL.file, SENTINEL.column].some((s) => r.url.includes(s) || r.body.includes(s)));
    assert.deepEqual(leaked, [], "no value, file name or column name leaves the page");
    await ctx.close();
  });

  test("320 px: Cancel during a long read stops within a second and the panel takes the next file", async () => {
    const { ctx, page } = await open();
    // About 11 MB of synthetic rows: under the phone's 20 MB CSV limit, long enough to cancel mid-read.
    const big = csv(330_000);
    assert.ok(big.length < 20 * 1024 * 1024, "stays under the phone limit");
    await pick(page, "big.csv", big);
    await page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector(".gk-import-pct")?.textContent ?? ""), null, { timeout: 30_000 });
    const t0 = Date.now();
    await page.locator("[data-import-cancel]").click();
    await page.waitForFunction(() => /Import cancelled/.test(document.querySelector(".gk-import-status")?.textContent ?? ""));
    assert.ok(Date.now() - t0 < 1000, `cancel took ${Date.now() - t0} ms`);
    assert.equal(await page.locator(".gk-import-progress").count(), 0);
    assert.equal(await overflow(page), 0);
    await pick(page, "small.csv", csv(400));
    await page.locator("[data-picker-host] [data-picker-heading]").waitFor();
    await ctx.close();
  });

  test("320 px: a truncated GPX is refused as unreadable with one alert and focus on the panel heading; nothing reaches the picker", async () => {
    const { ctx, page } = await open();
    const pts = Array.from({ length: 50 }, (_, i) => `<trkpt lat="0" lon="0"><time>2026-01-01T00:${String(i).padStart(2, "0")}:00Z</time><extensions><hr>${60 + (i % 5)}</hr></extensions></trkpt>`).join("");
    const gpx = `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>${pts}`; // cut before the closing tags
    await page.locator("[data-import-host] input[type=file]").setInputFiles({ name: "cut.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(gpx) });
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByRole("alert").count(), 1);
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-import-heading")), true);
    assert.equal(await page.locator("[data-picker-host] [data-picker-heading]").count(), 0);
    assert.equal(await overflow(page), 0);
    await ctx.close();
  });
}
