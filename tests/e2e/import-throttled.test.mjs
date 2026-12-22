// REL-603 (#96): the largest file a computer may import (60 MB), read on the real /make/ page
// with the main thread slowed 4×. The reading is done in a Worker, so progress keeps moving, a
// key press is answered, and no main-thread task passes 200 ms until the window picker is up.
// The file is generated in the page (synthetic, no real signal). Chromium only (CDP throttling).
// The same file at full speed, with Cancel and the column chooser, is picker-import.browser.test.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite } from "./lib/harness.mjs";
import { openMake } from "./lib/make-flow.mjs";

const MB = 1024 * 1024;
const CPU = 4;
const LONG_TASK_MS = 200;
const INPUT_MS = 200;

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

test(`/make/ at ${CPU}× CPU: a 60 MB file shows progress, keys are answered, and no main-thread task passes ${LONG_TASK_MS} ms`, { timeout: 180_000 }, async (t) => {
  const { context, page } = await openMake(browser, site, { routes: { guest: true } });
  await page.click('button[data-path="import"]');
  await page.waitForSelector("#gk-import-file", { state: "attached" });
  // Built before the slowdown and the measurement: making the file is not what is tested.
  const size = await page.evaluate((max) => {
    const line = (i) => `${new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString()},${(58 + 8 * Math.sin(i / 900) + ((i * 7919) % 11) / 5).toFixed(1)}\n`;
    const parts = ["time,heart_rate\n"];
    let bytes = parts[0].length, i = 0;
    for (;;) {
      let chunk = "";
      for (let n = 0; n < 20_000; n++) chunk += line(i++);
      if (bytes + chunk.length > max) break;
      parts.push(chunk);
      bytes += chunk.length;
    }
    const file = new File(parts, "synthetic-60mb.csv", { type: "text/csv" });
    const dt = new DataTransfer();
    dt.items.add(file);
    window.__give = () => {
      const input = document.querySelector("#gk-import-file");
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    window.__long = []; window.__lat = []; window.__pct = new Set();
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ type: "longtask" });
    addEventListener("keydown", () => { const t0 = performance.now(); requestAnimationFrame(() => window.__lat.push(performance.now() - t0)); }, true);
    new MutationObserver(() => { const p = document.querySelector(".gk-import-pct"); if (p) window.__pct.add(p.textContent); }).observe(document.querySelector("[data-import-host]"), { subtree: true, childList: true, characterData: true });
    return file.size;
  }, 60 * MB);
  assert.ok(size > 59 * MB, `${size} bytes`);

  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.__long = []; });
  const t0 = Date.now();
  await page.evaluate(() => { setTimeout(window.__give, 0); });
  await page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector(".gk-import-pct")?.textContent ?? ""), null, { timeout: 60_000 });
  let presses = 0;
  while (presses < 12 && (await page.locator(".gk-import-progress").count())) { await page.keyboard.press("Shift"); presses++; await page.waitForTimeout(60); }
  await page.locator("[data-picker-host] button", { hasText: "Make the artwork" }).waitFor({ timeout: 120_000 });
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => ({ long: window.__long, lat: window.__lat.map(Math.round), pct: [...window.__pct] }));
  t.diagnostic(JSON.stringify({ size, ms: Date.now() - t0, longest: Math.max(0, ...r.long), long: r.long.length, keys: r.lat.length, slowest_key: Math.max(0, ...r.lat), progress: r.pct.length }));
  assert.ok(r.pct.length >= 5, `only ${r.pct.length} progress updates: ${r.pct.join(",")}`);
  assert.ok(presses >= 4 && r.lat.length === presses, `${r.lat.length} of ${presses} keys answered while reading`);
  assert.ok(Math.max(...r.lat) <= INPUT_MS, `slowest key ${Math.max(...r.lat)} ms`);
  assert.ok(Math.max(0, ...r.long) <= LONG_TASK_MS, `longest task ${Math.max(0, ...r.long)} ms (${r.long.join(", ")})`);
  await context.close();
});
