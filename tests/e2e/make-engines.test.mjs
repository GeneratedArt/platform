// /make/ step 1 on the built page at 320 px with touch, keyboard only, in Chromium and WebKit
// (REL-106 #48: the three ways in; REL-206 #50: the window picker). Synthetic data and mocks only.
// This is Playwright WebKit, not Safari on a phone. Site CI fails if either engine is skipped.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { serveSite, settle } from "./lib/harness.mjs";
import { engineUnavailable, launchEngine } from "./slice-a/projects.mjs";
import { openMake } from "./lib/make-flow.mjs";

const PICK = "[data-picker-host]";
/** Three one-hour runs with one-hour gaps between them, a reading a minute, at UTC+01:00. */
function threeRuns() {
  const rows = ["time,value"];
  for (const run of [0, 1, 2]) for (let i = 0; i < 60; i++) {
    const t = new Date(Date.UTC(2026, 0, 5, 8 + run * 2) + i * 60000);
    rows.push(t.toISOString().replace(/\.\d+Z$/, "+01:00") + "," + (50 + 10 * Math.sin(i / 9)).toFixed(3));
  }
  return { name: "sentinel-file-name.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
}
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
/** Tab until the focused element matches `sel`. */
async function tabTo(page, sel, max = 80) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((s) => !!document.activeElement?.matches(s), sel)) return;
  }
  assert.fail(`Tab does not reach ${sel}`);
}

for (const engine of ["chromium", "webkit"]) {
  const skip = engineUnavailable(engine);
  describe(`${engine} · 320 px · touch · keyboard`, { skip: skip ?? false }, () => {
    let browser, site;
    before(async () => { site = await serveSite(); browser = await launchEngine(engine); });
    after(async () => { await browser?.close(); await site?.close(); });
    const open = () => openMake(browser, site, { routes: { guest: true }, viewport: { width: 320, height: 640 }, hasTouch: true, host: engine === "chromium" ? undefined : "localhost" });

    test("Tab reaches the three ways in, in order; Enter chooses one and focus lands on its panel heading; Connect says invite-only and offers the import", async () => {
      const { context, page } = await open();
      // A slow provider list: the Connect panel shows its loading heading first, then the invite screen.
      await page.route("**/v1/connect", async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.fallback(); });
      const order = [];
      for (let i = 0; i < 80 && order.length < 3; i++) {
        await page.keyboard.press("Tab");
        const p = await page.evaluate(() => (document.activeElement?.matches("button[data-path]") ? document.activeElement.dataset.path : null));
        if (p) order.push(p);
      }
      assert.deepEqual(order, ["connect", "import", "example"]);
      assert.match(await page.textContent('button[data-path="connect"]'), /Invite-only preview/i);
      assert.equal(await page.locator('button[data-path][aria-pressed="true"]').count(), 0, "nothing is chosen by Tab");
      for (const path of ["example", "connect"]) {
        await page.focus(`button[data-path="${path}"]`);
        await page.keyboard.press("Enter");
        await page.waitForFunction((p) => {
          const a = document.activeElement;
          return /^H[1-3]$/.test(a?.tagName ?? "") && !!a.closest(`[data-path-panel="${p}"]`);
        }, path);
        assert.equal(await page.getAttribute(`button[data-path="${path}"]`, "aria-pressed"), "true");
        assert.ok(await noHScroll(page), `${path}: no sideways scroll`);
      }
      // The loading heading has focus first; Tab from the invite screen, once it is the one shown.
      await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "invite" && document.activeElement?.hasAttribute("data-connect-heading"));
      await tabTo(page, "[data-import-instead]", 12);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.hasAttribute("data-import-heading"));
      assert.equal(await page.getAttribute('button[data-path="import"]', "aria-pressed"), "true");
      assert.ok(await noHScroll(page));
      await context.close();
    });

    test("a file with three runs: three segments and Whole file by arrow keys, each named in full; trim is announced; 44 px targets; nothing about the window leaves the page", async () => {
      const { context, page, log } = await open();
      await page.click('button[data-path="import"]');
      await page.setInputFiles("#gk-import-file", threeRuns());
      const cont = page.locator(`${PICK} button`, { hasText: "Make the artwork" });
      await cont.waitFor({ timeout: 20000 });
      const radios = page.locator(`${PICK} input[type=radio]`);
      assert.equal(await radios.count(), 4);
      assert.equal(await cont.isDisabled(), true);
      assert.match(await page.textContent(`${PICK} .gk-picker-why`), /Choose a window first/);
      const names = await radios.evaluateAll((rs) => rs.map((r) => r.labels[0].textContent.replace(/\s+/g, " ")));
      assert.match(names[3], /whole file/i);
      for (const n of names) {
        assert.match(n, /Jan/, "a date");
        assert.match(n, /\d\d:\d\d to \d\d:\d\d/, "a time range");
        assert.match(n, /UTC\+01:00/, "a UTC offset");
        assert.match(n, /\d+ (h|min)\b/, "a duration");
        assert.match(n, /coverage|complete|partial|sparse/i, "a coverage phrase");
      }

      await tabTo(page, `${PICK} input[type=radio]`);
      await page.keyboard.press("Space");
      const checked = () => radios.evaluateAll((rs) => rs.findIndex((r) => r.checked));
      const first = await checked();
      await page.keyboard.press("ArrowDown");
      assert.equal(await checked(), first + 1, "arrow keys move the choice");
      await page.keyboard.press("ArrowUp");
      assert.equal(await checked(), first);
      assert.equal(await cont.isDisabled(), false);

      const status = page.locator(`${PICK} .gk-picker-status`);
      const whole = await status.textContent();
      await tabTo(page, `${PICK} [data-trim=start]`, 6);
      for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
      await page.waitForFunction(([s, w]) => { const t = document.querySelector(s).textContent; return t !== w && !/whole window/.test(t); }, [`${PICK} .gk-picker-status`, whole]);
      assert.equal(await page.$eval(`${PICK} [data-trim=start]`, (r) => Number(r.value)), 300, "five one-minute steps");
      assert.match(await status.textContent(), /Selection \d\d:05 to \d\d:\d\d · 54 min/);
      const end = `${PICK} [data-trim=end]`;
      await page.focus(end);
      await page.keyboard.press("Home");
      const [s, e] = await page.locator(`${PICK} [data-trim]`).evaluateAll((rs) => rs.map((r) => Number(r.value)));
      assert.ok(e - s >= 7 * 60, `End stops at the eight-reading floor (${e - s} s after Start)`);

      const small = await page.evaluate((p) => [...document.querySelectorAll(`${p} .gk-win label, ${p} input[type=range], ${p} button`)]
        .filter((el) => el.offsetParent)
        .map((el) => [el.tagName, el.textContent.trim().slice(0, 20), Math.round(el.getBoundingClientRect().height)]).filter((x) => x[2] < 44), PICK);
      assert.deepEqual(small, [], "every window label, range and trim button is at least 44 px high");
      assert.ok(await noHScroll(page));
      assert.equal(await page.locator(`${PICK} [role=listbox], ${PICK} [role=option]`).count(), 0);

      await cont.focus();
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-step="2"]:not([hidden])');
      await settle(page, 400);
      const events = log.filter((r) => r.path === "/v1/events").map((r) => JSON.parse(r.body)).filter((x) => x.event === "window_selected");
      assert.equal(events.length, 1, "one window_selected");
      assert.deepEqual(Object.keys(events[0].props).sort(), ["coverage_band", "source_class"]);
      assert.equal(events[0].props.source_class, "import");
      const sent = log.map((r) => r.url + " " + (r.body ?? "")).join("\n");
      const epoch = String(Date.UTC(2026, 0, 5, 7) / 1000).slice(0, 6);
      for (const [what, re] of [["the file name", /sentinel-file-name/], ["the window's date", /2026-01-05/], ["the window's epoch", new RegExp(epoch)], ["a reading", /5\d\.\d{3}/]]) assert.doesNotMatch(sent, re, `${what} is never sent`);

      // Adjusting the same choice is not a second selection.
      await page.click('[data-go="1"]');
      await page.click("[data-adjust-window]");
      await cont.waitFor();
      await cont.click();
      await page.waitForSelector('[data-step="2"]:not([hidden])');
      await settle(page, 300);
      assert.equal(log.filter((r) => r.path === "/v1/events" && /window_selected/.test(r.body)).length, 1);
      await context.close();
    });
  });
}
