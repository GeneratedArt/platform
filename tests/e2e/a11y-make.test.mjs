// REL-602 (#38) on /make/: focus after re-render and step change, real tab
// and listbox keyboard patterns, live announcements, 44 px targets on
// phones, reduced-motion scrub and capture, artwork descriptions.
// All input is synthetic: generated CSV text, no real signal.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, openPage, serveSite, settle, PROD_HOST } from "./lib/harness.mjs";
import { smallTargets } from "./lib/a11y-probes.mjs";
import { axeViolations } from "./lib/axe.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const url = (q = "") => `http://${PROD_HOST}:${site.port}/make/${q}`;

/** A generated series: a slow wave plus deterministic jitter. No real data. */
function syntheticCsv(n = 400) {
  const rows = ["time,value"];
  const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
  for (let i = 0; i < n; i++) rows.push(`${new Date(t0 + i * 60000).toISOString()},${(50 + 20 * Math.sin(i / 25) + ((i * 7919) % 13) - 6).toFixed(2)}`);
  return rows.join("\n");
}
const CSV_NO_NUMBERS = "time,label\n2026-01-01T00:00:00Z,a\n2026-01-01T00:01:00Z,b\n2026-01-01T00:02:00Z,c\n2026-01-01T00:03:00Z,d\n";

async function open(opts = {}) {
  const o = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, viewport: { width: 1280, height: 900 }, ...opts });
  // Plain http on a non-localhost name is not a secure context, so crypto.randomUUID (S06's
  // draft ids) is missing here; production is HTTPS. Supplied as openMake does (make-flow.mjs).
  await o.context.addInitScript(() => {
    if (typeof crypto.randomUUID === "function") return;
    crypto.randomUUID = () => {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
      const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
  });
  await o.page.goto(url());
  await settle(o.page, 300);
  return o;
}
const live = (page, kind) => page.evaluate((k) => document.getElementById(k === "alert" ? "ga-alert" : "ga-status").textContent, kind);
async function waitLive(page, kind, re) {
  await page.waitForFunction(([k, src]) => new RegExp(src).test(document.getElementById(k === "alert" ? "ga-alert" : "ga-status").textContent), [kind, re.source], { timeout: 4000 });
  return live(page, kind);
}
/** Import path (REL-106 #48 with S04's import panel and picker): choose the card, give the file. */
async function importText(page, name, text) {
  if ((await page.getAttribute('button[data-path="import"]', "aria-pressed")) !== "true") await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", { name, mimeType: "text/csv", buffer: Buffer.from(text) });
}
/** Import a generated CSV and continue from the picker with its first window: lands on step 2. */
async function importOwn(page) {
  await importText(page, "synthetic.csv", syntheticCsv());
  await page.locator("[data-picker-host] button", { hasText: "Make the artwork" }).waitFor({ timeout: 15000 });
  const radios = page.locator('[data-picker-host] input[type="radio"]');
  if (!(await radios.first().isChecked())) await radios.first().check();
  await page.locator("[data-picker-host] button", { hasText: "Make the artwork" }).click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
}
/** Example path: choose the card and one example; nothing is chosen before this. */
async function chooseExample(page, id = "marathon") {
  await page.click('button[data-path="example"]');
  await page.click(`[data-win="${id}"]`);
}

test("keyboard: Tab into the example list, Down twice, Enter keeps focus on the same option after re-render", async () => {
  const { context, page } = await open();
  await page.click('button[data-path="example"]');
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate(() => document.activeElement?.getAttribute("role") === "option")) break;
  }
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("role")), "option", "reached the listbox with Tab");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const key = await page.evaluate(() => document.activeElement.dataset.focusKey);
  await page.keyboard.press("Enter");
  await settle(page, 100);
  const after = await page.evaluate(() => ({ key: document.activeElement.dataset.focusKey, sel: document.activeElement.getAttribute("aria-selected"), tag: document.activeElement.tagName }));
  assert.equal(after.key, key);
  assert.equal(after.sel, "true");
  assert.notEqual(after.tag, "BUTTON");
  assert.match(await waitLive(page, "status", /chosen/), /chosen/);
  await context.close();
});

test("Continue moves focus to the next step's h1, names the step in the title; one <main>", async () => {
  const { context, page } = await open();
  assert.equal(await page.locator("main").count(), 1);
  await chooseExample(page);
  await page.click('[data-next="2"]');
  const f = await page.evaluate(() => ({ id: document.activeElement.id, tag: document.activeElement.tagName, title: document.title }));
  assert.deepEqual([f.id, f.tag], ["gk-h2", "H1"]);
  assert.match(f.title, /^2 of 5 · Choose a painter, not a setting — /);
  assert.equal(await page.locator('[data-go="2"][aria-current="step"]').count(), 1);
  await context.close();
});

test("asking for a later step says why instead of clamping silently", async () => {
  const { context, page } = await open();
  await page.click('[data-go="4"]');
  assert.match(await waitLive(page, "alert", /window/), /Step 4 opens after you choose a window\. Choose one of the three ways in first\./);
  await chooseExample(page);
  await page.click('[data-go="4"]');
  assert.match(await waitLive(page, "alert", /capture/), /after you take a capture/);
  await context.close();
});

test("import: a file with no numbers raises one alert in the import panel; a generated CSV is announced once chosen", async () => {
  const { context, page } = await open();
  await importText(page, "no-numbers.csv", CSV_NO_NUMBERS);
  await page.waitForFunction(() => /No usable signal|could not read/i.test(document.querySelector("[data-import-host] [role=alert]")?.textContent || ""), null, { timeout: 15000 });
  assert.equal(await page.isDisabled('[data-next="2"]'), true, "no window, so Continue stays disabled");
  await page.locator("[data-import-host] button", { hasText: "Choose another file" }).click();
  await importOwn(page);
  assert.match(await waitLive(page, "status", /chosen/), /Your window is chosen\. Your data stays in this browser\./);
  await context.close();
});

test("entry: three cards in the Tab order, none pressed; Enter presses one and focus lands on its panel heading", async () => {
  const { context, page } = await open();
  assert.equal(await page.locator("[role=tablist], [role=tab]").count(), 0);
  const cards = await page.$$eval("button[data-path]", (els) => els.map((e) => [e.dataset.path, e.getAttribute("aria-pressed")]));
  assert.deepEqual(cards, [["connect", "false"], ["import", "false"], ["example", "false"]]);
  assert.equal(await page.isDisabled('[data-next="2"]'), true);
  assert.match(await page.textContent("[data-cont1]"), /Choose one of the three ways in first\./);
  const order = [];
  for (let i = 0; i < 60 && order.length < 3; i++) {
    await page.keyboard.press("Tab");
    const p = await page.evaluate(() => document.activeElement?.dataset?.path || null);
    if (p && !order.includes(p)) order.push(p);
  }
  assert.deepEqual(order, ["connect", "import", "example"]);
  await page.keyboard.press("Enter");
  const f = await page.evaluate(() => ({ text: document.activeElement.textContent, inPanel: !!document.activeElement.closest('[data-path-panel="example"]') }));
  assert.ok(f.inPanel, "focus moved into the example panel");
  assert.match(f.text, /Choose an example/);
  assert.equal(await page.getAttribute('button[data-path="example"]', "aria-pressed"), "true");
  assert.equal(await page.locator('[role=option][aria-selected="true"]').count(), 0, "no example is preselected");
  await context.close();
});

for (const width of [390, 320]) {
  test(`at ${width}px with touch: every interactive element on /make/ step 1 is at least 44 × 44 and nothing scrolls sideways`, async () => {
    const { context, page } = await open({ viewport: { width, height: 800 }, hasTouch: true });
    const bad = await page.evaluate(smallTargets, "[data-ga-make]");
    assert.deepEqual(bad, []);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(sideways <= 0, `scrolls sideways by ${sideways}px`);
    await context.close();
  });
}

const FORBIDDEN = /\d|bpm|heart|sleep|hour|\b\d{1,2}:\d{2}\b/i;

test("reduced motion: scrubbing to 8 s redraws, Capture is enabled and records 8 s; every artwork is named and described", async () => {
  const { context, page } = await open({ reducedMotion: "reduce" });
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await page.click('[data-next="3"]');
  await page.waitForFunction(() => document.querySelector("[data-gen-desc]").textContent.length > 10);
  assert.equal(await page.isVisible("[data-pause]"), false, "Pause is hidden in still mode");
  assert.equal(await page.isVisible("[data-still-note]"), true);
  assert.equal(await page.isEnabled("[data-capture]"), true);
  // a far-away frame is drawn in short tasks (#96); the canvas is aria-busy until it is finished
  const drawn = () => page.waitForSelector("[data-gen]:not([aria-busy])");
  await drawn();
  const pixels = () => page.evaluate(() => document.querySelector("[data-gen]").toDataURL());
  const before = await pixels();
  await page.locator("[data-scrub]").fill("8");
  await drawn();
  assert.notEqual(await pixels(), before, "canvas changed after scrubbing");
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap");
  assert.match(await page.textContent(".gk-cap"), /captured at 0:08/);
  assert.match(await waitLive(page, "status", /Capture 1 added/), /at 0:08 into the drawing/);

  const art = await page.evaluate(() => [...document.querySelectorAll("canvas[role=img], .gk-cap img")].filter((e) => e.offsetParent).map((e) => {
    const name = e.getAttribute("aria-label") || e.getAttribute("alt") || "";
    const ids = (e.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
    const desc = ids.map((id) => document.getElementById(id)?.textContent || "").join(" ") || (e.tagName === "IMG" ? e.closest(".gk-cap").querySelector(".gk-desc")?.textContent || "" : "");
    const visible = ids.every((id) => { const d = document.getElementById(id); return d && d.offsetParent; }) || e.tagName === "IMG";
    return { name, desc, visible };
  }));
  assert.ok(art.length >= 2, "canvas and capture found");
  for (const a of art) {
    assert.ok(a.name.trim().length > 0, "accessible name");
    assert.ok(a.desc.trim().length > 20 && a.visible, `visible description for ${a.name}`);
    assert.doesNotMatch(a.desc, FORBIDDEN, a.desc);
  }
  await context.close();
});

test("reduced motion with your own data: the description names style and colours only", async () => {
  const { context, page } = await open({ reducedMotion: "reduce" });
  await importOwn(page);
  const descs = await page.$$eval(".gk-style .gk-desc", (els) => els.map((e) => e.textContent));
  assert.equal(descs.length, 6);
  for (const d of descs) { assert.match(d, /Colours: /); assert.doesNotMatch(d, FORBIDDEN, d); }
  await context.close();
});

test("axe: no color-contrast violation on /make/ steps 1 to 5", { timeout: 90_000 }, async () => {
  const { context, page } = await open({ reducedMotion: "reduce", bypassCSP: true });
  const found = [];
  found.push(...await axeViolations(page, ["color-contrast"]));
  await page.click('button[data-path="example"]'); await settle(page, 100);
  found.push(...await axeViolations(page, ["color-contrast"]));
  await importOwn(page); await settle(page, 150);
  found.push(...await axeViolations(page, ["color-contrast"]));
  await page.click('[data-next="3"]'); await settle(page, 200);
  found.push(...await axeViolations(page, ["color-contrast"]));
  await page.click("[data-capture]");
  await page.click('[data-next="4"]'); await settle(page, 200);
  found.push(...await axeViolations(page, ["color-contrast"]));
  await page.click('[data-next="5"]'); await settle(page, 200);
  found.push(...await axeViolations(page, ["color-contrast"]));
  assert.deepEqual(found, []);
  await context.close();
});

test("entry buttons: each has its own accessible name, stating what it does, and none is named by an icon alone", async () => {
  const { context, page } = await open();
  const snap = await page.locator("button[data-path]").evaluateAll((els) => els.map((e) => e.dataset.path));
  assert.deepEqual(snap, ["connect", "import", "example"]);
  const names = [];
  for (const p of snap) {
    const tree = await page.locator(`button[data-path="${p}"]`).ariaSnapshot();
    const m = /button "([^"]+)"/.exec(tree);
    assert.ok(m, `${p}: a named button (${tree.split("\n")[0]})`);
    names.push(m[1]);
  }
  assert.equal(new Set(names).size, 3, "three different names");
  assert.match(names[0], /connect/i);
  assert.match(names[1], /import|file/i);
  assert.match(names[2], /example/i);
  for (const n of names) assert.ok(n.trim().length >= 8, `a name in words: "${n}"`);
  await context.close();
});

test("announcements never overlap: each status message replaces the last whole, and the import alert is not repeated as a status", async () => {
  const { context, page } = await open({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    window.__live = [];
    for (const id of ["ga-status", "ga-alert"]) {
      const el = document.getElementById(id);
      new MutationObserver(() => window.__live.push([id, el.textContent])).observe(el, { childList: true, characterData: true, subtree: true });
    }
  });
  await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", { name: "bad.csv", mimeType: "text/csv", buffer: Buffer.from(CSV_NO_NUMBERS) });
  await page.waitForFunction(() => /No usable signal|could not read/i.test(document.querySelector("[data-import-host] [role=alert]")?.textContent || ""), null, { timeout: 15000 });
  await page.locator("[data-import-host] button", { hasText: "Choose another file" }).click();
  await page.setInputFiles("#gk-import-file", { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });
  const go = page.locator("[data-picker-host] button", { hasText: "Make the artwork" });
  await go.waitFor({ timeout: 15000 });
  const r = page.locator('[data-picker-host] input[type="radio"]:not([disabled])');
  if (!(await r.first().isChecked())) await r.first().check();
  await go.click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await page.click('[data-next="3"]');
  await page.waitForSelector('[data-step="3"]:not([hidden])');
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap");
  await settle(page, 300);
  const seen = await page.evaluate(() => window.__live.filter(([, t]) => t.trim()));
  const status = seen.filter(([id]) => id === "ga-status").map(([, t]) => t.trim());
  assert.ok(status.length >= 2, `several status messages over the journey (${status.length})`);
  for (const t of status) {
    const sentences = t.split(/(?<=[.!?])\s+/);
    // A message is one announcement: never the previous one with the next appended.
    for (const prev of status) if (prev !== t && prev.length > 12) assert.ok(!t.includes(prev), `"${t}" contains the earlier "${prev}"`);
    assert.ok(sentences.length <= 4, `one message, not a pile-up: "${t}"`);
  }
  // The import failure is the panel's own role=alert; it is not repeated in the status region.
  for (const t of status) assert.doesNotMatch(t, /No usable signal|could not read/i, "the alert is not repeated in the status region");
  await context.close();
});

test("200 % zoom (1280 × 800 at 2×, 640 × 400 CSS px): steps 1 to 3 reflow without sideways scroll, and Continue and Capture stay reachable", async () => {
  const { context, page } = await open({ viewport: { width: 640, height: 400 }, reducedMotion: "reduce" });
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok((await sideways()) <= 0, "step 1");
  await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });
  const go = page.locator("[data-picker-host] button", { hasText: "Make the artwork" });
  await go.waitFor({ timeout: 15000 });
  assert.ok((await sideways()) <= 0, "picker");
  const r = page.locator('[data-picker-host] input[type="radio"]:not([disabled])');
  if (!(await r.first().isChecked())) await r.first().check();
  await go.click();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  assert.ok((await sideways()) <= 0, "step 2");
  await page.locator('[data-next="3"]').scrollIntoViewIfNeeded();
  assert.equal(await page.locator('[data-next="3"]').isVisible(), true);
  await page.click('[data-next="3"]');
  await page.waitForSelector('[data-step="3"]:not([hidden])');
  assert.ok((await sideways()) <= 0, "step 3");
  await page.locator("[data-capture]").scrollIntoViewIfNeeded();
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap");
  await context.close();
});
