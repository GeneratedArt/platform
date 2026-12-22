// REL-209b (#75) × REL-208 (#51) on the mounted /make/ (S03's REL-106 shell, #201): a Health app
// export chosen in the import panel is indexed and read in the Apple Worker (#203), and the
// chosen window goes through the shell's REL-206 picker (#199) to step 2. 320 px, touch, phone.
//
// Served from the Jekyll build (`npm run build:make && npm run build:import-worker &&
// npm run build:apple-worker`, then `bundle exec jekyll build`); every other origin is refused,
// so the tests also show that nothing is requested. Skips without the import mount (before #201).
// Every archive is synthetic, written here by scripts/fixtures/apple-export-fixture.mjs, and
// deleted afterwards; none is committed.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, ftruncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "..", "..", "..", "..");
const SITE = join(REPO, "_site");
const MAKE = join(SITE, "make/index.html");
const mounted = existsSync(MAKE) && readFileSync(MAKE, "utf8").includes("data-import-host") && existsSync(join(SITE, "assets/js/ga-apple-worker.js"));
let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch { /* skipped below */ }
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".map": "application/json" };
const G = await import(join(REPO, "scripts/fixtures/apple-export-fixture.mjs"));
const GB = 1024 ** 3;

if (!playwright) {
  test("apple-import e2e", { skip: "playwright not installed" }, () => {});
} else if (!mounted) {
  test("apple-import e2e", { skip: "_site/make/ has no import mount (S03 #201) or no ga-apple-worker.js: build make, both workers and the site first" }, () => {});
} else {
  let server, base, browser, dir;
  const files = {};
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "ga-apple-e2e-"));
    files.small = (await G.writeAppleFixture(join(dir, "export.zip"), { records: 3000 })).path;
    // About 120 MB of export.xml, stored: long enough to cancel and to reload mid-read.
    files.big = (await G.writeAppleFixture(join(dir, "export-big.zip"), { xmlBytes: 120 * 1024 * 1024, store: true })).path;
    // Cut-off archive: the end records (central directory) are missing.
    const whole = readFileSync(files.small);
    writeFileSync((files.cut = join(dir, "export-cut.zip")), whole.subarray(0, Math.floor(whole.length * 0.6)));
    // A Health export with no heart rate and no sleep.
    files.empty = (await G.writeZip(join(dir, "export-empty.zip"), [
      { name: "apple_health_export/", dir: true },
      { name: "apple_health_export/export.xml", data: `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_GB">\n <ExportDate value="2031-01-01 08:00:00 +0000"/>\n <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Synthetic" unit="count" value="12" startDate="2031-01-01 07:00:00 +0000" endDate="2031-01-01 07:01:00 +0000"/>\n</HealthData>\n` },
    ])).path;
    // An archive that is not a Health export at all.
    files.other = (await G.writeZip(join(dir, "photos.zip"), [{ name: "notes.txt", data: "synthetic" }])).path;
    // Over the phone limit (2 GB): a sparse file, so the disk holds almost nothing.
    const fd = openSync((files.huge = join(dir, "export-huge.zip")), "w");
    ftruncateSync(fd, 2 * GB + 64 * 1024 * 1024);
    closeSync(fd);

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
  after(async () => { await browser?.close(); server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  /** /make/ at 320 px, touch; only the page's own origin answers. Requests off it are recorded. */
  async function open() {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    const off = [];
    const own = [];
    await ctx.route("**/*", (route) => {
      const r = route.request();
      const u = r.url();
      if (u.startsWith(base)) { own.push({ method: r.method(), url: u, body: r.postData() ?? "" }); return route.continue(); }
      off.push({ url: u, body: r.postData() ?? "" });
      return route.abort();
    });
    const page = await ctx.newPage();
    await page.goto(base + "/make/");
    await importCard(page);
    return { ctx, page, off, own };
  }
  const importCard = async (page) => {
    await page.locator('button[data-path="import"]').click();
    await page.locator("[data-import-host] input[type=file]").waitFor({ state: "attached" });
  };
  const choose = (page, path) => page.locator("[data-import-host] input[type=file]").setInputFiles(path);
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const alertKind = (page) => page.locator("[data-import-host] [data-apple-error]").getAttribute("data-apple-error");
  const marker = (page) => page.evaluate(() => sessionStorage.getItem("ga.apple.inflight"));
  const sentinelsIn = (s) => [G.SENTINELS.source, G.SENTINELS.device, G.SENTINELS.freeText].filter((x) => s.includes(x));

  test("export.zip at 320 px: windows listed by boundaries only; one read in the worker reaches step 2; changing the window re-reads without re-indexing; nothing leaves the page", async () => {
    const { ctx, page, off, own } = await open();
    assert.match(await page.locator("[data-import-host]").innerText(), /\.zip/, "the archive is listed as accepted");
    await choose(page, files.small);
    const list = page.locator("[data-apple-windows]");
    await list.waitFor();
    const labels = await list.locator("label").allInnerTexts();
    assert.ok(labels.length >= 2, "nights and workouts listed");
    for (const l of labels) assert.match(l, /^(Night|Workout( \([a-z ]+\))?) · .+ · \d\d:\d\d–\d\d:\d\d · \d+ (h \d+ )?min$/, `boundaries only: ${l}`);
    assert.equal(await overflow(page), 0, "window list");
    assert.equal(await marker(page), null, "no marker once indexed");

    // First choice: the newest (pre-selected) → picker → step 2.
    await list.getByRole("button", { name: "Read this one" }).click();
    const picker = page.locator("[data-picker-host]");
    await picker.locator("[data-picker-heading]").waitFor();
    const firstSource = await picker.innerText();
    assert.equal(await overflow(page), 0, "picker");

    // Change: back to the list (no second index) and read another window.
    const workersBefore = own.filter((r) => r.url.endsWith("/ga-apple-worker.js")).length;
    await page.locator("[data-apple-change]").click();
    await list.waitFor();
    const n = await list.locator("input[type=radio]").count();
    await list.locator("input[type=radio]").nth(n - 1).check();
    await list.getByRole("button", { name: "Read this one" }).click();
    // The picker is replaced with the newly chosen window (its source line names it).
    await page.waitForFunction((l) => document.querySelector("[data-picker-host]")?.textContent?.includes(l), labels[n - 1]);
    assert.notEqual(await picker.innerText(), firstSource, "the picker shows the newly chosen window");
    assert.ok(!(await picker.innerText()).includes(labels[0]), "and not the first one");
    assert.equal(own.filter((r) => r.url.endsWith("/ga-apple-worker.js")).length, workersBefore, "the same worker answered; nothing re-fetched");
    await picker.locator("input[type=radio]").first().check();
    await picker.getByRole("button", { name: "Make the artwork" }).click();
    await page.locator('[data-step="2"]').waitFor({ state: "visible" });
    assert.equal(await overflow(page), 0, "step 2");

    // Leaks: no request off the page; the page's own requests are GETs for static files with no
    // export detail; storage holds no export detail; the visible text has no source or device name.
    // The shell's own API calls (a guest session, the entry-path event, and the connect panel's
    // make_artwork consent) are refused here too; none of them may carry anything from the export.
    assert.deepEqual([...new Set(off.map((r) => new URL(r.url).pathname))].filter((p) => !["/v1/session", "/v1/events", "/v1/consents", "/v1/consents/texts"].includes(p)), [], "no other request off the page");
    const detail = [".zip", "Workout", "Night", G.SENTINELS.value, ...labels, ...Object.values(G.SENTINELS)];
    assert.deepEqual(off.filter((r) => detail.some((d) => r.url.includes(d) || r.body.includes(d))), [], "no export detail in any request");
    // Product events: exactly the registry's keys and closed values (src/analytics/events.ts), one per choice.
    const events = off.filter((r) => new URL(r.url).pathname === "/v1/events").map((r) => JSON.parse(r.body));
    const EVENT_VALUES = { entry_path_chosen: { path: ["connect", "import", "sample"] }, window_selected: { source_class: ["import"], coverage_band: ["full", "most", "partial", "sparse"] } };
    for (const e of events) {
      const spec = EVENT_VALUES[e.event];
      assert.ok(spec, `unexpected event: ${JSON.stringify(e)}`);
      assert.deepEqual(Object.keys(e).sort(), ["event", "props"]);
      assert.deepEqual(Object.keys(e.props).sort(), Object.keys(spec).sort(), `event props: ${JSON.stringify(e)}`);
      for (const [k, v] of Object.entries(e.props)) assert.ok(spec[k].includes(v), `event value: ${k}=${v}`);
    }
    assert.equal(events.filter((e) => e.event === "window_selected").length, 1, "one window_selected for the window used");
    for (const r of off.filter((x) => x.body && new URL(x.url).pathname !== "/v1/events")) assert.deepEqual(Object.keys(JSON.parse(r.body).props ?? {}), [], `no props elsewhere: ${r.body}`);
    assert.deepEqual(own.filter((r) => r.method !== "GET" || r.body || /SENTINEL|173\.31|export/.test(r.url)), [], "own-origin requests are static GETs");
    const stored = await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }) + document.cookie);
    assert.deepEqual(sentinelsIn(stored), []);
    assert.ok(!stored.includes(G.SENTINELS.value), "no reading in storage");
    assert.deepEqual(sentinelsIn(await page.locator("body").innerText()), [], "no source, device or free text shown");
    await ctx.close();
  });

  test("mid-read Cancel stops the worker within a second, clears the marker, and the same export then reads", async () => {
    const { ctx, page } = await open();
    await choose(page, files.big);
    await page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector(".gk-import-pct")?.textContent ?? ""), null, { timeout: 60_000 });
    assert.equal(await marker(page), "1", "marker set while reading");
    const t0 = Date.now();
    await page.locator("[data-import-cancel]").click();
    await page.waitForFunction(() => /Import cancelled/.test(document.querySelector(".gk-import-status")?.textContent ?? ""));
    assert.ok(Date.now() - t0 < 1000, `cancel took ${Date.now() - t0} ms`);
    assert.equal(await marker(page), null, "a cancel is not a crash: marker cleared");
    assert.equal(await page.locator(".gk-import-progress").count(), 0);
    // Retry with the small export (a fresh worker).
    await choose(page, files.small);
    await page.locator("[data-apple-windows]").waitFor();
    // Cancel during a window read returns to the list, not to the file chooser.
    await page.locator("[data-apple-windows]").getByRole("button", { name: "Read this one" }).click();
    await page.locator("[data-picker-host] [data-picker-heading]").waitFor();
    await ctx.close();
  });

  test("malformed input: a cut-off archive and a non-Health zip are unreadable; an export without heart rate or sleep is nosignal; each with one alert and focus on the heading", async () => {
    const { ctx, page } = await open();
    for (const [f, kind] of [[files.cut, "unreadable"], [files.other, "unreadable"], [files.empty, "nosignal"]]) {
      await choose(page, f);
      await page.locator("[data-import-host] [data-apple-error]").waitFor();
      assert.equal(await alertKind(page), kind, f);
      assert.equal(await page.locator("[data-import-host] [role=alert]").count(), 1);
      assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-import-heading")), true);
      assert.equal(await page.locator("[data-picker-host] [data-picker-heading]").count(), 0);
      assert.equal(await marker(page), null);
      assert.equal(await overflow(page), 0);
    }
    await ctx.close();
  });

  test("oversize: over the phone's 2 GB the fallback shows at once, before any reading (no worker started)", async () => {
    const { ctx, page, own } = await open();
    await choose(page, files.huge);
    await page.locator("[data-import-host] [data-apple-error]").waitFor();
    assert.equal(await alertKind(page), "applelarge");
    const text = await page.locator("[data-import-host] [role=alert]").innerText();
    assert.match(text, /too large for this phone/);
    assert.match(text, /up to 2 GB/);
    assert.match(text, /Open this page on a computer/);
    assert.equal(own.filter((r) => r.url.endsWith("/ga-apple-worker.js")).length, 0, "no worker was started");
    assert.equal(await marker(page), null);
    await ctx.close();
  });

  test("low-memory fallback: a reload mid-parse leaves the marker, so the next export gets the fallback once; the choice after that reads normally", async () => {
    const { ctx, page } = await open();
    await choose(page, files.big);
    await page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector(".gk-import-pct")?.textContent ?? ""), null, { timeout: 60_000 });
    // The tab dies mid-parse (as iOS ends a tab short of memory): a reload is the same to the page.
    await page.reload();
    assert.equal(await marker(page), "1", "the marker survived the reload");
    await importCard(page);
    await choose(page, files.small);
    await page.locator("[data-import-host] [data-apple-error]").waitFor();
    assert.equal(await alertKind(page), "applelarge");
    assert.match(await page.locator("[data-import-host] [role=alert]").innerText(), /Export one window from another app as CSV/);
    // Used once: choosing again reads.
    await choose(page, files.small);
    await page.locator("[data-apple-windows]").waitFor();
    assert.equal(await marker(page), null);
    await ctx.close();
  });
}
