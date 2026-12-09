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
  await o.page.goto(url());
  await settle(o.page, 300);
  return o;
}
const live = (page, kind) => page.evaluate((k) => document.getElementById(k === "alert" ? "ga-alert" : "ga-status").textContent, kind);
async function waitLive(page, kind, re) {
  await page.waitForFunction(([k, src]) => new RegExp(src).test(document.getElementById(k === "alert" ? "ga-alert" : "ga-status").textContent), [kind, re.source], { timeout: 4000 });
  return live(page, kind);
}
async function importText(page, name, text) {
  await page.setInputFiles("[data-file]", { name, mimeType: "text/csv", buffer: Buffer.from(text) });
}

test("keyboard: Tab into the window list, Down twice, Enter keeps focus on the same option after re-render", async () => {
  const { context, page } = await open();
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
  await page.click('[data-next="2"]');
  const f = await page.evaluate(() => ({ id: document.activeElement.id, tag: document.activeElement.tagName, title: document.title }));
  assert.deepEqual([f.id, f.tag], ["gk-h2", "H1"]);
  assert.match(f.title, /^2 of 5 · Choose a painter, not a setting — /);
  assert.equal(await page.locator('[data-go="2"][aria-current="step"]').count(), 1);
  await context.close();
});

test("asking for step 4 before any capture says why instead of clamping silently", async () => {
  const { context, page } = await open();
  await page.click('[data-go="4"]');
  assert.match(await waitLive(page, "alert", /capture/), /after you take a capture/);
  await context.close();
});

test("import: a generated CSV is announced in the status region; a file with no numbers in the alert region", async () => {
  const { context, page } = await open();
  await importText(page, "synthetic.csv", syntheticCsv());
  assert.match(await waitLive(page, "status", /Read/), /Read synthetic\.csv in this browser\. It is now the chosen window\. Your data stays in this browser\./);
  await importText(page, "no-numbers.csv", CSV_NO_NUMBERS);
  assert.match(await waitLive(page, "alert", /Cannot read/), /Cannot read a signal from no-numbers\.csv/);
  await context.close();
});

test("tabs: arrows, Home and End move the selection; each tab controls a real tabpanel; no option is a button", async () => {
  const { context, page } = await open();
  await page.focus("#gk-tab-file");
  const sel = () => page.evaluate(() => document.querySelector('[role=tab][aria-selected="true"]').id);
  await page.keyboard.press("ArrowRight"); assert.equal(await sel(), "gk-tab-voice");
  await page.keyboard.press("ArrowLeft"); assert.equal(await sel(), "gk-tab-file");
  await page.keyboard.press("End"); assert.equal(await sel(), "gk-tab-wear");
  await page.keyboard.press("Home"); assert.equal(await sel(), "gk-tab-file");
  const links = await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].map((t) => {
    const p = document.getElementById(t.getAttribute("aria-controls"));
    return { ok: !!p && p.getAttribute("role") === "tabpanel" && p.getAttribute("aria-labelledby") === t.id, stop: t.tabIndex };
  }));
  assert.ok(links.every((l) => l.ok), JSON.stringify(links));
  assert.equal(links.filter((l) => l.stop === 0).length, 1, "one tab stop");
  assert.equal(await page.locator("button[role=option]").count(), 0);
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
  await page.click('[data-next="2"]');
  await page.click('[data-next="3"]');
  await page.waitForFunction(() => document.querySelector("[data-gen-desc]").textContent.length > 10);
  assert.equal(await page.isVisible("[data-pause]"), false, "Pause is hidden in still mode");
  assert.equal(await page.isVisible("[data-still-note]"), true);
  assert.equal(await page.isEnabled("[data-capture]"), true);
  const pixels = () => page.evaluate(() => document.querySelector("[data-gen]").toDataURL());
  const before = await pixels();
  await page.locator("[data-scrub]").fill("8");
  await settle(page, 100);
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
  await importText(page, "synthetic.csv", syntheticCsv());
  await waitLive(page, "status", /Read/);
  await page.click('[data-next="2"]');
  const descs = await page.$$eval(".gk-style .gk-desc", (els) => els.map((e) => e.textContent));
  assert.equal(descs.length, 6);
  for (const d of descs) { assert.match(d, /Colours: /); assert.doesNotMatch(d, FORBIDDEN, d); }
  await context.close();
});

test("axe: no color-contrast violation on /make/ steps 1 to 5", { timeout: 90_000 }, async () => {
  const { context, page } = await open({ reducedMotion: "reduce", bypassCSP: true });
  const found = [];
  found.push(...await axeViolations(page, ["color-contrast"]));
  await page.click('[data-next="2"]'); await settle(page, 150);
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
