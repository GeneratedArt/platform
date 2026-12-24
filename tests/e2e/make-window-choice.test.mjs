// Choosing a window on the built /make/: the connected list and the import panel make room for it,
// what was not allowed is said, gaps stay open in the drawing, and on a phone the chosen window's
// details open inside its own row. Synthetic data only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite } from "./lib/harness.mjs";
import { connectRoutes, openMake, syntheticNight } from "./lib/make-flow.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const T0 = Date.UTC(2026, 0, 10, 22);
/** `nights` nights of one reading a minute; `gaps` leaves 13 minutes out of every 39. */
const csv = ({ nights = 1, gaps = false } = {}) => {
  const rows = ["time,heart_rate"];
  for (let d = 0; d < nights; d++) for (let m = 0; m < 420; m++) if (!gaps || m < 39 || m % 39 >= 13) rows.push(`${new Date(T0 + d * 86400e3 + m * 60e3).toISOString()},${(58 + 9 * Math.sin(m / 25) + (m % 7) / 3).toFixed(1)}`);
  return { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
};
const PICK = "[data-picker-host]", WEAR = "#gk-panel-wear";
async function imported(file, o = {}) {
  const x = await openMake(browser, site, { routes: { guest: true }, ...o });
  await x.page.click('button[data-path="import"]');
  await x.page.setInputFiles("#gk-import-file", file);
  await x.page.waitForSelector(`${PICK} input[type=radio]`);
  return x;
}
const connected = async (extra = {}, o = {}) => {
  const nights = [1, 2, 3].map((i) => syntheticNight({ id: `n${i}`, endAgoS: i * 86400 - 80000 }));
  const x = await openMake(browser, site, { routes: connectRoutes(nights, extra), query: "?connect=returned", ...o });
  await x.page.waitForSelector(`${WEAR} :is(input[type=radio], [data-partial-continue])`);
  return x;
};
const token = (scopes_granted, scopes_missing) => ({ "POST /v1/connect/mock/token": { status: 200, json: { access_token: "t", api_base: "https://api.generatedart.com/v1/connect/mock/provider", scopes_granted, scopes_missing } } });
const inRow = (page) => page.evaluate(() => document.querySelector(".gk-picker-side").closest("[data-window]")?.dataset.window ?? null);
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test("connect: no second Continue under the connect screens; it comes back with a chosen window", async () => {
  const { page, context } = await openMake(browser, site, { routes: { guest: true } });
  const row = page.locator('[data-next="2"]');
  assert.equal(await row.isVisible(), true);
  await page.click('button[data-path="connect"]');
  await page.waitForSelector("[data-invite-code]");
  assert.equal(await row.isVisible(), false);
  assert.equal(await page.locator("[data-cont1]").isVisible(), false);
  await page.click('button[data-path="example"]');
  assert.equal(await row.isVisible(), true);
  await context.close();
  const c = await connected();
  assert.equal(await c.page.locator('[data-next="2"]').isVisible(), false, "with the list open");
  await c.page.locator(`${WEAR} input[type=radio]`).first().check();
  await c.page.click(`${WEAR} button:has-text("Make the artwork")`);
  await c.page.waitForSelector('[data-step="2"]:not([hidden])');
  await c.page.click('[data-go="1"]');
  assert.equal(await c.page.locator('[data-next="2"]').isEnabled(), true);
  assert.equal(await c.page.locator('[data-next="2"]').isVisible(), true);
  await c.context.close();
});

test("the connected list is as wide as the imported one at 1440", async () => {
  const size = { viewport: { width: 1440, height: 900 } };
  const c = await connected({}, size), i = await imported(csv({ nights: 3 }), size);
  const w = (p, host) => p.locator(`${host} .gk-win`).first().evaluate((n) => Math.round(n.getBoundingClientRect().width));
  assert.equal(await w(c.page, WEAR), await w(i.page, PICK));
  await c.context.close(); await i.context.close();
});

test("workouts not allowed: the list says so, by name, and offers Connect again; nothing about coverage", async () => {
  const { page, context } = await connected(token(["heart_rate", "sleep"], ["activity"]), { viewport: { width: 390, height: 844 } });
  await page.click("[data-partial-continue]");
  const n = page.locator("[data-missing]");
  await n.waitFor();
  assert.equal(await n.getAttribute("data-missing"), "exercise");
  assert.match(await n.innerText(), /^Nights only\. Workouts are not listed because access to them was not allowed\. To include them, connect again and allow activity and workouts\./);
  assert.doesNotMatch(await page.locator(WEAR).innerText(), /Partial coverage/);
  // Reading the notice ends nothing: Stay here is the list again, and a night can still be read.
  let ended = 0;
  page.on("request", (r) => { if (r.method() === "DELETE") ended++; });
  await page.click("[data-picker-action=reconnect]");
  await page.waitForSelector("[data-leaving-continue]");
  assert.ok(await page.evaluate(() => { const r = document.querySelector("[data-connect-heading]").getBoundingClientRect(); return document.elementFromPoint(r.left + 5, r.top + 5)?.hasAttribute("data-connect-heading"); }), "the focused heading is not under the sticky bars");
  assert.match(await page.locator(WEAR).innerText(), /Continuing ends the connection you have now\./);
  await page.click("[data-leaving-stay]");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.pickerAction), "reconnect", "focus is back on the button");
  assert.equal(ended, 0);
  await page.locator(`${WEAR} input[type=radio]`).first().check();
  await page.click(`${WEAR} button:has-text("Make the artwork")`);
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await context.close();
});

for (const [what, list, state, heading, words, buttons] of [
  ["no night", [], "empty", "No nights found.", /^No nights found\.\s+The account has no recorded nights in the period we can read\.\s+Workouts are not listed because access to them was not allowed\./, ["Connect again", "Choose another source"]],
  ["only an old night", [syntheticNight({ id: "old", endAgoS: 5 * 86400 })], "stale", "No recent nights.", /The newest night is from \w+day \d+ \w+\. Sync the device app, then refresh\.\s+Workouts are not listed because/, ["Refresh", "Connect again", "Import a file instead"]],
]) test(`workouts not allowed and ${what}: nothing is claimed about workouts, and Connect again is there`, async () => {
  const { page, context } = await openMake(browser, site, { routes: connectRoutes(list, token(["heart_rate", "sleep"], ["activity"])), query: "?connect=returned" });
  await page.click("[data-partial-continue]");
  await page.waitForSelector(`${WEAR}[data-connect-state=${state}]`);
  assert.equal(await page.locator("[data-connect-heading]").textContent(), heading);
  assert.match(await page.locator(WEAR).innerText(), words);
  assert.deepEqual(await page.locator(`${WEAR} .gk-connect-actions .ga-btn`).allTextContents(), buttons);
  assert.equal(await page.locator(`${WEAR} .ga-btn--accent`).count(), 1);
  await page.click("[data-reconnect]");
  await page.click("[data-leaving-stay]");
  assert.equal(await page.locator("[data-connect-heading]").textContent(), heading, "Stay here goes back");
  assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-reconnect")), true);
  await context.close();
});

test("a window not read yet: no line and no word about its signal", async () => {
  const { page, context } = await connected();
  await page.locator(`${WEAR} input[type=radio]`).first().check();
  const t = await page.locator(`${WEAR} .gk-picker-detail`).innerText();
  assert.doesNotMatch(t, /Steady|Drawn as a line/);
  assert.match(t, /Signal\s+Known once the window is read/);
  await context.close();
});

test("ten gaps: the line is open at each, the baseline is dashed there, and the signal is usable, with gaps", async () => {
  const { page, context } = await imported(csv({ gaps: true }));
  await page.locator(`${PICK} input[type=radio]`).check();
  assert.match(await page.locator(`${PICK} dl`).innerText(), /missing in 10 gaps\s+Signal\s+Usable, with gaps/);
  assert.equal(await page.locator(".gk-trace-run").count(), 11);
  assert.equal(await page.locator(".gk-trace-gap").count(), 10);
  assert.notEqual(await page.locator(".gk-trace-gap").first().evaluate((n) => getComputedStyle(n).strokeDasharray), "none");
  assert.match(await page.locator(".gk-trace-alt").innerText(), /Dashed stretches on the baseline are gaps with no readings\.$/);
  await context.close();
});

test("after a file is read the import advice is gone; Choose another file brings it back", async () => {
  const { page, context } = await imported(csv(), { viewport: { width: 390, height: 844 } });
  for (const sel of ["[data-import-heading]", ".gk-import-accepted", ".gk-import-true"]) assert.equal(await page.locator(sel).isVisible(), false, sel);
  assert.equal(await page.locator(".gk-import-status").innerText(), "Read 420 readings.");
  const from = await page.locator("[data-import-host]").evaluate((n) => n.getBoundingClientRect().height);
  assert.ok(from < 160, `the panel is ${from} px high`);
  assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-picker-heading")), true);
  // The Import card again: focus goes to what is there, not to the hidden heading.
  await page.click('button[data-path="import"]');
  assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-picker-heading")), true);
  await page.getByRole("button", { name: "Choose another file" }).click();
  assert.equal(await page.locator(".gk-import-accepted").isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), "gk-import-file");
  // The first file's window list goes with it, also when the second file cannot be read.
  assert.equal(await page.locator(`${PICK} *`).count(), 0);
  await page.setInputFiles("#gk-import-file", { name: "bad.csv", mimeType: "text/csv", buffer: Buffer.from("time,label\n2026-01-01T00:00:00Z,a\n") });
  await page.locator(".gk-import-alert .ga-btn").first().waitFor();
  assert.equal(await page.locator(`${PICK} *`).count(), 0);
  await context.close();
});

for (const width of [390, 320]) test(`at ${width}: the details open inside the chosen row, which stays where it is; the next choice moves them`, async () => {
  const { page, context } = await imported(csv({ nights: 4 }), { viewport: { width, height: 844 } });
  const radio = (n) => page.locator(`${PICK} input[type=radio]`).nth(n), top = (n) => radio(n).evaluate((r) => Math.round(r.getBoundingClientRect().top));
  assert.equal(await inRow(page), null, "nothing chosen");
  await radio(0).check();
  assert.equal(await inRow(page), "w1");
  await radio(2).scrollIntoViewIfNeeded();
  const before = await top(2);
  await radio(2).check();
  await page.waitForTimeout(150); // two frames, so any scroll anchoring has had its turn
  assert.equal(await inRow(page), "w3");
  assert.ok(Math.abs((await top(2)) - before) <= 1, `the row moved from ${before} to ${await top(2)}`);
  assert.equal(await page.evaluate(() => document.activeElement.type), "radio", "focus stays on the choice");
  await page.keyboard.press("ArrowDown");
  assert.equal(await inRow(page), "w4");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.closest("[data-window]")?.dataset.window), "w4", "Tab goes on into the open row");
  assert.match(await page.locator(`${PICK} [role=status]`).textContent(), /^Selection /);
  assert.equal(await page.locator(`${PICK} .gk-win label button, ${PICK} .gk-win label input`).count(), 0, "no control inside a label");
  assert.ok(await overflow(page) <= 0);
  await context.close();
});

test("turning the phone: focus and the announced words stay while the details change place", async () => {
  const { page, context } = await imported(csv({ nights: 2 }), { viewport: { width: 844, height: 390 } });
  await page.locator(`${PICK} input[type=radio]`).first().check();
  await page.focus(`${PICK} [data-trim=start]`);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(400);
  const said = await page.locator(`${PICK} [role=status]`).textContent();
  assert.doesNotMatch(said, /the whole window/);
  await page.evaluate(() => { window.__status = document.querySelector("[data-picker-host] [role=status]"); });
  for (const [width, row] of [[1000, null], [390, "w1"]]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction((row) => (document.querySelector(".gk-picker-side").closest("[data-window]")?.dataset.window ?? null) === row, row);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.trim), "start", `focus at ${width}`);
    assert.equal(await page.evaluate(() => document.querySelector("[data-picker-host] [role=status]") === window.__status), true);
    assert.equal(await page.locator(`${PICK} [role=status]`).textContent(), said);
    assert.equal(await page.locator(`${PICK} input[type=radio]`).first().isChecked(), true);
  }
  await context.close();
});
