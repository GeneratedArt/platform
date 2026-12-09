// Shared Playwright harness for engine and render-spike browser tests.
// Not part of `npm test` (no browser in the unit job); run with
// `npm run test:browser`. Playwright is resolved from the environment:
// `playwright` if installed, else the module path in PLAYWRIGHT_MODULE.
// Browsers: ENGINE_BROWSERS=chromium,firefox,webkit (default chromium);
// a browser that cannot launch is reported as skipped, never as passed.

import { build } from "esbuild";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const THRESHOLDS = JSON.parse(readFileSync(join(root, "client", "engine", "thresholds.json"), "utf8"));

export async function loadPlaywright() {
  try { return await import("playwright"); } catch { /* fall through */ }
  const p = process.env.PLAYWRIGHT_MODULE || "/opt/node-tools/node_modules/playwright";
  try { return createRequire(import.meta.url)(p); } catch { return null; }
}

let bundled;
export async function engineRefBundle() {
  if (bundled) return bundled;
  const out = await build({ entryPoints: [join(root, "client", "engine-ref.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" });
  bundled = out.outputFiles[0].text;
  return bundled;
}

export const BROWSERS = (process.env.ENGINE_BROWSERS || "chromium").split(",").map((s) => s.trim()).filter(Boolean);

/** Launch a browser by name, or return { skip: reason }. */
export async function launch(pw, name) {
  if (!pw) return { skip: "playwright not available" };
  try { return { browser: await pw[name].launch() }; } catch (e) { return { skip: name + " cannot launch: " + String(e.message).split("\n")[0] }; }
}

/**
 * Open the harness page on a secure origin (crypto.subtle needs one).
 * `init` runs before the engine (e.g. a throttled requestAnimationFrame).
 */
export async function openRef(browser, { viewport = { width: 1280, height: 900 }, deviceScaleFactor = 1, init } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const js = await engineRefBundle();
  await page.route("https://engine.test/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><meta name=robots content=noindex><body style='margin:0'><script>" + js + "</script></body>" }));
  await page.goto("https://engine.test/ref/");
  await page.waitForFunction(() => !!window.__engineRef);
  return { page, close: () => ctx.close() };
}

export async function renderDown(page, job, w = THRESHOLDS.compare_w, h = THRESHOLDS.compare_h) {
  const r = await page.evaluate((j) => window.__engineRef.render(j), job);
  const d = await page.evaluate(([a, b]) => window.__engineRef.lastDownscaled(a, b), [w, h]);
  return { ...r, down: d };
}

export async function compare(page, a, b) {
  return page.evaluate(([x, y, ch]) => window.__engineRef.compare(x, y, ch), [a, b, THRESHOLDS.channel]);
}
