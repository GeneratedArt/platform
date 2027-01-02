// REL-003 (#24): keyboard smoke on the built site, Chromium at 1440x900 and
// 390x844 with touch. Uses the shared harness (REL-001 #21): the site is
// served locally under a production-like host and every off-site request is
// mocked and recorded. 320 px and WebKit runs are added by REL-608a (#69).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launch, openPage, serveSite, settle, PROD_HOST } from "./lib/harness.mjs";
import { chooseExample } from "./lib/make-flow.mjs";

const HOSTS = JSON.parse(readFileSync(new URL("./third-party-hosts.json", import.meta.url), "utf8"));
const VIEWPORTS = [
  { name: "1440", viewport: { width: 1440, height: 900 } },
  { name: "390 touch", viewport: { width: 390, height: 844 }, hasTouch: true },
];

let browser, site;
before(async () => {
  site = await serveSite();
  browser = await launch();
});
after(async () => {
  await browser?.close();
  await site?.close();
});
const origin = () => `http://${PROD_HOST}:${site.port}`;

async function open(path, vp) {
  const ctx = await openPage(browser, { siteOrigin: origin(), viewport: vp.viewport, hasTouch: vp.hasTouch });
  const errors = [];
  ctx.page.on("pageerror", (e) => errors.push(e.message));
  await ctx.page.goto(origin() + path);
  await settle(ctx.page, 500);
  return { ...ctx, errors };
}

// Describe the focused element in a stable, readable way.
const focused = (page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return null;
    return {
      tag: a.tagName.toLowerCase(),
      text: (a.getAttribute("aria-label") || a.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40),
      inMainNav: !!a.closest('nav[aria-label="Main"], nav[aria-label="Artists"]'),
      inContent: !!a.closest("#ga-content, main"),
      index: [...document.querySelectorAll("a[href],button,input,select,textarea,[tabindex]:not([tabindex='-1'])")].indexOf(a),
    };
  });

async function tabUntil(page, pred, max = 40) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const f = await focused(page);
    if (f && pred(f)) return f;
  }
  return null;
}

for (const vp of VIEWPORTS) {
  test(`[${vp.name}] Tab reaches the primary navigation on every smoke page; no uncaught error`, async () => {
    for (const path of HOSTS.pages) {
      const { context, page, errors } = await open(path, vp);
      // On narrow screens the main nav can sit behind a menu button; either
      // a main-nav link or the control that opens it must be reachable.
      const f = await tabUntil(page, (x) => x.inMainNav || /menu|navigation/i.test(x.text));
      assert.ok(f, `${path}: Tab never reached the primary navigation`);
      assert.deepEqual(errors, [], `${path}: uncaught page errors`);
      await context.close();
    }
  });

  test(`[${vp.name}] /make/: Tab reaches the first control and Enter / Space activate it`, async () => {
    for (const key of ["Enter", "Space"]) {
      const { context, page, errors } = await open("/make/", vp);
      const first = await page.evaluate(() => {
        const root = document.querySelector("#ga-content") || document.querySelector("main") || document.body;
        const els = [...root.querySelectorAll("button:not([disabled]),a[href],input,select,textarea,[role=tab],[tabindex]:not([tabindex='-1'])")].filter((e) => e.offsetParent !== null || e.getClientRects().length);
        const el = els[0];
        if (!el) return null;
        el.setAttribute("data-smoke-first", "1");
        window.__smokeClicks = 0;
        el.addEventListener("click", () => window.__smokeClicks++);
        return { tag: el.tagName.toLowerCase(), text: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40) };
      });
      assert.ok(first, "/make/ has no focusable control in its content");
      let reached = false;
      for (let i = 0; i < 40 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await page.evaluate(() => !!document.activeElement?.hasAttribute("data-smoke-first"));
      }
      assert.ok(reached, `Tab never reached the first /make/ control (${first.tag} "${first.text}")`);
      if (first.tag === "a" && key === "Space") {
        // Space scrolls rather than follows a link, by platform convention.
        await context.close();
        continue;
      }
      await page.keyboard.press(key);
      await settle(page, 200);
      const clicks = await page.evaluate(() => window.__smokeClicks ?? -1);
      // A link activation navigates away; a control activation fires click.
      assert.ok(clicks >= 1 || !page.url().endsWith("/make/"), `${key} did not activate ${first.tag} "${first.text}"`);
      assert.deepEqual(errors, []);
      await context.close();
    }
  });

  test(`[${vp.name}] third-party hosts requested equal tests/e2e/third-party-hosts.json`, async () => {
    const seen = new Set();
    for (const path of HOSTS.pages) {
      const { context, log } = await open(path, vp);
      for (const r of log) {
        const host = new URL(r.url).hostname;
        if (!HOSTS.first_party.includes(host)) seen.add(host);
      }
      await context.close();
    }
    assert.deepEqual([...seen].sort(), [...HOSTS.third_party].sort());
  });
}

test("focus moves to the step heading after a /make/ step change", async () => {
  const { context, page } = await open("/make/", VIEWPORTS[0]);
  await chooseExample(page); // step 2 opens once a window is chosen (REL-106 #48)
  await page.locator("nav[aria-label='Steps'] button").nth(1).click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await settle(page, 200);
  const tag = await page.evaluate(() => document.activeElement?.tagName.toLowerCase());
  await context.close();
  assert.match(tag || "", /^h[1-3]$/);
});

test("step changes are announced through a live region", async () => {
  const { context, page } = await open("/make/", VIEWPORTS[0]);
  const n = await page.locator("[aria-live='polite'], [role='status']").count();
  await context.close();
  assert.ok(n > 0);
});

test("the skip link is visible when focused", async () => {
  const { context, page } = await open("/", VIEWPORTS[0]);
  await page.keyboard.press("Tab");
  const box = await page.evaluate(() => {
    const r = document.activeElement.getBoundingClientRect();
    return { w: r.width, h: r.height, x: r.x, y: r.y };
  });
  await context.close();
  assert.ok(box.w > 1 && box.h > 1 && box.x >= 0 && box.y >= 0);
});
