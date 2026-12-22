// /make/ picker mount (#50, #201): the shell hands an imported file's windows to S04's shared
// picker once, asks for a deliberate choice when there are several, keeps trim reachable by
// keyboard, shows coverage at 320 px, keeps the data's UTC offsets after Back, and clears a
// window chosen from an earlier file once a new file is read. Synthetic data and mocks only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite, settle } from "./lib/harness.mjs";
import { importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

/** Two synthetic nights a day apart, five hours each, timestamps at UTC+01:00. */
function twoNights() {
  const rows = ["time,value"];
  for (const day of [0, 1]) for (let i = 0; i < 300; i++) {
    const t = new Date(Date.UTC(2026, 0, 1 + day, 22) + i * 60000);
    rows.push(t.toISOString().replace(/\.\d+Z$/, "+01:00") + "," + (50 + 10 * Math.sin(i / 20)).toFixed(2));
  }
  return { name: "two-nights.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
}
const PICK = "[data-picker-host]";
const go = (page) => page.locator(`${PICK} button`, { hasText: "Make the artwork" });
const radios = (page) => page.locator(`${PICK} input[type=radio]`);
const phone = () => openMake(browser, site, { routes: { guest: true }, viewport: { width: 320, height: 640 }, hasTouch: true });
async function readFile(page, file) {
  if ((await page.getAttribute('button[data-path="import"]', "aria-pressed")) !== "true") await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", file);
  await go(page).waitFor({ timeout: 15000 });
  await settle(page, 100);
}

test("320 px, touch: two windows mount once in the shared picker, none chosen; coverage shows without sideways scroll; trim is reachable by keyboard once a window is chosen", async () => {
  const { context, page } = await phone();
  await readFile(page, twoNights());
  assert.equal(await page.locator(`${PICK} .gk-picker`).count(), 1, "one picker, in the import picker host");
  assert.equal(await page.locator("[data-connect-picker-host] .gk-picker").count(), 0);
  assert.equal(await radios(page).count(), 3, "two nights and the whole file");
  assert.deepEqual(await radios(page).evaluateAll((rs) => rs.map((r) => r.checked)), [false, false, false], "several windows: nothing is chosen for the visitor");
  assert.equal(await go(page).isDisabled(), true);
  assert.match(await page.textContent(`${PICK} .gk-picker-why`), /Choose a window first/);
  assert.equal(await page.isDisabled('[data-next="2"]'), true, "the step stays put until a window is chosen");
  const metas = await page.locator(`${PICK} .gk-win-meta`).allTextContents();
  assert.equal(metas.length, 3);
  for (const m of metas) assert.match(m, /\S/, "each window states its duration and coverage");
  assert.equal(await page.locator(`${PICK} .gk-win-meta`).first().isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, "no sideways scroll at 320 px");

  await radios(page).nth(1).focus();
  await page.keyboard.press("Space");
  await settle(page, 100);
  assert.equal(await go(page).isDisabled(), false);
  const order = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    order.push(await page.evaluate(() => { const a = document.activeElement; return a.dataset.trim ? "range:" + a.dataset.trim : a.dataset.trimStep ? "step:" + a.dataset.trimStep : (a.textContent || "").trim(); }));
  }
  assert.deepEqual(order, ["range:start", "step:start:1", "range:end", "step:end:-1", "Reset trim", "Make the artwork"], "trim, reset and continue follow the choice in Tab order");
  const before = await page.$eval(`${PICK} [data-trim=start]`, (r) => r.value);
  await page.focus(`${PICK} [data-trim-step="start:1"]`);
  await page.keyboard.press("Enter");
  assert.notEqual(await page.$eval(`${PICK} [data-trim=start]`, (r) => r.value), before, "Later moves the start by keyboard");
  await context.close();
});

test("one readable window from a file: Make the artwork advances to step 2 exactly once", async () => {
  const { context, page } = await phone();
  await readFile(page, { name: "one.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(300)) });
  const historyBefore = await page.evaluate(() => history.length);
  if (!(await radios(page).first().isChecked())) await radios(page).first().check();
  await go(page).click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await settle(page, 400);
  assert.equal(await page.evaluate(() => location.hash), "#step-2");
  assert.equal(await page.evaluate(() => history.length), historyBefore + 1, "one history entry: no second advance");
  assert.equal(await page.locator('[data-step]:not([hidden])').count(), 1);
  await context.close();
});

test("the data's UTC offsets survive a step back: the chosen window's times read the same after Back and Adjust this window", async () => {
  const { context, page } = await phone();
  await readFile(page, twoNights());
  await radios(page).nth(1).check();
  await settle(page, 100);
  const detail = await page.textContent(`${PICK} .gk-picker-detail dl`);
  assert.match(detail, /\+0?1/, "the file's +01:00 offset is shown, not the device's zone");
  const when = await page.locator(`${PICK} .gk-win-when`).nth(1).textContent();
  await go(page).click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await page.goBack();
  await page.waitForSelector('[data-step="1"]:not([hidden])');
  await page.waitForSelector("[data-own-chosen]:not([hidden])");
  const words = await page.textContent("[data-chosen-words]");
  assert.equal(await page.isDisabled('[data-next="2"]'), false, "Back keeps the intentional window");
  await page.click("[data-adjust-window]");
  await go(page).waitFor();
  assert.equal(await page.locator(`${PICK} .gk-win-when`).nth(1).textContent(), when, "the same local times");
  await radios(page).nth(1).check();
  await settle(page, 100);
  assert.equal(await page.textContent(`${PICK} .gk-picker-detail dl`), detail, "the same offsets and zone");
  assert.equal(await page.textContent("[data-chosen-words]"), words);
  await context.close();
});

test("Adjust this window reopens the picker on the window already chosen, with its trim; continuing unchanged keeps it", async () => {
  const { context, page } = await phone();
  await readFile(page, twoNights());
  const trims = () => page.locator(`${PICK} [data-trim]`).evaluateAll((rs) => rs.map((r) => [r.value, r.getAttribute("aria-valuetext")]));
  await radios(page).nth(1).check();
  const whole = await trims();
  await page.click(`${PICK} [data-trim-step="start:1"]`);
  await page.click(`${PICK} [data-trim-step="start:1"]`);
  await page.click(`${PICK} [data-trim-step="end:-1"]`);
  const trimmed = await trims();
  assert.notDeepEqual(trimmed, whole);
  await go(page).click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  for (let i = 0; i < 2; i++) {
    await page.click('[data-go="1"]');
    await page.click("[data-adjust-window]");
    await go(page).waitFor();
    assert.deepEqual(await radios(page).evaluateAll((rs) => rs.map((r) => r.checked)), [false, true, false]);
    assert.deepEqual(await trims(), trimmed, "the trim is as it was left");
    assert.equal(await go(page).isDisabled(), false);
    await go(page).click();
    await page.waitForSelector('[data-step="2"]:not([hidden])');
  }
  await context.close();
});

test("Back pressed before the first draft save finishes returns to step 1, not to the page before /make/", async () => {
  const { context, page } = await phone();
  await readFile(page, twoNights());
  // Hold every IndexedDB open: the save cannot finish until the test lets it.
  await page.evaluate(() => {
    const real = indexedDB.open.bind(indexedDB), held = [];
    window.__release = () => { IDBFactory.prototype.open = window.__realOpen; held.splice(0).forEach((f) => f()); };
    window.__realOpen = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...a) {
      const fake = {};
      held.push(() => { const r = real(...a); for (const k of ["onsuccess", "onerror", "onupgradeneeded", "onblocked"]) r[k] = (e) => { Object.defineProperty(fake, "result", { configurable: true, get: () => r.result }); fake[k]?.(e); }; });
      return fake;
    };
  });
  await radios(page).nth(1).check();
  await go(page).click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  assert.deepEqual(await page.evaluate(() => [location.hash, new URL(location.href).searchParams.has("d")]), ["#step-2", false], "the entry exists at once and names no unsaved draft");
  await page.goBack();
  await page.waitForSelector('[data-step="1"]:not([hidden])');
  assert.equal(new URL(page.url()).pathname, "/make/");
  assert.equal(await page.isVisible("[data-own-chosen]"), true);
  await page.evaluate(() => window.__release());
  await page.waitForFunction(() => new URL(location.href).searchParams.has("d"));
  assert.equal(await page.evaluate(() => location.hash), "#step-1", "the late save names the draft on the entry shown and moves nothing");
  const id = await page.evaluate(() => new URL(location.href).searchParams.get("d"));
  await page.goForward();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  assert.equal(await page.evaluate(() => new URL(location.href).searchParams.get("d")), id, "the entry made before the save is named when it is shown");
  await page.reload();
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
  assert.equal(await page.isVisible('[data-step="2"]'), true);
  await context.close();
});

test("a new file read clears the window chosen from the previous file; a file that cannot be read keeps it", async () => {
  const { context, page } = await phone();
  await importOwn(page, twoNights());
  await page.click('[data-go="1"]');
  await page.waitForSelector("[data-own-chosen]:not([hidden])");
  await page.getByRole("button", { name: "Choose another file" }).click();
  await page.setInputFiles("#gk-import-file", { name: "no-numbers.csv", mimeType: "text/csv", buffer: Buffer.from("time,value\nnone,none\n") });
  await page.waitForFunction(() => /No usable signal|could not read/i.test(document.querySelector("[data-import-host] [role=alert]")?.textContent || ""), null, { timeout: 15000 });
  assert.equal(await page.isDisabled('[data-next="2"]'), false, "an unreadable file leaves the earlier window chosen");
  const first = await page.textContent("[data-chosen-words]");

  await readFile(page, { name: "shorter.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(40)) });
  assert.equal(await page.isDisabled('[data-next="2"]'), true, "the earlier file's window is no longer chosen");
  assert.match(await page.textContent("[data-cont1]"), /choose one window/i);
  assert.equal(await page.locator("[data-own-chosen]:not([hidden])").count(), 0, "no stale summary or Adjust button for the old file");
  if (!(await radios(page).first().isChecked())) await radios(page).first().check();
  await go(page).click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await page.click('[data-go="1"]');
  assert.notEqual(await page.textContent("[data-chosen-words]"), first, "the new window is the one chosen");
  await context.close();
});
