// REL-603 (#96): consumer routes on phones. No horizontal overflow at
// 320×568 and 390×844 with touch, no wallet bundle requested, and on /make/
// the current step stays visible in the step bar after each step change.
// Network mocked; the import uses generated synthetic CSV.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, openPage, serveSite, settle, PROD_HOST, mockApi } from "./lib/harness.mjs";
import { importOwn, syntheticCsv, CONSENTED } from "./lib/make-flow.mjs";

const BUDGET = JSON.parse(readFileSync(fileURLToPath(new URL("../../perf-budget.json", import.meta.url)), "utf8"));
const ROUTES = BUDGET.consumer.routes;
const SIZES = [{ width: 320, height: 568 }, { width: 390, height: 844 }];

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

for (const vp of SIZES) {
  test(`${vp.width}×${vp.height}: every consumer route fits the width and loads no wallet bundle`, { timeout: 120_000 }, async () => {
    const { context, page, siteLog } = await openPage(browser, { api: mockApi(CONSENTED), siteOrigin: origin(), viewport: vp, hasTouch: true });
    const bad = [];
    for (const route of ROUTES) {
      await page.goto(origin() + route, { waitUntil: "load" });
      await settle(page, 250);
      const over = await page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        const wide = [...document.querySelectorAll("body *")].filter((el) => {
          const r = el.getBoundingClientRect();
          if (!r.width || getComputedStyle(el).position === "fixed") return false;
          // Children of a horizontally scrolling or clipping ancestor are fine.
          for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            const ox = getComputedStyle(p).overflowX;
            if (ox === "auto" || ox === "scroll" || ox === "hidden" || ox === "clip") return false;
          }
          return r.right > w + 1;
        }).slice(0, 3).map((el) => el.tagName.toLowerCase() + (el.className ? "." + String(el.className).split(" ")[0] : ""));
        return { scroll: document.documentElement.scrollWidth - w, wide };
      });
      if (over.scroll > 0 || over.wide.length) bad.push(`${route}: +${over.scroll}px ${over.wide.join(" ")}`);
    }
    const wallet = siteLog.filter((r) => BUDGET.consumer.forbidden_scripts.includes(r.path)).map((r) => r.path);
    assert.deepEqual(bad, []);
    assert.deepEqual(wallet, []);
    await context.close();
  });
}

test("320 px: the landing HUD is not clipped by the 100vh field", async () => {
  const { context, page } = await openPage(browser, { api: mockApi(CONSENTED), siteOrigin: origin(), viewport: { width: 320, height: 568 }, hasTouch: true });
  await page.goto(origin() + "/");
  await settle(page);
  const clipped = await page.evaluate(() => {
    const field = document.querySelector(".gl-field");
    const hud = document.querySelector(".gl-hud");
    if (!field || !hud) return [];
    const f = field.getBoundingClientRect();
    return [...hud.querySelectorAll("a, button, h1, p")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.height && r.bottom > f.bottom + 1;
    }).map((el) => el.textContent.trim().slice(0, 30));
  });
  assert.deepEqual(clipped, []);
  await context.close();
});

for (const vp of SIZES) {
  test(`${vp.width}: on /make/ the current step is in view in the step bar after each change`, async () => {
    const { context, page } = await openPage(browser, { api: mockApi(CONSENTED), siteOrigin: origin(), viewport: vp, hasTouch: true, reducedMotion: "reduce" });
    await page.goto(origin() + "/make/");
    await settle(page);
    // Walk forward with each step's own Continue button, then jump back and
    // forward from the step bar; after every change the current step button
    // must sit inside the step bar's visible box.
    const seen = new Set();
    const check = async (label) => {
      const vis = await page.evaluate(() => {
        const nav = document.querySelector(".gk-stepnav").getBoundingClientRect();
        const b = document.querySelector('[data-go][aria-current="step"]');
        const r = b.getBoundingClientRect();
        return { step: b.dataset.go, inView: r.left >= nav.left - 1 && r.right <= nav.right + 1 };
      });
      seen.add(vis.step);
      assert.equal(vis.inView, true, `${label}: step ${vis.step} visible at ${vp.width}`);
    };
    await check("start");
    // Step 5 is for your own data only (an example cannot be ordered), so walk with an import.
    await importOwn(page, { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });
    await check("next 2");
    for (const n of ["3", "4", "5"]) {
      if (n === "4") await page.click("[data-capture]");
      await page.click(`[data-next="${n}"]`);
      await settle(page, 150);
      await check(`next ${n}`);
    }
    for (const s of ["1", ...seen].reverse()) {
      await page.evaluate((x) => document.querySelector(`[data-go="${x}"]`).click(), s);
      await settle(page, 150);
      await check(`go ${s}`);
    }
    assert.equal(seen.size, 5, `reached steps ${[...seen]}`);
    await context.close();
  });
}

test("without ga-auth.js in the layout, a maker still gets the notification bell and the account slot", async () => {
  const { mockApi } = await import("./lib/harness.mjs");
  const api = mockApi({
    ...CONSENTED,
    "GET /v1/me": { status: 200, json: { user: { id: 7, address: "0x0", handle: "synthetic-maker", bio: null, avatar_url: null } } },
    "GET /v1/notifications": { status: 200, json: { notifications: [], next_cursor: null, unread: 2 } },
  });
  const { context, page, siteLog } = await openPage(browser, { api: mockApi(CONSENTED), siteOrigin: origin(), api });
  await page.goto(origin() + "/dashboard/");
  await assert.doesNotReject(page.locator("#ga-bell").waitFor({ state: "attached", timeout: 3000 }));
  await page.waitForFunction(() => document.body.dataset.gaSignedIn === "maker");
  assert.equal(siteLog.filter((r) => r.path === "/assets/js/ga-auth.js").length, 0);
  await context.close();
});
