// REL-206 (#50) / REL-208 (#51): component tests in Chromium.
// Run: npm run test:browser (needs Playwright; in CI it is installed into a temp dir and found via NODE_PATH).
// Everything is synthetic and generated at test time. The harness is served from 127.0.0.1.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, "..", "..");
const repo = resolve(api, "..", "..");
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const SENTINEL = { value: "173.31", file: "SENTINEL-FILE-NAME.csv", column: "SENTINEL_COLUMN" };
const LONG_TASK_MS = Number(process.env.IMPORT_LONG_TASK_MS ?? 200);
const BIG_MB = Number(process.env.IMPORT_BIG_MB ?? 60);

let server, base, browser;
const bundle = async (entry, format) => (await build({ entryPoints: [entry], bundle: true, format, target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;

before(async () => {
  const files = {
    "/h.js": ["text/javascript", await bundle(join(here, "harness.ts"), "iife")],
    "/w.js": ["text/javascript", await bundle(join(api, "client/import/worker.ts"), "iife")],
    // The Apple export Worker (REL-209b) at the URL the panel uses for a .zip.
    "/assets/js/ga-apple-worker.js": ["text/javascript", await bundle(join(api, "client/import/apple/worker.ts"), "iife")],
    // A worker that dies on its first message, with the file name in its own error text.
    "/crash.js": ["text/javascript", `self.onmessage = (e) => { throw new Error("crash in " + (e.data && e.data.file && e.data.file.name)); };`],
    "/ui.css": ["text/css", readFileSync(join(repo, "assets/css/ga-ui.css"), "utf8")],
    "/picker.css": ["text/css", readFileSync(join(repo, "assets/css/ga-window-picker.css"), "utf8")],
    "/": ["text/html", `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui.css"><link rel="stylesheet" href="/picker.css"></head><body class="ga-page"><main><div id="import"></div><div id="picker"></div></main><script src="/h.js"></script></body></html>`],
  };
  server = createServer((req, res) => {
    const f = files[req.url];
    if (!f || req.method !== "GET") { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": f[0], "cache-control": "no-store" });
    res.end(f[1]);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

/** Opens the harness; records every request so a test can check nothing left the page. */
async function open(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
  const page = await ctx.newPage();
  const requests = [];
  page.on("request", (r) => requests.push({ url: r.url(), method: r.method(), body: r.postData() ?? "" }));
  await page.goto(base + "/");
  await page.evaluate(() => {
    window.events = [];
    window.continued = null;
    window.errors = [];
    window.mkSeries = (rows) => {
      const n = rows.length;
      const t = new Float64Array(n), v = new Float64Array(n), offset = new Float64Array(n);
      rows.forEach(([a, b, c], i) => { t[i] = a; v[i] = b; offset[i] = c; });
      return GA.fromColumns({ t, v, offset, n, timed: true }, { kind: "heart_rate", unit: "count/min", source_class: "import", deviceZone: "Europe/Zurich" });
    };
    window.showPicker = (series, sourceLine) => {
      const { candidates, dropped } = GA.segmentWindows(series);
      return GA.mountPicker(document.getElementById("picker"), { source_class: "import", source_line: sourceLine, candidates, status: "ok", dropped_runs: dropped }, {
        series, locale: "en-GB", deviceZone: "Europe/Zurich", statusDelayMs: 50,
        emit: (e, p) => window.events.push([e, p]),
        onContinue: (r) => { window.continued = { n: r.recipe.points.length, summary: r.summary }; },
      });
    };
    window.mountImport = (phone = false) => {
      window.series = null;
      window.client = new GA.ImportClient("/w.js");
      return (window.panel = GA.mountImportPanel(document.getElementById("import"), {
        client: window.client, phone, deviceZone: "Europe/Zurich",
        onSeries: (s, line) => { window.series = s; window.showPicker(s, line); },
        reportError: (code, row) => window.errors.push([code, row]),
      }));
    };
  });
  return { ctx, page, requests };
}

const T0 = 1_780_000_000; // fixed synthetic epoch
function nights() {
  const rows = [];
  const run = (start, seconds, every) => { for (let s = 0; s < seconds; s += every) rows.push([start + s, 60 + 10 * Math.sin(s / 1500) + (s % 7), 3600]); };
  run(T0, 7 * 3600, 30);
  run(T0 + 10 * 3600, 50 * 60, 5);
  run(T0 + 22 * 3600, 7.5 * 3600, 30);
  return rows;
}

test("picker: keyboard only, nothing preselected, trim announced, one event with two keys", async () => {
  const { ctx, page } = await open();
  await page.evaluate((rows) => window.showPicker(window.mkSeries(rows), "synthetic.csv · read in this browser"), nights());
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-picker-heading")), true, "focus starts on the heading");
  assert.equal(await page.locator('[role="listbox"], [role="option"]').count(), 0);
  const cont = page.getByRole("button", { name: "Make the artwork" });
  assert.equal(await cont.isDisabled(), true);
  assert.equal(await page.locator(".gk-picker-why").textContent(), "Choose a window first.");
  assert.equal(await page.locator('input[type="radio"]:checked').count(), 0);

  await page.keyboard.press("Tab"); // first radio
  await page.keyboard.press("Space");
  assert.equal(await page.locator('input[type="radio"]:checked').getAttribute("value"), "w1");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator('input[type="radio"]:checked').getAttribute("value"), "w2");
  await page.keyboard.press("ArrowUp");
  const status = page.locator(".gk-picker-status");
  await page.waitForFunction(() => /^Selection \d{2}:\d{2} to \d{2}:\d{2}/.test(document.querySelector(".gk-picker-status").textContent));
  const before = await status.textContent();
  assert.match(before, /the whole window/);
  // Accessible name of each radio carries the full summary sentence.
  const name = await page.getByRole("radio").first().evaluate((el) => el.labels[0].textContent);
  assert.match(name, /UTC\+01:00/);

  await page.locator('[data-trim="start"]').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await page.waitForFunction((b) => document.querySelector(".gk-picker-status").textContent !== b, before);
  assert.doesNotMatch(await status.textContent(), /the whole window/);
  assert.match(await page.locator('[data-trim="start"]').getAttribute("aria-valuetext"), /\d{2}:\d{2}, 5 min after the window start/);
  await page.getByRole("button", { name: "Trim start: one minute later" }).press("Enter");
  assert.match(await page.locator('[data-trim="start"]').getAttribute("aria-valuetext"), /6 min after/);

  await cont.focus();
  await page.keyboard.press("Enter");
  const got = await page.evaluate(() => ({ continued: window.continued, events: window.events }));
  assert.ok(got.continued.n > 0 && got.continued.n <= 600);
  assert.equal(got.events.length, 1);
  assert.equal(got.events[0][0], "window_selected");
  assert.deepEqual(Object.keys(got.events[0][1]).sort(), ["coverage_band", "source_class"]);
  await ctx.close();
});

test("picker and import at 320 px with touch: 44 px targets, no sideways scroll", async () => {
  const { ctx, page } = await open({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  await page.evaluate(() => window.mountImport(true));
  await page.evaluate((rows) => window.showPicker(window.mkSeries(rows), "synthetic.csv · read in this browser"), nights());
  await page.getByRole("radio").first().tap();
  const small = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('button, input[type="radio"], input[type="range"], label.gk-file-label, select')) {
      if (el.closest("[hidden]")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.height < 44 || r.width < 44) out.push(`${el.tagName} ${el.textContent || el.type} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  });
  assert.deepEqual(small, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), "no horizontal scroll at 320 px");
  assert.equal(await page.getByRole("button", { name: "Make the artwork" }).isDisabled(), false);
  assert.equal(await page.getByText("Choose a file from this phone").count(), 1);
  await ctx.close();
});

test("whole-screen states: one heading with focus, one sentence, one action", async () => {
  const { ctx, page } = await open();
  for (const status of ["nodevice", "empty", "stale"]) {
    await page.evaluate((status) => GA.mountPicker(document.getElementById("picker"), { source_class: "connect", source_line: "", candidates: [], status, last_sync_words: "2 days ago" }, { onAction: (a) => window.events.push(a) }), status);
    assert.equal(await page.locator("#picker h2").count(), 1);
    assert.equal(await page.locator("#picker p").count(), 1);
    assert.equal(await page.locator("#picker button").count(), 1);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H2");
  }
  await page.locator("#picker button").click();
  assert.deepEqual(await page.evaluate(() => window.events), ["refresh"]);
  await ctx.close();
});

async function makeBig(page, mb, name = "big.csv") {
  await page.evaluate(({ mb, name }) => {
    const pad = (n) => String(n).padStart(2, "0");
    const parts = ["timestamp,heart_rate,cadence\n"];
    let size = parts[0].length, t = 1_780_000_000, i = 0;
    const target = mb * 1024 * 1024;
    let chunk = "";
    while (size < target) {
      const d = new Date((t + 3600) * 1000);
      const line = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+01:00,${60 + (i % 37)},${i % 3}\n`;
      chunk += line; size += line.length; t += 1; i++;
      if (chunk.length > 1 << 20) { parts.push(chunk); chunk = ""; }
    }
    parts.push(chunk);
    window.bigFile = new File(parts, name, { type: "text/csv" });
  }, { mb, name });
}

test(`import: a ${BIG_MB} MB CSV never blocks the main thread for more than ${LONG_TASK_MS} ms`, async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => window.mountImport(false));
  await makeBig(page, BIG_MB);
  await page.evaluate(() => {
    window.longest = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.longest = Math.max(window.longest, e.duration); }).observe({ type: "longtask" });
  });
  const t0 = Date.now();
  await page.evaluate(() => { window.panel.importFile(window.bigFile); });
  // Two numeric columns (heart rate, cadence): the person confirms the suggested one.
  await page.waitForSelector(".gk-columns", { timeout: 120_000 });
  const scanned = Date.now() - t0;
  assert.equal(await page.locator('input[name="gk-col"]:checked').getAttribute("value"), "1", "heart_rate is suggested");
  await page.getByRole("button", { name: "Use this column" }).click();
  await page.waitForFunction(() => !!window.series, null, { timeout: 120_000, polling: 250 });
  const took = Date.now() - t0;
  console.log(`# scan ${scanned} ms`);
  // Picker rendering is part of the same flow, so it is measured too.
  const longest = await page.evaluate(() => window.longest);
  const n = await page.evaluate(() => window.series.t.length);
  console.log(`# ${BIG_MB} MB: ${n} readings in ${took} ms; longest main-thread task ${Math.round(longest)} ms`);
  assert.ok(n > BIG_MB * 30_000, `${n} readings`);
  // Choosing the window, trimming and Continue on two million readings stay under the limit too.
  await page.getByRole("radio").first().check();
  await page.locator('[data-trim="start"]').focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Make the artwork" }).click();
  await page.waitForFunction(() => !!window.continued);
  const longestAfter = await page.evaluate(() => window.longest);
  console.log(`# with picker and Continue: longest main-thread task ${Math.round(longestAfter)} ms`);
  assert.ok(longestAfter < LONG_TASK_MS, `longest task with picker ${longestAfter} ms`);
  assert.ok(longest < LONG_TASK_MS, `longest task ${longest} ms`);
  assert.equal(await page.locator(".gk-import-progress").count(), 0, "the Reading view does not stay");
  await ctx.close();
});

test("import: Cancel stops the read within one second and returns to a usable state", async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => window.mountImport(false));
  await makeBig(page, BIG_MB);
  await page.evaluate(() => { window.panel.importFile(window.bigFile); });
  await page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector(".gk-import-pct")?.textContent ?? ""), null, { timeout: 30_000 });
  const t0 = Date.now();
  await page.locator("[data-import-cancel]").click();
  await page.waitForFunction(() => /Import cancelled/.test(document.querySelector(".gk-import-status").textContent));
  assert.ok(Date.now() - t0 < 1000, `cancel took ${Date.now() - t0} ms`);
  assert.equal(await page.locator(".gk-import-progress").count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "gk-import-file", "focus returns to the file input");
  assert.equal(await page.evaluate(() => window.series), null, "nothing read is kept");
  // The panel is usable again straight away.
  await page.evaluate(() => window.panel.importFile(new File(["timestamp,hr\n" + Array.from({ length: 40 }, (_, i) => `2026-01-01T00:${String(i).padStart(2, "0")}:00+01:00,${60 + (i % 5)}`).join("\n")], "small.csv")));
  await page.waitForFunction(() => !!window.series);
  await ctx.close();
});

test("import errors: one alert, a next action, the row number, focus on the heading", async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => window.mountImport(false));
  const cases = [
    // A .zip goes to the Apple export path (REL-209b); two bytes are not an archive.
    ["export.zip", "PK", /We could not read this export\./, "not_xml"],
    ["notes.pdf", "%PDF", /./, "unsupported_type"],
    ["broken.csv", 'timestamp,hr\n2026-01-01T00:00:00Z,60\n2026-01-01T00:01:00Z,"61\n', /./, "csv_unterminated_quote"],
    ["flat.csv", "timestamp,hr\n" + Array.from({ length: 20 }, (_, i) => `2026-01-01T00:${String(i).padStart(2, "0")}:00Z,70`).join("\n"), /./, "constant_column"],
  ];
  for (const [name, body, copy, code] of cases) {
    await page.evaluate(({ name, body }) => window.panel.importFile(new File([body], name)), { name, body });
    await page.waitForFunction(() => document.querySelector(".gk-import-alert").textContent.length > 0);
    const alert = page.getByRole("alert");
    assert.match(await alert.textContent(), copy);
    assert.equal(await alert.getByRole("button", { name: "Choose another file" }).count(), 1);
    assert.equal(await page.locator(".gk-import-progress").count(), 0, "Reading text never stays");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-import-heading")), true);
    const last = await page.evaluate(() => window.errors.at(-1));
    assert.equal(last[0], code, name);
    if (code === "csv_unterminated_quote") assert.match(await alert.textContent(), /\(row \d+\)/);
    assert.ok(!(await alert.textContent()).includes(name), "the alert does not repeat the file name");
  }
  await ctx.close();
});

test("privacy: values, file name and column name never leave the page", async () => {
  const { ctx, page, requests } = await open();
  await page.evaluate(() => window.mountImport(false));
  const csv = `timestamp,${SENTINEL.column},cadence\n` + Array.from({ length: 120 }, (_, i) => `2026-01-01T00:${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}+01:00,${i === 7 ? SENTINEL.value : 60 + (i % 9)},${i % 3}`).join("\n");
  const shown = requests.length;
  await page.evaluate(({ csv, name }) => window.panel.importFile(new File([csv], name)), { csv, name: SENTINEL.file });
  await page.waitForSelector(".gk-columns, #picker fieldset");
  if (await page.locator(".gk-columns").count()) await page.getByRole("button", { name: "Use this column" }).click();
  await page.waitForFunction(() => !!window.series);
  await page.getByRole("radio").first().check();
  await page.getByRole("button", { name: "Make the artwork" }).click();
  const after = requests.slice(shown);
  assert.deepEqual(after.filter((r) => !(r.method === "GET" && r.url === `${base}/w.js`)), [], "no request other than loading the worker");
  const all = JSON.stringify(requests) + JSON.stringify(await page.evaluate(() => [window.events, window.errors]));
  for (const s of Object.values(SENTINEL)) assert.ok(!all.includes(s), `sentinel ${s} must not leave the page`);
  await ctx.close();
});

// ---------------------------------------------------------------------------------------------
// #50 / #51 integration gaps (progress, phone limit and memory cap, errors, worker crash,
// column chooser, accessible names, empty candidates, axe). Synthetic input only.

let axeSource = null;
try { axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8"); } catch {}

test(`import: at least five progress updates, and typing stays under 100 ms while ${BIG_MB} MB is read`, async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => {
    window.mountImport(false);
    const field = document.createElement("input");
    field.id = "typing"; field.setAttribute("aria-label", "Notes");
    document.querySelector("main").prepend(field);
    window.lat = [];
    field.addEventListener("keydown", () => { const t0 = performance.now(); requestAnimationFrame(() => window.lat.push(performance.now() - t0)); });
    window.pcts = new Set();
    new MutationObserver(() => { const p = document.querySelector(".gk-import-pct"); if (p) window.pcts.add(p.textContent); }).observe(document.getElementById("import"), { subtree: true, childList: true, characterData: true });
  });
  await makeBig(page, BIG_MB);
  await page.evaluate(() => { window.panel.importFile(window.bigFile); });
  await page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector(".gk-import-pct")?.textContent ?? ""), null, { timeout: 30_000 });
  await page.locator("#typing").focus();
  for (let i = 0; i < 12 && (await page.locator(".gk-import-progress").count()); i++) await page.keyboard.type("ab", { delay: 40 });
  await page.waitForSelector(".gk-columns", { timeout: 120_000 });
  const { pcts, lat, typed } = await page.evaluate(() => ({ pcts: [...window.pcts], lat: window.lat, typed: document.getElementById("typing").value }));
  console.log(`# progress texts ${pcts.length}; typing latency max ${Math.round(Math.max(...lat))} ms over ${lat.length} keys`);
  assert.ok(pcts.length >= 5, `only ${pcts.length} progress updates: ${pcts.join(",")}`);
  assert.ok(lat.length >= 4 && typed.length === lat.length, "keys reached the field while reading");
  assert.ok(Math.max(...lat) < 100, `typing latency ${Math.max(...lat)} ms`);
  await ctx.close();
});

test("import errors, remaining codes: no numeric column, malformed XML, over the limit (stated in MB)", async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => window.mountImport(false));
  const cases = [
    ["words.csv", { text: "timestamp,label\n" + Array.from({ length: 20 }, (_, i) => `2026-01-01T00:${String(i).padStart(2, "0")}:00Z,rest`).join("\n") }, "no_numeric_column"],
    ["ride.gpx", { text: '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="1" lon="2"><time>2026-01-01T00:00:00Z</time>' }, "not_xml"],
    ["huge.csv", { bytes: 60 * 1024 * 1024 + 1 }, "too_large"],
  ];
  for (const [name, body, code] of cases) {
    await page.evaluate(({ name, body }) => window.panel.importFile(new File([body.text ?? new Uint8Array(body.bytes)], name)), { name, body });
    await page.waitForFunction((n) => window.errors.length === n, cases.indexOf(cases.find((c) => c[0] === name)) + 1);
    const alert = page.getByRole("alert");
    assert.equal(await alert.getByRole("button", { name: "Choose another file" }).count(), 1, name);
    assert.equal(await page.locator(".gk-import-progress").count(), 0, "Reading text never stays");
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-import-heading")), true);
    assert.equal((await page.evaluate(() => window.errors.at(-1)))[0], code, name);
    if (code === "too_large") assert.match(await alert.textContent(), /60 MB/);
  }
  await ctx.close();
});

test("phone at 390×844 with touch: the limit is stated before a file is chosen; a file just over it is refused unread", async () => {
  const { ctx, page } = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.evaluate(() => window.mountImport(true));
  assert.match(await page.locator("#import").innerText(), /20 MB for CSV, GPX and TCX files and 8 MB for JSON on this phone/);
  await page.evaluate(() => {
    window.reads = 0;
    for (const m of ["stream", "slice", "arrayBuffer", "text"]) { const o = Blob.prototype[m]; Blob.prototype[m] = function (...a) { window.reads++; return o.apply(this, a); }; }
    const post = Worker.prototype.postMessage; window.posted = 0; Worker.prototype.postMessage = function (...a) { window.posted++; return post.apply(this, a); };
  });
  await page.evaluate(() => window.panel.importFile(new File([new Uint8Array(20 * 1024 * 1024 + 1)], "night.csv")));
  await page.waitForFunction(() => window.errors.length === 1);
  assert.equal((await page.evaluate(() => window.errors[0]))[0], "too_large");
  assert.match(await page.getByRole("alert").textContent(), /on this phone is 20 MB/);
  assert.deepEqual(await page.evaluate(() => [window.reads, window.posted]), [0, 0], "no byte read, nothing sent to the worker");
  await ctx.close();
});

test("worker crash: worker_failed with a code only; the file name never reaches the page's report, the alert or a request", async () => {
  const { ctx, page, requests } = await open();
  await page.evaluate(() => {
    window.client = new GA.ImportClient("/crash.js");
    window.panel = GA.mountImportPanel(document.getElementById("import"), { client: window.client, phone: false, deviceZone: "Europe/Zurich", onSeries: () => {}, reportError: (code, row) => window.errors.push([code, row ?? null]) });
  });
  const csv = `timestamp,${SENTINEL.column}\n` + Array.from({ length: 30 }, (_, i) => `2026-01-01T00:${String(i).padStart(2, "0")}:00Z,${i === 3 ? SENTINEL.value : 60 + i}`).join("\n");
  await page.evaluate(({ csv, name }) => window.panel.importFile(new File([csv], name)), { csv, name: SENTINEL.file });
  await page.waitForFunction(() => window.errors.length > 0, null, { timeout: 10_000 });
  assert.deepEqual(await page.evaluate(() => window.errors), [["worker_failed", null]]);
  assert.equal(await page.getByRole("alert").getByRole("button", { name: "Choose another file" }).count(), 1);
  const all = JSON.stringify(requests) + (await page.locator("#import").innerText()) + JSON.stringify(await page.evaluate(() => window.errors));
  for (const s of Object.values(SENTINEL)) assert.ok(!all.includes(s), `sentinel ${s} left the worker`);
  await ctx.close();
});

test("column chooser: three numeric columns by name with counts, suggestion preselected, another choice changes the signal; name visible at 320 px", async () => {
  const { ctx, page } = await open({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  await page.evaluate(() => window.mountImport(true));
  const csv = "timestamp,heart_rate,cadence,power\n" + Array.from({ length: 90 }, (_, i) => `2026-01-01T00:${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}+01:00,${60 + (i % 11)},${80 + (i % 7)},${150 + (i % 13)}`).join("\n");
  await page.evaluate((csv) => window.panel.importFile(new File([csv], "ride.csv")), csv);
  await page.waitForSelector(".gk-columns");
  const names = await page.locator(".gk-col-name").allTextContents();
  assert.deepEqual(names, ["heart_rate", "cadence", "power"]);
  for (const d of await page.locator(".gk-col-desc").allTextContents()) assert.match(d, /90 numbers\./);
  assert.equal(await page.locator('input[name="gk-col"]:checked').getAttribute("value"), "1");
  await page.locator('label[for="gk-col-2"]').tap();
  const box = await page.locator('label[for="gk-col-2"] .gk-col-name').boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 320 && box.height > 0, "the chosen column name is visible at 320 px");
  await page.getByRole("button", { name: "Use this column" }).tap();
  await page.waitForFunction(() => !!window.series);
  const s = await page.evaluate(() => ({ kind: window.series.kind, first: window.series.v[0] }));
  assert.deepEqual(s, { kind: "cadence", first: 80 }, "the cadence column, not heart rate, reaches the picker");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320));
  await ctx.close();
});

test("picker: three segments and Whole file; each accessible name has a date, times with a UTC offset, a duration and a coverage phrase", async () => {
  const { ctx, page } = await open();
  await page.evaluate((rows) => window.showPicker(window.mkSeries(rows), "synthetic.csv · read in this browser"), nights());
  const labels = await page.getByRole("radio").evaluateAll((els) => els.map((el) => el.labels[0].textContent.replace(/\s+/g, " ").trim()));
  assert.equal(labels.length, 4, labels.join("\n"));
  assert.match(labels.at(-1), /Whole file/);
  for (const l of labels.slice(0, 3)) {
    assert.match(l, /\b\d{1,2} [A-Z][a-z]+\b/, `date: ${l}`);
    assert.match(l, /\d{2}:\d{2}.*\d{2}:\d{2}/, `time range: ${l}`);
    assert.match(l, /UTC[+−-]\d{2}:\d{2}/, `offset: ${l}`);
    assert.match(l, /\b\d+ ?(h|min)\b/, `duration: ${l}`);
    assert.match(l, /coverage|gaps?|readings cover|no gaps/i, `coverage phrase: ${l}`);
  }
  await ctx.close();
});

test("picker: an empty candidate has no radio, shows its reason and is skipped by the arrow keys", async () => {
  const { ctx, page } = await open();
  await page.evaluate((rows) => {
    const series = window.mkSeries(rows);
    const { candidates } = GA.segmentWindows(series);
    const c = candidates.slice(0, 3).map((x, i) => (i === 1 ? { ...x, state: "empty", reason: "No readings in this window." } : x));
    GA.mountPicker(document.getElementById("picker"), { source_class: "connect", source_line: "", candidates: c, status: "ok" }, { series, locale: "en-GB", deviceZone: "Europe/Zurich", emit: () => {}, onContinue: () => {} });
  }, nights());
  const ids = await page.locator("[data-window]").evaluateAll((els) => els.map((e) => [e.dataset.window, !!e.querySelector("input[type=radio]")]));
  assert.equal(ids.length, 3);
  assert.equal(ids[1][1], false, "the empty window has no radio");
  assert.match(await page.locator(`[data-window="${ids[1][0]}"]`).textContent(), /No readings in this window\./);
  await page.getByRole("radio").first().focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator('input[type="radio"]:checked').getAttribute("value"), ids[2][0], "ArrowDown skips the empty window");
  await ctx.close();
});

test("a11y: picker and import panel pass axe (contrast, names, ARIA, lists); legend present, trace aria-hidden, no listbox", { skip: axeSource ? false : "axe-core not installed (CI installs it next to Playwright)" }, async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => window.mountImport(false));
  await page.evaluate((rows) => window.showPicker(window.mkSeries(rows), "synthetic.csv · read in this browser"), nights());
  await page.getByRole("radio").first().check();
  await page.addScriptTag({ content: axeSource });
  const rules = ["color-contrast", "label", "button-name", "aria-allowed-attr", "aria-required-attr", "aria-valid-attr-value", "aria-hidden-focus", "duplicate-id-aria", "list", "listitem", "nested-interactive", "radiogroup"].filter((r) => true);
  const v = await page.evaluate((values) => window.axe.run(document, { runOnly: { type: "rule", values: values.filter((x) => window.axe.getRules().some((r) => r.ruleId === x)) } })
    .then((r) => r.violations.flatMap((x) => x.nodes.map((n) => `${x.id}: ${n.target.join(" ")}`))), rules);
  assert.deepEqual(v, []);
  assert.equal(await page.locator('#picker fieldset > legend').count(), 1);
  assert.equal(await page.locator('[role="listbox"], [role="option"]').count(), 0);
  for (const el of await page.locator("#picker canvas, #picker .gk-trace").all()) {
    assert.equal(await el.evaluate((e) => e.closest('[aria-hidden="true"]') !== null), true, "the trace drawing is aria-hidden");
  }
  await ctx.close();
});

test("time zone through the worker: an offset change inside one night shows both offsets; a file without offsets says so", async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => window.mountImport(false));
  const pad = (n) => String(n).padStart(2, "0");
  // 2027-03-28 00:00 to 04:59 local: the clocks go from +01:00 to +02:00 at 01:00 UTC.
  const rows = [];
  for (let m = 0; m < 300; m += 2) {
    const utc = Date.UTC(2027, 2, 27, 23, 0) + m * 60_000;
    const off = utc < Date.UTC(2027, 2, 28, 1, 0) ? 1 : 2;
    const d = new Date(utc + off * 3_600_000);
    rows.push(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00+0${off}:00,${60 + (m % 9)}`);
  }
  await page.evaluate((csv) => window.panel.importFile(new File([csv], "dst.csv")), "timestamp,hr\n" + rows.join("\n"));
  await page.waitForFunction(() => !!window.series);
  const label = await page.getByRole("radio").first().evaluate((el) => el.labels[0].textContent);
  assert.match(label, /UTC\+01:00.*UTC\+02:00/, label);
  // No offsets: read in the device zone, and the page says the file did not give one.
  const naive = "timestamp,hr\n" + Array.from({ length: 60 }, (_, i) => `2026-06-01T01:${pad(i)}:00,${60 + (i % 7)}`).join("\n");
  await page.evaluate((csv) => window.panel.importFile(new File([csv], "naive.csv")), naive);
  await page.waitForFunction(() => window.series && window.series.zone_source !== "offsets");
  assert.match(await page.locator("#picker").innerText(), /not given in the file/);
  await ctx.close();
});
