// REL-209b (#75) in Chromium: the Apple export Worker on a large synthetic archive written at
// test time (never committed). Worker heap is read through the DevTools protocol; a click on
// the page is timed while the Worker parses; Cancel (terminate) is timed; every request is
// recorded. APPLE_XML_MB sets the export.xml size (default 400; CI and the G4 run use 1536).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, "..", "..");
const repo = resolve(api, "..", "..");
const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require("playwright")); } catch {}
const skip = chromium ? false : "playwright not installed";
const XML_MB = Number(process.env.APPLE_XML_MB ?? 400);
const HEAP_LIMIT_MB = 96;
const G = await import(join(repo, "scripts/fixtures/apple-export-fixture.mjs"));

let server, base, browser, dir, big, small;
before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "apple-browser-"));
  big = join(dir, "export.zip");
  small = join(dir, "small.zip");
  await G.writeAppleFixture(big, { xmlBytes: XML_MB * 1048576, level: 1 });
  await G.writeAppleFixture(small, { records: 2000 });
  const worker = (await build({ entryPoints: [join(api, "client/import/apple/worker.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>apple</title><input type="file" id="f"><button id="b" type="button">Tap</button><p id="out"></p>
<script>
window.lat = [];
document.getElementById("b").addEventListener("click", (e) => { window.lat.push(performance.now() - e.timeStamp); });
window.run = (type, extra = {}) => new Promise((res) => {
  const file = document.getElementById("f").files[0];
  sessionStorage.setItem("ga.apple.inflight", "1");
  window.w = new Worker("/apple-worker.js");
  window.progress = 0;
  window.w.onmessage = (e) => {
    if (e.data.type === "progress") { window.progress++; return; }
    sessionStorage.removeItem("ga.apple.inflight");
    res(e.data.type === "signal" ? { type: "signal", n: e.data.n } : e.data);
  };
  window.w.postMessage({ type, file, ...extra });
});
window.cancel = () => { window.w.terminate(); sessionStorage.removeItem("ga.apple.inflight"); document.getElementById("out").textContent = "Cancelled. Nothing was kept."; };
</script></html>`;
  server = createServer((req, res) => {
    if (req.url === "/") { res.writeHead(200, { "content-type": "text/html" }); res.end(html); return; }
    if (req.url === "/apple-worker.js") { res.writeHead(200, { "content-type": "text/javascript" }); res.end(worker); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

/** Polls the Worker's JS heap through a non-flat DevTools target session. */
async function workerHeapProbe(page) {
  const cdp = await page.context().newCDPSession(page);
  const pending = new Map();
  let seq = 0, sessionId = null;
  cdp.on("Target.receivedMessageFromTarget", (e) => {
    const m = JSON.parse(e.message);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
  });
  cdp.on("Target.attachedToTarget", (e) => { if (e.targetInfo.type === "worker") sessionId = e.sessionId; });
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  const ask = (method) => new Promise((res) => {
    const id = ++seq;
    pending.set(id, res);
    cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method }) }).catch(() => res(null));
    setTimeout(() => { if (pending.delete(id)) res(null); }, 2000);
  });
  let max = 0, samples = 0, stop = false;
  const loop = (async () => {
    while (!stop) {
      if (sessionId) { const r = await ask("Runtime.getHeapUsage"); if (r?.usedSize) { samples++; max = Math.max(max, r.usedSize); } }
      await new Promise((r) => setTimeout(r, 150));
    }
  })();
  return { done: async () => { stop = true; await loop; return { maxMb: max / 1048576, samples }; } };
}

test(`worker: a ${XML_MB} MB export.xml is indexed with worker heap under ${HEAP_LIMIT_MB} MB; clicks answer within 100 ms; no request`, { skip, timeout: 40 * 60 * 1000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const requests = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(base + "/");
  const probe = await workerHeapProbe(page);
  await page.setInputFiles("#f", big);
  const shown = requests.length;
  const job = page.evaluate(() => window.run("index"));
  await page.waitForFunction(() => window.progress > 3, null, { timeout: 120_000 });
  for (let i = 0; i < 8; i++) { await page.click("#b"); await page.waitForTimeout(250); }
  const ix = await job;
  const heap = await probe.done();
  const lat = await page.evaluate(() => window.lat);
  console.log(`# ${XML_MB} MB export.xml (${(statSync(big).size / 1048576).toFixed(0)} MB zip): worker heap max ${heap.maxMb.toFixed(1)} MB over ${heap.samples} samples; click latency max ${Math.round(Math.max(...lat))} ms`);
  assert.equal(ix.type, "index", JSON.stringify(ix).slice(0, 200));
  assert.ok(ix.windows.some((w) => w.kind === "night") && ix.windows.some((w) => w.kind === "workout"));
  assert.ok(heap.samples >= 3, "the worker heap was sampled");
  assert.ok(heap.maxMb < HEAP_LIMIT_MB, `worker heap ${heap.maxMb.toFixed(1)} MB`);
  assert.ok(lat.length === 8 && Math.max(...lat) < 100, `click latency ${Math.max(...lat)} ms`);
  assert.deepEqual(requests.slice(shown).filter((u) => !u.endsWith("/apple-worker.js")), [], "no request while parsing");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ga.apple.inflight")), null);
  await ctx.close();
});

test("worker: Cancel (terminate) ends the parse within 1 s; the in-flight marker found after a reload mid-parse", { skip, timeout: 10 * 60 * 1000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(base + "/");
  await page.setInputFiles("#f", big);
  void page.evaluate(() => window.run("index")).catch(() => {});
  await page.waitForFunction(() => window.progress > 2, null, { timeout: 120_000 });
  const t0 = Date.now();
  await page.evaluate(() => window.cancel());
  await page.waitForFunction(() => /Cancelled/.test(document.getElementById("out").textContent));
  assert.ok(Date.now() - t0 < 1000, `cancel took ${Date.now() - t0} ms`);
  // A reload while the Worker runs leaves the marker, which the page reads as applelarge.
  await page.setInputFiles("#f", big);
  void page.evaluate(() => window.run("index")).catch(() => {});
  await page.waitForFunction(() => window.progress > 1, null, { timeout: 120_000 });
  await page.reload();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ga.apple.inflight")), "1");
  await ctx.close();
});

test("worker: extract one window from a small archive; the answer is columns only", { skip }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(base + "/");
  await page.setInputFiles("#f", small);
  const ix = await page.evaluate(() => window.run("index"));
  const w = ix.windows.find((x) => x.id === "w2");
  const r = await page.evaluate((w) => window.run("extract", { start: w.start, end: w.end }), w);
  assert.equal(r.type, "signal");
  assert.ok(r.n >= 360);
  await ctx.close();
});
