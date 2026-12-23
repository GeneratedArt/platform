// REL-603 (#96): lab limits on a phone profile, three consecutive runs per route.
// "/", "/make/" (the import path, with a generated synthetic night) and "/pieces/" (a library of
// twelve synthetic pieces) load at 390×844 with
// touch, 4× CPU throttle and a slow-4G network (150 ms RTT, 1.6 Mbit/s down), on the local
// production build with the mock API. Limits: largest contentful paint ≤ 2.5 s, layout shift
// ≤ 0.1, total blocking time ≤ 300 ms (perf-budget.json "lab"). On /make/ it also records the
// interaction: from choosing the file to step 2, the longest task and the slowest input event,
// and the compressed script and style bytes the page loaded against the consumer budget.
//
// API answers, the /pieces/ previews included, come from the mock at once: the network slowdown
// covers the page's own files only. library-previews.test.mjs times the previews on a slow link.
//
// This is a Lighthouse-like lab measurement in Chromium through CDP, not Lighthouse itself:
// timings come from the page's own PerformanceObserver entries. Total blocking time is the sum
// over long tasks after first contentful paint of their time beyond 50 ms, up to 5 s after load.
// Set MOBILE_LAB_OUT=<file> to write the raw numbers as JSON.
// Chromium only (CDP throttling); it is not part of the Slice A job until S02 agrees where it runs.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { launch, mockApi, openPage, serveSite, PROD_HOST, ROOT } from "./lib/harness.mjs";
import { makeRoutes } from "./lib/make-flow.mjs";

const BUDGET = JSON.parse(readFileSync(fileURLToPath(new URL("../../perf-budget.json", import.meta.url)), "utf8"));
const LAB = BUDGET.lab ?? { lcp_ms_max: 2500, cls_max: 0.1, tbt_ms_max: 300, runs: 3 };
const RUNS = LAB.runs ?? 3;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true };
const CPU = 4;
// Step 2's style previews finish well within this at 4× CPU; the window covers all of them.
const PAINT_WINDOW_MS = 4000;
// Shell interaction limit on the phone profile: Make the artwork answers (event duration,
// input to next paint) within 200 ms. The longest task after it is recorded, not asserted:
// since 7f9b8fa the style previews run in slices sized with their canvas copy (95–134 ms
// longest locally at 4× CPU, down from 200–285 ms); runner speed varies too much for a limit.
const EVENT_MS_MAX = LAB.event_ms_max ?? 200;
const NET = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

/** One synthetic night: 8 h at one reading a second (28,800 rows), a slow wave plus fixed jitter. */
export function syntheticNightCsv(seconds = 8 * 3600) {
  const t0 = Date.UTC(2026, 0, 1, 22);
  const rows = ["time,heart_rate"];
  for (let i = 0; i < seconds; i++) rows.push(`${new Date(t0 + i * 1000).toISOString()},${(58 + 8 * Math.sin(i / 900) + ((i * 7919) % 11) / 5).toFixed(1)}`);
  return rows.join("\n");
}

// Runs before any page script: collects paint, layout shift, long task and event entries.
function observe() {
  const lab = (window.__lab = { lcp: 0, fcp: 0, cls: 0, long: [], events: [] });
  const on = (type, fn, extra = {}) => { try { new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: true, ...extra }); } catch {} };
  on("largest-contentful-paint", (e) => { lab.lcp = Math.max(lab.lcp, e.startTime); });
  on("paint", (e) => { if (e.name === "first-contentful-paint") lab.fcp = e.startTime; });
  on("layout-shift", (e) => { if (!e.hadRecentInput) lab.cls += e.value; });
  on("longtask", (e) => { lab.long.push([e.startTime, e.duration]); });
  on("event", (e) => { lab.events.push([e.name, e.duration]); }, { durationThreshold: 16 });
}

const SITE = join(ROOT, "_site");
const gz = (path) => {
  const f = join(SITE, path);
  return existsSync(f) ? gzipSync(readFileSync(f), { level: 9 }).length : 0;
};

let browser, site;
const results = [];
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => {
  await browser?.close(); await site?.close();
  if (process.env.MOBILE_LAB_OUT) writeFileSync(process.env.MOBILE_LAB_OUT, JSON.stringify({ profile: { ...PHONE, cpu: CPU, net: NET }, lab: LAB, results }, null, 2));
});
const origin = () => `http://${PROD_HOST}:${site.port}`;

async function measure(route, { importFile, routes, ready } = {}) {
  const { context, page, siteLog } = await openPage(browser, { siteOrigin: origin(), api: mockApi(makeRoutes({ guest: true, ...routes })), ...PHONE });
  await context.addInitScript(observe);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", NET);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  await page.goto(origin() + route, { waitUntil: "load" });
  if (ready) await page.waitForFunction(ready, null, { timeout: 30_000 }); // the content, not an empty or signed-out state
  // Quiet window after load so late tasks and shifts count (Lighthouse waits for network idle).
  await page.waitForTimeout(3000);
  const load = await page.evaluate(() => {
    const l = window.__lab;
    const tbt = l.long.filter(([s]) => s >= l.fcp).reduce((a, [, d]) => a + Math.max(0, d - 50), 0);
    return { fcp: Math.round(l.fcp), lcp: Math.round(l.lcp), cls: +l.cls.toFixed(4), tbt: Math.round(tbt), longest: Math.round(Math.max(0, ...l.long.map(([, d]) => d))) };
  });
  let interaction = null;
  if (importFile) {
    // Phase 1, the import (S04's panel; the 4× long-task work is #96 / S09's): recorded only.
    // Playwright's own setInputFiles runs in the page too, so its task is excluded by starting
    // the clock after it returns.
    await page.click('button[data-path="import"]');
    await page.setInputFiles("#gk-import-file", importFile);
    const t0 = Date.now();
    const go = page.locator("[data-picker-host] button", { hasText: "Make the artwork" });
    await go.waitFor({ timeout: 60_000 });
    const radios = page.locator('[data-picker-host] input[type="radio"]:not([disabled])');
    if ((await radios.count()) && !(await radios.first().isChecked())) await radios.first().check();
    const toPicker = Date.now() - t0;
    // Phase 2, the shell (S03): Make the artwork → step 2, then the style previews paint.
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.__lab.long = []; window.__lab.events = []; });
    const t1 = Date.now();
    await go.click();
    await page.waitForSelector('[data-step="2"]:not([hidden])', { timeout: 60_000 });
    const toStep2 = Date.now() - t1;
    await page.waitForTimeout(PAINT_WINDOW_MS);
    interaction = await page.evaluate(({ toPicker, toStep2 }) => {
      const l = window.__lab;
      return { import_file_to_picker_ms: toPicker, make_to_step2_ms: toStep2, longest_task_ms: Math.round(Math.max(0, ...l.long.map(([, d]) => d))), slowest_event_ms: Math.round(Math.max(0, ...l.events.map(([, d]) => d))), long_tasks: l.long.map(([, d]) => Math.round(d)) };
    }, { toPicker, toStep2 });
  }
  const scripts = [...new Set(siteLog.filter((r) => r.type === "script").map((r) => new URL(r.url).pathname))];
  const styles = [...new Set(siteLog.filter((r) => r.type === "stylesheet").map((r) => new URL(r.url).pathname))];
  const bytes = { script_gzip: scripts.reduce((a, p) => a + gz(p), 0), style_gzip: styles.reduce((a, p) => a + gz(p), 0) };
  await context.close();
  return { route, load, interaction, bytes };
}

const NIGHT = { name: "synthetic-night.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticNightCsv()) };

// "/" was a todo until its artwork moved off the startup task (#268, GeneratedArt/platform#254).
// A library of twelve kept pieces. The preview is generated in the browser at the stored size.
const PIECES = Array.from({ length: 12 }, (_, i) => `pc_${String(i + 1).padStart(32, "0")}`);
const LIBRARY = {
  routes: {
    "GET /v1/pieces": { status: 200, json: { pieces: PIECES.map((id, i) => ({ id, is_sample: false, orderable: true, style_id: i % 2 ? "geo" : "flow", engine_version: "1.0.0", kept_at: 1_900_000_000 - i, preview_url: `/v1/pieces/${id}/preview` })), next_cursor: null } },
  },
  // all twelve cells, and a picture in every one on screen (the rest load as they come near)
  ready: () => { const t = [...document.querySelectorAll("#ga-pieces-grid .ga-piece-thumb")]; return t.length === 12 && t.every((x) => x.getBoundingClientRect().top > innerHeight || x.querySelector("img")); },
};
async function syntheticPreview() {
  const page = await browser.newPage();
  const b64 = await page.evaluate(() => {
    const c = Object.assign(document.createElement("canvas"), { width: 600, height: 800 }), g = c.getContext("2d");
    for (let i = 0; i < 1500; i++) { g.strokeStyle = `hsla(${(i * 37) % 360},60%,45%,.4)`; g.beginPath(); g.moveTo((i * 97) % 600, (i * 53) % 800); g.lineTo((i * 31) % 600, (i * 89) % 800); g.stroke(); }
    return c.toDataURL("image/png").split(",")[1];
  });
  await page.close();
  return Buffer.from(b64, "base64");
}
for (const [route, opts] of [["/", {}], ["/make/", { importFile: NIGHT }], ["/pieces/", LIBRARY]]) {
  test(`${route} on a phone (390×844, 4× CPU, slow 4G): ${RUNS} consecutive runs within LCP ${LAB.lcp_ms_max} ms, CLS ${LAB.cls_max}, TBT ${LAB.tbt_ms_max} ms`, { timeout: 300_000 }, async (t) => {
    if (opts === LIBRARY) {
      const bytes = await syntheticPreview();
      for (const id of PIECES) LIBRARY.routes[`GET /v1/pieces/${id}/preview`] = { status: 200, contentType: "image/png", bytes };
      t.diagnostic(`preview ${bytes.length} B`);
    }
    for (let i = 1; i <= RUNS; i++) {
      const r = await measure(route, opts);
      results.push({ run: i, ...r });
      t.diagnostic(`run ${i}: ${JSON.stringify(r)}`);
      assert.ok(r.load.lcp > 0, "an LCP entry was recorded");
      assert.ok(r.load.lcp <= LAB.lcp_ms_max, `run ${i}: LCP ${r.load.lcp} ms`);
      assert.ok(r.load.cls <= LAB.cls_max, `run ${i}: CLS ${r.load.cls}`);
      assert.ok(r.load.tbt <= LAB.tbt_ms_max, `run ${i}: TBT ${r.load.tbt} ms`);
      if (r.interaction) {
        assert.ok(r.interaction.slowest_event_ms <= EVENT_MS_MAX, `run ${i}: Make the artwork took ${r.interaction.slowest_event_ms} ms to answer`);
      }
      assert.ok(r.bytes.script_gzip <= BUDGET.consumer.script_gzip_max, `run ${i}: script ${r.bytes.script_gzip} B`);
      assert.ok(r.bytes.style_gzip <= BUDGET.consumer.style_gzip_max, `run ${i}: style ${r.bytes.style_gzip} B`);
    }
  });
}
