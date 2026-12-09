// Slice A journey on today's /make/ surface (REL-608a #69, part 1).
//
// Runs in all six projects (Chromium and WebKit at 1440, 390-touch and
// 320-touch) against the built _site with the API mocked: import the
// synthetic sentinel CSV, choose its window, render, capture after the first
// pass, choose a format, and reach step 5. It asserts what this surface
// promises today:
//   - the file never leaves the tab: no off-site request carries any
//     sentinel in any encoding (workers/api/test/leak/scan.mjs);
//   - only the hosts in tests/e2e/third-party-hosts.json are contacted
//     besides the API;
//   - nothing overflows horizontally at 390 and 320;
//   - the captured frame is not blank.
// The full Slice A journey (keep, proof, quote, pay, order, delivered) is
// added as REL-106/303/305/400-504 land; see docs/release/slice-a-matrix.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serveSite, mockApi, ROOT } from "../lib/harness.mjs";
import { PROJECTS, engineUnavailable, launchEngine } from "./projects.mjs";
import { record, writeCapture } from "./evidence.mjs";

const FIXTURE = join(ROOT, "workers/api/test/fixtures/leak/sentinel_import.csv");
const { scan } = await import(resolve(ROOT, "workers/api/test/leak/scan.mjs"));
const THIRD_PARTY = (() => {
  const p = join(ROOT, "tests/e2e/third-party-hosts.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")).third_party : ["fonts.googleapis.com"];
})();
const API_HOSTS = ["localhost", "127.0.0.1", "api.generatedart.com"];
const CAPTURE_WAIT_MS = Number(process.env.SLICE_A_CAPTURE_WAIT_MS || 60000);

let site;
test.before(async () => {
  site = await serveSite();
});
test.after(async () => {
  await site?.close();
});

async function openProject(browser, p, origin) {
  const context = await browser.newContext({ viewport: p.viewport, hasTouch: p.hasTouch, isMobile: p.hasTouch && p.engine === "chromium" });
  const page = await context.newPage();
  const log = [];
  const api = mockApi();
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    log.push({ method: req.method(), url: req.url(), host: url.hostname, body: req.postData() ?? null, headers: req.headers() });
    if (url.hostname === "fonts.googleapis.com") return route.fulfill({ status: 200, contentType: "text/css", body: "" });
    if (url.hostname === "fonts.gstatic.com") return route.fulfill({ status: 404, body: "" });
    const reply = api(url, req.method()) || { status: 404, json: {} };
    return route.fulfill({
      status: reply.status ?? 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type" },
      body: JSON.stringify(reply.json ?? {}),
    });
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return { context, page, log, errors };
}

async function noHorizontalOverflow(page) {
  return page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth + 1);
}

for (const p of PROJECTS) {
  const why = engineUnavailable(p.engine);
  test(`${p.name}: import → window → render → capture → format → step 5, file never leaves the tab`, { skip: why ?? false, timeout: CAPTURE_WAIT_MS + 60000 }, async () => {
    const t0 = Date.now();
    const notes = [];
    const browser = await launchEngine(p.engine);
    const origin = `http://localhost:${site.port}`;
    const { page, log, errors } = await openProject(browser, p, origin);
    let status = "fail";
    try {
      await page.goto(`${origin}/make/`);
      await page.locator('[data-entry="file"]').click();
      await page.setInputFiles("[data-file]", FIXTURE);
      await page.locator("[data-file-result]").getByText(/your data stays in this browser/i).waitFor({ timeout: 15000 });
      // The imported file becomes the selected window (step 1 lists it with
      // the examples); no example is selected instead of it.
      await page.locator('[data-win="file"][aria-selected="true"]:visible').first().waitFor({ timeout: 10000 });
      assert.equal(await page.locator('[data-win][aria-selected="true"]').count(), 1);
      await page.locator('[data-next="2"]:visible').click();
      await page.locator('[data-next="3"]:visible').click();
      if (p.hasTouch) assert.ok(await noHorizontalOverflow(page), `${p.name}: step 3 overflows horizontally`);

      await page.locator("[data-capture]:not([disabled])").waitFor({ timeout: CAPTURE_WAIT_MS });
      await page.locator("[data-capture]").click();
      const blank = await page.evaluate(() => {
        const c = document.querySelector("[data-gen]");
        const ctx = c && c.getContext("2d");
        if (!ctx || !c.width || !c.height) return "no 2d canvas";
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const first = d.slice(0, 4).join();
        for (let i = 0; i < d.length; i += 4 * 97) if (d.slice(i, i + 4).join() !== first) return false;
        return true;
      });
      if (blank === "no 2d canvas") notes.push("render canvas is not 2d-readable; blank check skipped");
      else assert.equal(blank, false, "the rendered frame is a single flat colour");

      const next4 = page.locator('[data-next="4"]:not([disabled])');
      try {
        await next4.waitFor({ timeout: 5000 });
      } catch {
        // A click that lands while the button label is rewritten can be dropped.
        await page.locator("[data-capture]:not([disabled])").click();
        await next4.waitFor({ timeout: 15000 });
      }
      await next4.click();
      await page.locator("[data-form-toggle]:not([disabled])").first().click();
      await page.locator('[data-next="5"]:not([disabled])').click();
      await page.locator('[data-step="5"]').waitFor({ state: "visible" });
      if (p.hasTouch) assert.ok(await noHorizontalOverflow(page), `${p.name}: step 5 overflows horizontally`);

      // The file never leaves the tab.
      const outbound = log.map((r) => `${r.method} ${r.url}\n${r.body ?? ""}`).join("\n");
      const leaks = scan([{ name: `${p.name} outbound`, kind: "http_out", content: outbound }]);
      assert.deepEqual(leaks, [], `sentinels left the tab: ${JSON.stringify(leaks)}`);
      const hosts = [...new Set(log.map((r) => r.host))];
      const unexpected = hosts.filter((h) => !API_HOSTS.includes(h) && !THIRD_PARTY.includes(h));
      assert.deepEqual(unexpected, [], `unexpected hosts: ${unexpected}`);
      assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
      status = "pass";
    } finally {
      writeCapture(`journey-${p.name}`, log.map(({ method, url, body }) => ({ method, url, body })));
      record({ spec: "slice-a/journey (today's /make/)", project: p.name, mode: "mock", status, ms: Date.now() - t0, notes });
      await browser.close();
    }
  });
}
