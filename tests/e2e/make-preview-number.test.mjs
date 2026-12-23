// REL-303 (#45): the client-side number on /make/ is a preview, not the kept number. Wherever it
// shows, the same element says "preview"; it is not in the download name and never leaves the page.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite } from "./lib/harness.mjs";
import { importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const NUMBER = /0x[0-9a-f]{6,8}/i;
/** The text of every visible smallest block that shows a number, one entry per block. */
const shown = (page) => page.evaluate((re) => {
  const rx = new RegExp(re, "i"), out = [];
  const walk = document.createTreeWalker(document.querySelector("main") ?? document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!rx.test(n.data) || !n.parentElement.checkVisibility()) continue;
    // The label may be a wrapper around the number: take the element, or its direct parent.
    const el = n.parentElement, own = el.textContent;
    out.push({ number: n.data.match(rx)[0], words: /preview/i.test(own) ? own : el.parentElement.childElementCount === 1 ? el.parentElement.textContent : own });
  }
  return out;
}, NUMBER.source);

test("own data: every visible number says preview, the download is generatedart-piece.png, and no request carries the number", async () => {
  const { context, page, log, siteLog } = await openMake(browser, site, { reducedMotion: "reduce" });
  await importOwn(page, { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });
  await page.click('[data-next="3"]');
  const seen = new Set();
  const check = async (where) => {
    const all = await shown(page);
    assert.ok(all.length > 0, `${where}: a number is shown`);
    for (const s of all) { seen.add(s.number.toLowerCase()); assert.match(s.words, /preview/i, `${where}: "${s.words.trim()}"`); }
  };
  await page.waitForFunction((re) => new RegExp(re, "i").test(document.querySelector("[data-gen-seed]").textContent), NUMBER.source);
  await check("step 3");
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap");
  await check("step 3 with a capture");
  await page.click('[data-next="4"]');
  await page.waitForSelector('[data-step="4"]:not([hidden])');
  await check("step 4");
  await page.click('[data-next="5"]');
  await page.waitForSelector('[data-step="5"]:not([hidden])');
  for (const s of await shown(page)) assert.match(s.words, /preview/i, "step 5");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("[data-download]")]);
  assert.equal(dl.suggestedFilename(), "generatedart-piece.png");
  const sent = JSON.stringify([log, siteLog]).toLowerCase();
  assert.ok(seen.size > 0 && siteLog.length > 0);
  for (const n of seen) assert.ok(!sent.includes(n.slice(2)), `${n} left the page`);
  await context.close();
});
