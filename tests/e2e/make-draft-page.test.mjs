// REL-106 (#48) with REL-102 (#42) and REL-205 (#72) on the real /make/ page: S06's guest draft
// survives reload, Back/Forward and sign-in; S04's connect panel is mounted in #gk-panel-wear
// and takes over on a ?connect= return. An example draft is restored as an example and can
// never reach the order step. Synthetic input only; the API is mocked (lib/make-flow.mjs).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite, settle } from "./lib/harness.mjs";
import { chooseExample, importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const CSV = () => ({ name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });
const UUID = /[?&]d=([0-9a-f-]{36})/;
const stepShown = (page) => page.evaluate(() => Number(document.querySelector("[data-step]:not([hidden])")?.dataset.step));
async function waitDraft(page, step) {
  await page.waitForFunction((s) => /[?&]d=[0-9a-f-]{36}/.test(location.search) && location.hash === `#step-${s}`, step, { timeout: 5000 });
}

test("example draft: Continue saves ?d= and #step-2; reload restores the example on step 2 with its band", async () => {
  const { context, page } = await openMake(browser, site, { reducedMotion: "reduce" });
  assert.doesNotMatch(page.url(), UUID, "no draft before anything is chosen");
  await chooseExample(page, "sleepless");
  await page.click('[data-next="2"]');
  await waitDraft(page, 2);
  await page.reload();
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
  assert.equal(await stepShown(page), 2);
  assert.equal(await page.isVisible("[data-example-band]"), true);
  assert.equal(await page.getAttribute('[data-style="geo"]', "aria-pressed"), "true", "the example's own painter (#35)");
  assert.equal(await page.getAttribute('[data-win="sleepless"]', "aria-selected"), "true", "the same example is restored");
  assert.equal(await page.getAttribute('button[data-path="example"]', "aria-pressed"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "gk-h2", "focus on the restored step's heading");
  await context.close();
});

test("an example draft saved before the engine switch (its style names the example, no recipe) restores that example with its painter (#35)", async () => {
  const { context, page } = await openMake(browser, site, { reducedMotion: "reduce" });
  await chooseExample(page, "marathon");
  await page.click('[data-next="2"]');
  await waitDraft(page, 2);
  const id = new URL(page.url()).searchParams.get("d");
  await page.evaluate((id) => new Promise((res, rej) => {
    const r = indexedDB.open("ga-make");
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const st = r.result.transaction("draft", "readwrite").objectStore("draft"), g = st.get(id);
      g.onerror = () => rej(g.error);
      g.onsuccess = () => { const p = st.put({ ...g.result, style_id: "sleepless", recipe: [], engine_version: "make-preview-1" }); p.onsuccess = () => { r.result.close(); res(); }; p.onerror = () => rej(p.error); };
    };
  }), id);
  await page.reload();
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
  assert.equal(await page.getAttribute('[data-win="sleepless"]', "aria-selected"), "true");
  assert.equal(await page.getAttribute('[data-style="geo"]', "aria-pressed"), "true");
  await context.close();
});

test("Back and Forward move between steps without leaving /make/; focus follows the step heading", async () => {
  const { context, page } = await openMake(browser, site, { reducedMotion: "reduce" });
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await waitDraft(page, 2);
  await page.click('[data-next="3"]');
  await waitDraft(page, 3);
  await page.goBack();
  await page.waitForFunction(() => location.hash === "#step-2");
  assert.equal(await stepShown(page), 2);
  assert.match(page.url(), /\/make\//);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "gk-h2");
  await page.goForward();
  await page.waitForFunction(() => location.hash === "#step-3");
  assert.equal(await stepShown(page), 3);
  await context.close();
});

test("step saves land in order: a slow save for step 3 cannot overwrite the later step 2 in the address", async () => {
  const { context, page } = await openMake(browser, site, { reducedMotion: "reduce" });
  // Test hook: delay the completion of the next draft write by `__slowNextSave` ms (a slow disk).
  await page.evaluate(() => {
    const d = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete");
    Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
      configurable: true,
      get() { return d.get.call(this); },
      set(fn) {
        const ms = window.__slowNextSave;
        if (ms && this.mode === "readwrite") { window.__slowNextSave = 0; d.set.call(this, (e) => setTimeout(() => fn.call(this, e), ms)); }
        else d.set.call(this, fn);
      },
    });
  });
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await waitDraft(page, 2);
  await page.evaluate(() => { window.__slowNextSave = 800; });
  await page.click('[data-next="3"]');
  await page.click('[data-go="2"]');
  assert.equal(await stepShown(page), 2);
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => location.hash), "#step-2", "the address follows the last step change");
  await page.reload();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  assert.equal(await stepShown(page), 2);
  await context.close();
});

test("own data: the imported window's recipe is the draft; reload restores it with no example band, and an own capture can reach step 5", async () => {
  const { context, page } = await openMake(browser, site, { reducedMotion: "reduce" });
  await importOwn(page, CSV());
  await waitDraft(page, 2);
  const stored = await page.evaluate(() => new Promise((res) => {
    const id = new URLSearchParams(location.search).get("d");
    const r = indexedDB.open("ga-make");
    r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").get(id); g.onsuccess = () => res(g.result); };
  }));
  assert.equal(stored.entry_path, "import");
  assert.equal(stored.is_sample, false);
  assert.ok(stored.recipe.length >= 8 && stored.recipe.every((v) => v >= 0 && v <= 1), "normalised recipe only");
  assert.doesNotMatch(JSON.stringify(stored), /synthetic\.csv|"time"|"value"/i, "no file name or column name in the draft");
  await page.reload();
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
  assert.equal(await stepShown(page), 2);
  assert.equal(await page.isVisible("[data-example-band]"), false);
  await page.click('[data-next="3"]');
  await page.click("[data-capture]");
  await page.click('[data-next="4"]');
  assert.equal(await page.isDisabled('[data-next="5"]'), false);
  await context.close();
});

test("sign-in returns to the guest draft: the link carries ?d= and #step-N only; coming back signed in restores it", async () => {
  const { context, page } = await openMake(browser, site, { reducedMotion: "reduce" });
  await importOwn(page, CSV());
  await waitDraft(page, 2);
  const id = UUID.exec(page.url())[1];
  await page.click('[data-go="1"]');
  await waitDraft(page, 1);
  await page.click("[data-make-signin]");
  await page.waitForURL(/\/account\//);
  const back = new URL(page.url()).searchParams.get("return_to");
  assert.equal(back, `/make/?d=${id}#step-1`);
  // /account/ sends the browser to return_to after the code is verified (S06 account.ts
  // afterSignIn → safeReturnTo); follow it the same way in the same browser.
  await page.goto(new URL(back, page.url()).href);
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
  assert.equal(await stepShown(page), 1);
  assert.equal(await page.getAttribute('button[data-path="import"]', "aria-pressed"), "true");
  assert.equal(await page.isDisabled('[data-next="2"]'), false, "the restored own window is chosen");
  await context.close();
});

test("an example draft asked for at step 5 resumes at step 3 at most, and cannot be ordered", async () => {
  const { context, page } = await openMake(browser, site, { reducedMotion: "reduce" });
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await waitDraft(page, 2);
  const id = UUID.exec(page.url())[1];
  await page.evaluate((d) => { location.hash = ""; history.replaceState(null, "", `/make/?d=${d}#step-5`); }, id);
  await page.reload();
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored");
  assert.ok((await stepShown(page)) <= 3);
  await page.click('[data-go="3"]');
  await page.click("[data-capture]");
  await page.click('[data-next="4"]');
  assert.equal(await page.isDisabled('[data-next="5"]'), true);
  await page.click('[data-go="5"]');
  assert.notEqual(await stepShown(page), 5);
  await context.close();
});

test("a draft id this browser does not hold shows S06's other-device state, not someone else's piece", async () => {
  const { context, page } = await openMake(browser, site, { query: "?d=00000000-0000-4000-8000-000000000000#step-3" });
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "other_device");
  assert.match(await page.textContent("[data-draft-notice]"), /Return to your original tab/);
  // A screen of its own: no step is shown with it. "Start a new piece here" opens a clean step 1.
  assert.equal(await page.locator("[data-step]:visible").count(), 0);
  assert.deepEqual(await page.$$eval("h1", (e) => e.filter((x) => x.checkVisibility()).length), 1);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H1");
  await page.getByRole("link", { name: "Start a new piece here" }).click();
  await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "fresh");
  assert.equal(await stepShown(page), 1);
  assert.equal(new URL(page.url()).search, "");
  await context.close();
});

test("own piece started on someone else's ?d= link: the notice goes, the address gets a new id, reload and the sign-in return bring the piece back; an example there is not saved", async () => {
  const foreign = "00000000-0000-4000-8000-000000000000";
  const { context, page } = await openMake(browser, site, { query: `?d=${foreign}#step-3`, routes: { guest: true }, reducedMotion: "reduce" });
  const puts = [];
  page.on("request", (r) => { if (r.method() === "PUT") puts.push(r.postData() ?? ""); });
  const state = (s) => page.waitForFunction((s) => document.querySelector("[data-ga-make]")?.dataset.draftState === s, s);
  await state("other_device");
  await page.click('[data-go="1"]'); // the step bar leaves the notice
  assert.equal(await page.isVisible("[data-draft-notice]"), false);
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await page.waitForTimeout(300);
  assert.equal(new URL(page.url()).searchParams.get("d"), foreign, "an example changes nothing");
  assert.match(await page.textContent("[data-draft-notice]"), /Return to your original tab/);
  await page.click('[data-go="1"]');

  await importOwn(page, CSV());
  await page.waitForFunction((f) => location.hash === "#step-2" && /[?&]d=[0-9a-f-]{36}/.test(location.search) && !location.search.includes(f), foreign, { timeout: 5000 });
  assert.equal((await page.textContent("[data-draft-notice]")).trim(), "");
  assert.equal(await page.evaluate(() => document.querySelector("[data-ga-make]").dataset.draftState), "fresh");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "gk-h2", "focus stays on the step heading");
  const id = UUID.exec(page.url())[1];
  await page.click('[data-next="3"]');
  await waitDraft(page, 3);
  await page.click("[data-capture]");
  // Asked again until it is true: waitForFunction takes a promise itself for a yes.
  const captureSaved = () => page.evaluate((d) => new Promise((res) => {
    const r = indexedDB.open("ga-make");
    r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").get(d); g.onsuccess = () => { r.result.close(); res(!!g.result?.capture_id); }; };
  }), id);
  for (let i = 0; !(await captureSaved()); i++) { assert.ok(i < 100, "the capture is saved"); await page.waitForTimeout(50); }

  await page.reload();
  await state("restored");
  assert.equal(await stepShown(page), 3);
  assert.equal(await page.textContent("[data-cap-count]"), "1", "the capture is back");
  await page.click('[data-go="1"]');
  await waitDraft(page, 1);
  await page.click("[data-make-signin]");
  await page.waitForURL(/\/account\//);
  const back = new URL(page.url()).searchParams.get("return_to");
  assert.equal(back, `/make/?d=${id}#step-1`);
  await page.goto(new URL(back, page.url()).href);
  await state("restored");
  assert.ok(puts.length > 0 && !puts.some((b) => b.includes(foreign)), "the other person's id was never sent");
  await context.close();
});

test("?connect= return: the Connect path is chosen, S04's panel mounts and removes the parameter", async () => {
  const { context, page } = await openMake(browser, site, {
    query: "?connect=granted",
    routes: { "POST /v1/connect/google_health/token": { status: 401, json: { error: "unauthenticated" } } },
  });
  await page.waitForFunction(() => !!document.querySelector("#gk-panel-wear")?.dataset.connectState);
  assert.equal(await page.getAttribute('button[data-path="connect"]', "aria-pressed"), "true");
  await page.waitForFunction(() => !new URLSearchParams(location.search).has("connect"));
  assert.notEqual(await page.getAttribute("#gk-panel-wear", "data-connect-state"), "loading");
  await settle(page, 100);
  await context.close();
});
