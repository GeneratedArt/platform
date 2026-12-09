// /make/ connect: the window chosen at the provider step is the window (REL-106 #48, with S04's
// panel from #211/#213). One readable window is not asked for twice; several parts or too few
// readings are said plainly; step 1 shows the choice with an accessible way to change it, and
// the choice survives Back, reload and the sign-in return. Synthetic mock provider only.
//
// Runs in Chromium and WebKit at 320 px with touch, keyboard only. An engine that is not
// installed here is skipped with its reason (CI installs both in the Slice A job).
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { serveSite } from "./lib/harness.mjs";
import { engineUnavailable, launchEngine } from "./slice-a/projects.mjs";
import { connectRoutes, importOwn, makeRoutes, openMake, syntheticCsv, syntheticNight } from "./lib/make-flow.mjs";

// Chromium maps the production-like host (CSP enforced as served); WebKit has no resolver rule,
// so it uses localhost, as the Slice A specs do.
let PHONE = { viewport: { width: 320, height: 568 }, hasTouch: true, reducedMotion: "reduce" };
const draftId = (page) => new URL(page.url()).searchParams.get("d");
const stepShown = (page) => page.evaluate(() => Number(document.querySelector("[data-step]:not([hidden])")?.dataset.step));
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
/** The local draft record; settles (null) on any IndexedDB error so a test fails rather than hangs. */
const storedDraft = (page, id) => page.evaluate((id) => new Promise((res) => {
  if (!id) return res(null);
  const r = indexedDB.open("ga-make");
  r.onerror = () => res(null);
  r.onsuccess = () => {
    try {
      const g = r.result.transaction("draft").objectStore("draft").get(id);
      g.onsuccess = () => res(g.result ?? null);
      g.onerror = () => res(null);
    } catch { res(null); }
  };
}), id);
/** Step 2 is shown and its draft save has landed (?d= and #step-2 in the address). */
const atSavedStep2 = (page) => page.waitForFunction(() => document.querySelector("[data-step]:not([hidden])")?.dataset.step === "2" && location.hash === "#step-2" && /[?&]d=/.test(location.search));

/** Tab (forward) until the active element matches `selector`; fails after `max` presses. */
async function tabTo(page, selector, max = 120) {
  for (let i = 0; i < max; i++) {
    if (await page.evaluate((s) => !!document.activeElement?.matches(s), selector)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail(`keyboard never reached ${selector}`);
}

/** In S04's panel: choose the window with `id` and read it, by keyboard. */
async function chooseAtProvider(page, id) {
  await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "windows");
  // Radios in one group: Tab reaches the group, arrow keys move within it (and select).
  await tabTo(page, "#gk-panel-wear input[type=radio]");
  for (let i = 0; i < 10 && !(await page.evaluate((id) => document.activeElement?.value === id, id)); i++) await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.value), id, `reached ${id} by keyboard`);
  await page.keyboard.press("Space");
  await tabTo(page, "#gk-panel-wear button.ga-btn--primary");
  await page.keyboard.press("Enter");
}

for (const engine of ["chromium", "webkit"]) {
  const skip = engineUnavailable(engine);
  describe(`${engine} · 320 px · keyboard`, { skip: skip ?? false }, () => {
    let browser, site;
    before(async () => {
      site = await serveSite(); browser = await launchEngine(engine);
      PHONE = { ...PHONE, host: engine === "chromium" ? undefined : "localhost" };
    });
    after(async () => { await browser?.close(); await site?.close(); });

    test("one window: chosen at the provider, not asked again; step 2 with focus on its heading; Back shows the choice with ways to change it", async () => {
      const night = syntheticNight({ id: "night-one" });
      const { context, page } = await openMake(browser, site, { ...PHONE, routes: connectRoutes([night]), query: "?connect=granted" });
      await chooseAtProvider(page, "night-one");
      await atSavedStep2(page);
      assert.equal(await page.locator("[data-connect-picker-host] [data-picker-heading]").count(), 0, "no second picker");
      assert.equal(await page.evaluate(() => document.activeElement?.id), "gk-h2", "focus on the step 2 heading");
      assert.ok(draftId(page), "the draft is saved");
      const d = await storedDraft(page, draftId(page));
      assert.equal(d.entry_path, "connect");
      assert.equal(d.provenance.source_class, "connect");
      assert.equal(d.provenance.coverage_band, "full");
      assert.ok(d.recipe.length >= 8 && d.recipe.every((v) => v >= 0 && v <= 1));

      await page.waitForFunction(() => location.hash === "#step-2");
      await page.goBack();
      await page.waitForFunction(() => document.querySelector("[data-step]:not([hidden])")?.dataset.step === "1");
      const chosen = page.locator("[data-own-chosen]");
      assert.equal(await chosen.isVisible(), true);
      assert.match(await chosen.textContent(), /from your account, read in this browser/);
      assert.match(await chosen.textContent(), /full/);
      assert.equal(await chosen.getByRole("button", { name: "Adjust this window" }).count(), 1);
      assert.equal(await chosen.getByRole("button", { name: "Choose another window" }).count(), 1);
      assert.equal(await page.locator('[data-next="2"]').isDisabled(), false, "the choice is kept");
      assert.ok(await noHScroll(page), "no horizontal scroll at 320 px");

      // Adjust: the shell's picker over the same read data, by keyboard; the choice stays until replaced.
      await tabTo(page, "[data-adjust-window]");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.matches("[data-connect-picker-host] [data-picker-heading]"));
      assert.equal(await page.locator('[data-next="2"]').isDisabled(), false);
      await context.close();
    });

    test("one window: reload and the sign-in return restore the choice; Choose another window reconnects with focus on the panel", async () => {
      const night = syntheticNight({ id: "night-keep" });
      const routes = connectRoutes([night]);
      const { context, page, siteOrigin } = await openMake(browser, site, { ...PHONE, routes, query: "?connect=granted" });
      await chooseAtProvider(page, "night-keep");
      await page.waitForFunction(() => document.querySelector("[data-step]:not([hidden])")?.dataset.step === "2");
      await page.waitForFunction(() => location.hash === "#step-2");
      const id = draftId(page);

      await page.reload();
      await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
      assert.equal(await stepShown(page), 2);
      assert.equal(await page.isVisible("[data-example-band]"), false);

      // Sign-in return: the link carries ?d= and #step-N only; coming back signed in restores it.
      await page.goto(`${siteOrigin}/make/?d=${id}#step-1`);
      await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
      // The page's own click handler fixes the href; the test then follows it itself, so the
      // link's navigation is cancelled (it would race the page.goto below).
      const href = await page.locator("[data-make-signin]").evaluate((a) => { a.addEventListener("click", (e) => e.preventDefault(), { once: true }); a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); return a.getAttribute("href"); });
      assert.equal(decodeURIComponent(new URL(href, siteOrigin).searchParams.get("return_to")), `/make/?d=${id}#step-1`);
      // The email link opens /account/ and S06 sends the visitor to return_to, in this same browser.
      await page.goto(`${siteOrigin}/account/`);
      await page.goto(new URL(decodeURIComponent(new URL(href, siteOrigin).searchParams.get("return_to")), siteOrigin).href);
      await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
      assert.equal(await stepShown(page), 1);
      const chosen = page.locator("[data-own-chosen]");
      assert.equal(await chosen.isVisible(), true);
      assert.match(await chosen.textContent(), /from your account, read in this browser/);
      assert.equal(await chosen.getByRole("button", { name: "Adjust this window" }).count(), 0, "the read data is not kept across a reload");
      assert.equal(await page.locator('button[data-path="connect"]').getAttribute("aria-pressed"), "true");
      await tabTo(page, "[data-change-window]");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.matches("[data-connect-heading]"));
      assert.equal(await page.locator('[data-next="2"]').isDisabled(), false, "the earlier choice stays until a new one is made");
      assert.ok(await noHScroll(page));
      await context.close();
    });

    test("one window in several parts: the shell says so and asks for the part, once", async () => {
      const night = syntheticNight({ id: "night-parts", hours: 8, gaps: [{ at: 3 * 3600, len: 2 * 3600 }] });
      const { context, page } = await openMake(browser, site, { ...PHONE, routes: connectRoutes([night]), query: "?connect=granted" });
      await chooseAtProvider(page, "night-parts");
      await page.waitForFunction(() => document.activeElement?.matches("[data-connect-picker-host] [data-picker-heading]"));
      assert.match(await page.locator("[data-parts-note]").textContent(), /has [2-9] parts with gaps/);
      await tabTo(page, "[data-connect-picker-host] input[type=radio]");
      await page.keyboard.press("Space");
      await tabTo(page, "[data-connect-picker-host] button.ga-btn--primary");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector("[data-step]:not([hidden])")?.dataset.step === "2");
      await context.close();
    });

    test("a window with too few readings: said plainly, nothing chosen, Choose another window reconnects", async () => {
      const night = syntheticNight({ id: "night-few", count: 5 });
      const { context, page } = await openMake(browser, site, { ...PHONE, routes: connectRoutes([night]), query: "?connect=granted" });
      await chooseAtProvider(page, "night-few");
      await page.waitForFunction(() => document.activeElement?.matches("[data-too-few-heading]"));
      assert.equal(await page.locator('[data-next="2"]').isDisabled(), true);
      assert.equal(draftId(page), null, "nothing saved");
      await tabTo(page, "[data-connect-again]");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.matches("[data-connect-heading]"));
      assert.ok(await noHScroll(page));
      await context.close();
    });

    test("no windows: the panel's empty state; nothing chosen; Choose another source returns focus to the Connect card", async () => {
      const { context, page } = await openMake(browser, site, { ...PHONE, routes: connectRoutes([]), query: "?connect=granted" });
      await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "empty");
      assert.equal(await page.locator('[data-next="2"]').isDisabled(), true);
      assert.equal(await page.locator("[data-own-chosen]").isVisible(), false);
      await tabTo(page, "[data-another-source]");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.matches('button[data-path="connect"]'));
      assert.ok(await noHScroll(page));
      await context.close();
    });

    test("consent withdrawn while at the provider: the exchange is refused (consent_required); the panel asks again, nothing is read or chosen", async () => {
      const night = syntheticNight({ id: "night-withdrawn" });
      const routes = connectRoutes([night], {
        "POST /v1/connect/mock/token": { status: 403, json: { error: "consent_required" } },
        "GET /v1/consents/texts": { status: 200, json: { policy_version: "synthetic-1", age_statement: { text: "I am 18 or older.", text_hash: "h-age" }, texts: [{ purpose: "make_artwork", title: "Make artwork from my data (synthetic)", body: "Synthetic consent text.", text_hash: "h-make" }] } },
      });
      const { context, page, log } = await openMake(browser, site, { ...PHONE, routes, query: "?connect=granted" });
      await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "consent");
      assert.match(await page.textContent("#gk-panel-wear"), /consent was withdrawn, so nothing was read/);
      assert.equal(log.filter((r) => r.path.includes("/mock/provider/windows")).length, 0, "no provider data is read");
      assert.equal(await page.locator('[data-next="2"]').isDisabled(), true);
      assert.equal(await page.locator("[data-own-chosen]").isVisible(), false);
      assert.ok(await noHScroll(page));
      await context.close();
    });

    test("coverage and a UTC offset change: the panel says so; the chosen window keeps its coverage band and elapsed duration", async () => {
      // 6 h with five 10-minute gaps (below the split threshold): 86 % coverage, one window.
      const gaps = Array.from({ length: 5 }, (_, i) => ({ at: (i + 1) * 3000, len: 600 }));
      const plain = syntheticNight({ id: "night-plain", hours: 6, endAgoS: 30 * 3600 });
      const tz = syntheticNight({ id: "night-tz", hours: 6, gaps, offsetChangeAt: 3 * 3600 });
      const { context, page } = await openMake(browser, site, { ...PHONE, routes: connectRoutes([tz, plain]), query: "?connect=granted" });
      await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "windows");
      assert.equal(await page.locator("[data-timezone-notice]").count(), 1);
      await chooseAtProvider(page, "night-tz");
      await atSavedStep2(page);
      const d = await storedDraft(page, draftId(page));
      assert.equal(d.provenance.coverage_band, "most", "five 10-minute gaps in 6 h");
      assert.equal(d.provenance.duration_band, (await (async () => {
        // The same elapsed length without an offset change gives the same band.
        const p2 = await openMake(browser, site, { ...PHONE, routes: connectRoutes([plain]), query: "?connect=granted" });
        await chooseAtProvider(p2.page, "night-plain");
        await atSavedStep2(p2.page);
        const d2 = await storedDraft(p2.page, draftId(p2.page));
        await p2.context.close();
        return d2.provenance.duration_band;
      })()));
      assert.doesNotMatch(JSON.stringify(d), /Etc\/UTC|utc_offset|"t":/, "no zone, offset or times in the draft");
      await context.close();
    });

    test("Turnstile unavailable (no sitekey, as live today): no guest session, no server draft; the local draft saves, Back stays on /make/, reload restores", async () => {
      const { context, page, log } = await openMake(browser, site, { ...PHONE, routes: makeRoutes() });
      await importOwn(page, { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });
      await page.waitForFunction(() => location.hash === "#step-2" && /[?&]d=/.test(location.search));
      const id = draftId(page);
      // Back from the first step 2 stays on /make/ (step 1 is its own history entry) and shows the choice.
      await page.goBack();
      await page.waitForFunction(() => document.querySelector("[data-step]:not([hidden])")?.dataset.step === "1");
      assert.equal(new URL(page.url()).pathname, "/make/");
      assert.equal(await page.locator("[data-own-chosen]").isVisible(), true);
      assert.match(await page.locator("[data-own-chosen]").textContent(), /from your file, read in this browser/);
      await page.reload();
      await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
      assert.equal(new URL(page.url()).searchParams.get("d"), id);
      assert.equal(await stepShown(page), 1);
      assert.equal(await page.locator("[data-own-chosen]").isVisible(), true);
      const calls = log.map((r) => `${r.method} ${r.path}`);
      assert.ok(!calls.includes("POST /v1/session/guest"), "no guest session without a Turnstile token");
      assert.ok(!calls.includes("PUT /v1/drafts/current"), "no server draft without a session");
      await context.close();
    });
  });
}
