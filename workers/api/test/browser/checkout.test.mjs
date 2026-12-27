// REL-402 (#57) / REL-403 (#59): /checkout/ against the REAL worker in-process
// on the assembled tree: real consent, quotes, orders and payment-attempt
// code; D1 shim; S07's scriptable fake payment client. The payment page is a
// stub at https://pay.example.test. Synthetic member and address only.
// Run with `npm run test:browser` (ENGINE_BROWSERS=chromium,webkit).
import assert from "node:assert/strict";
import { test, after, beforeEach } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { caller, makeCtx, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession, seedAccount } from "../helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES, WEBHOOK_SECRET } from "../fixtures/commerce/builders.mjs";
import { deliver } from "../fixtures/payments/events.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const PAY = "https://pay.example.test";
const pw = await loadPlaywright();
const W = await loadCommerceWorker();
const bundle = (await build({ entryPoints: [join(api, "client", "checkout.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-ui.css", "assets/css/ga-checkout.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const body = readFileSync(join(site, "checkout/index.html"), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/, "");
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Checkout</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" role="status" aria-live="polite"></div><div id="ga-alert" role="alert"></div>${body}<script>${bundle}</script></body></html>`;

// axe-core from NODE_PATH (CI installs it beside Playwright) or AXE_CORE; absent → the axe test is skipped with the reason.
const AXE = (() => {
  try { return readFileSync(process.env.AXE_CORE || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; }
})();
async function axe(page) {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } })
    .then((r) => r.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" ")}`))));
}

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
let pay;
beforeEach(() => { pay = new W.FakePayments(); W.resetFakePayments(pay); W.resetMockSupplier(new W.MockSupplier()); });

let n = 0;
function setup({ consent = false, sample = false, guest = false, env = {} } = {}) {
  const db = commerceDb();
  const e = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: ORIGIN, ...env });
  const account = guest ? seedAccount(db, "guest") : seedMember(db, `buyer${++n}@example.test`);
  const { cookie } = seedSession(db, account);
  const proof = seedOrderableProof(db, account, { consent, sample });
  return { db, env: e, cookie, ctx: makeCtx(), proof, account };
}

async function open(browser, s, { viewport = { width: 1440, height: 1000 }, hasTouch = false, clock = false, seed = null, piece = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch });
  if (seed) await ctx.addInitScript((kv) => { if (!sessionStorage.length) for (const [k, v] of JSON.parse(kv)) sessionStorage.setItem(k, v); }, seed);
  await ctx.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => {
      for (const id of ["ga-status", "ga-alert"]) { const t = document.getElementById(id)?.textContent; if (t && window.__said.at(-1) !== t) window.__said.push(t); }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const requests = [];
  await ctx.route(ORIGIN + "/**", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
  await ctx.route(PAY + "/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Pay</title><h1>Payment page (stub)</h1>" }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request();
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    requests.push({ method: req.method(), url: req.url(), body: req.postData() ?? null, headers: req.headers() });
    const h = { Origin: ORIGIN, Cookie: s.cookie, "content-type": "application/json" };
    if (req.headers()["idempotency-key"]) h["Idempotency-Key"] = req.headers()["idempotency-key"];
    const res = await W.default.fetch(new Request(req.url(), { method: req.method(), headers: h, body: req.postData() ?? undefined }), s.env, s.ctx);
    await s.ctx.flush();
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  await page.goto(`${ORIGIN}/checkout/?proof=${s.proof.proofId}${piece ? `&piece=${piece === true ? s.proof.pieceId : piece}` : ""}`);
  return { page, ctx, requests };
}
const active = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const said = (page) => page.evaluate(() => window.__said);

async function typeAddress(page, a) {
  for (const f of ["name", "line1", "line2", "postal_code", "city", "region"]) {
    await page.focus(`#ga-co-${f}`);
    await page.fill(`#ga-co-${f}`, "");
    if (a[f]) await page.keyboard.type(a[f]);
  }
  await page.selectOption("#ga-co-country", a.country);
}

for (const name of BROWSERS) {
  test(`${name}: keyboard: details → errors summary → consent → server quote → handoff → one order, one payment page`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup();
    const { page, ctx, requests } = await open(l.browser, s);
    await page.waitForSelector('[data-screen="details"]:not([hidden])');
    assert.equal(await active(page), "ga-co-details-h");
    assert.match(await page.textContent("#ga-co-email"), /^buyer\d+@example\.test$/);
    assert.equal(await page.isVisible("#ga-co-consent"), true, "print consent is asked: none given yet");

    // empty submit: the summary takes focus and each item moves focus to its field
    await page.focus("#ga-co-price"); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-co-summary");
    const items = await page.$$eval("#ga-co-summary-list a", (as) => as.map((a) => a.textContent));
    assert.deepEqual(items.map((x) => x.split(":")[0]), ["Full name", "Street and number", "Postal code", "Town or city", "Country"]);
    await page.focus("#ga-co-summary-list a >> nth=2"); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-co-postal_code");
    assert.equal(await page.getAttribute("#ga-co-postal_code", "aria-invalid"), "true");
    assert.match(await page.getAttribute("#ga-co-postal_code", "aria-describedby"), /ga-co-postal_code-error/);

    // the server's own field check (DE postal pattern) arrives through the same summary
    await typeAddress(page, { ...ADDRESSES.DE, postal_code: "ABC" });
    await page.check("#ga-co-consent-box");
    await page.focus("#ga-co-price"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.id === "ga-co-summary");
    assert.match(await page.textContent("#ga-co-summary-list"), /Postal code: This postal code does not match the country\./);

    await typeAddress(page, ADDRESSES.DE);
    await page.focus("#ga-co-price"); await page.keyboard.press("Enter");
    await page.waitForSelector('[data-screen="quote"]:not([hidden])');
    assert.equal(await active(page), "ga-co-quote-h");
    const q = s.db.raw.prepare("SELECT * FROM quotes WHERE state = 'open'").get();
    const money = (m) => new Intl.NumberFormat("en", { style: "currency", currency: q.currency }).format(m / 100);
    assert.equal(await page.textContent("#ga-co-total"), money(q.total_minor), "the total is the server's");
    assert.ok((await page.textContent("#ga-co-rows")).includes(money(q.item_minor)), "the item price is the server's");
    assert.match(await page.textContent("#ga-co-valid"), /^\d\d:\d\d \S+ \(UTC[+−]\d\d:\d\d\)$/);
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM consent_events WHERE purpose = 'print_and_send_to_printer'").get().n, 1);

    await page.focus("#ga-co-continue"); await page.keyboard.press("Enter");
    await page.waitForSelector('[data-screen="handoff"]:not([hidden])');
    assert.equal(await active(page), "ga-co-handoff-h");
    assert.equal(await page.textContent("#ga-co-amount"), money(q.total_minor));
    // "Stay here" goes back to the summary
    await page.focus("#ga-co-stay"); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-co-quote-h");
    await page.focus("#ga-co-continue"); await page.keyboard.press("Enter");

    // double press: one order, one session, the same key both times
    await page.focus("#ga-co-go");
    await Promise.all([page.waitForURL(PAY + "/**"), page.keyboard.press("Enter"), page.keyboard.press("Enter").catch(() => {})]);
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM orders").get().n, 1);
    assert.equal(pay.sessions.size, 1);
    const posts = requests.filter((r) => r.method === "POST" && r.url.endsWith("/v1/orders"));
    assert.equal(new Set(posts.map((p) => p.headers["idempotency-key"])).size, 1);
    // nothing priced by the client: the order request carries the quote id only
    for (const p of posts) assert.deepEqual(Object.keys(JSON.parse(p.body)), ["quote_id"]);
    // no address in any URL
    for (const r of requests) assert.ok(!r.url.includes("Musterstra") && !r.url.includes("10115"), r.url);

    // back from the provider without paying: re-entry reopens the same order's page, never a second order
    await page.goto(`${ORIGIN}/checkout/?proof=${s.proof.proofId}`);
    const oid = s.db.raw.prepare("SELECT id FROM orders").get().id;
    await page.waitForURL(`${ORIGIN}/checkout/return/?o=${oid}`);
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM orders").get().n, 1);
    await ctx.close();
  });

  test(`${name}: an expired price keeps the address; Continue is dashed and focuses "Get a new price"; renewing makes a new price`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    let { page, ctx } = await open(l.browser, s, { clock: true });
    await page.waitForSelector('[data-screen="details"]:not([hidden])');
    assert.equal(await page.isVisible("#ga-co-consent"), false, "consent already given: not asked again");
    await typeAddress(page, ADDRESSES.DE);
    await page.click("#ga-co-price");
    await page.waitForSelector('[data-screen="quote"]:not([hidden])');
    const first = s.db.raw.prepare("SELECT id, expires_at FROM quotes").get();

    // the page's own timer flips the summary when the price lapses
    await page.clock.fastForward((first.expires_at - Math.floor(Date.now() / 1000) + 5) * 1000);
    await page.waitForSelector("#ga-co-expired:not([hidden])");
    assert.equal(await active(page), "ga-co-expired");
    assert.equal(await page.getAttribute("#ga-co-continue", "aria-disabled"), "true");
    assert.match(await page.textContent("#ga-co-continue-reason"), /Get a new price first/);
    await page.focus("#ga-co-continue"); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-co-renew");

    // the server agrees after a reload (state from GET /v1/quotes/:id), address kept
    s.db.raw.prepare("UPDATE quotes SET expires_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) - 1, first.id);
    // A real clock from here: sessionStorage is per tab, so carry this tab's saved state over.
    const state = await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)));
    await ctx.close();
    ({ page, ctx } = await open(l.browser, s, { seed: state }));
    await page.waitForSelector("#ga-co-expired:not([hidden])");
    await page.click("#ga-co-renew");
    await page.waitForSelector("#ga-co-renewed:not([hidden])");
    assert.equal(await active(page), "ga-co-renewed");
    assert.equal(await page.getAttribute("#ga-co-continue", "aria-disabled"), "false");
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM quotes").get().n, 2);
    await page.click("#ga-co-change");
    assert.equal(await page.inputValue("#ga-co-line1"), ADDRESSES.DE.line1, "the address survives an expired price");
    await ctx.close();
  });

  test(`${name}: a new address whose price could not be made: a reload shows that address, never the old price beside it`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    const { page, ctx } = await open(l.browser, s);
    await page.waitForSelector('[data-screen="details"]:not([hidden])');
    await typeAddress(page, ADDRESSES.DE);
    await page.click("#ga-co-price");
    await page.waitForSelector('[data-screen="quote"]:not([hidden])');
    await page.click("#ga-co-change");
    let down = true;
    await ctx.route(`${API}/v1/quotes`, (r) => (down && r.request().method() === "POST" ? r.abort() : r.fallback()));
    await typeAddress(page, ADDRESSES.GB);
    await page.click("#ga-co-price");
    await page.waitForSelector('[data-screen="failed"]:not([hidden])');

    await page.reload();
    await page.waitForFunction(() => document.getElementById("ga-checkout").dataset.screen !== "loading");
    assert.equal(await page.getAttribute("#ga-checkout", "data-screen"), "details", "the price of the old address is not shown");
    assert.equal(await page.inputValue("#ga-co-line1"), ADDRESSES.GB.line1, "what was typed is kept");
    down = false;
    await page.click("#ga-co-price");
    await page.waitForSelector('[data-screen="quote"]:not([hidden])');
    assert.match(await page.textContent("#ga-co-to"), /United Kingdom/);
    const made = s.db.q("SELECT json_extract(ship_to_json, '$.country') country FROM quotes ORDER BY rowid");
    assert.deepEqual(made.map((q) => q.country), ["DE", "GB"]);
    await ctx.close();
  });

  // ── an unpaid order and new details ──
  const priced = async (page, a) => {
    await page.waitForSelector('[data-screen="details"]:not([hidden])');
    await typeAddress(page, a);
    await page.click("#ga-co-price");
    await page.waitForSelector('[data-screen="quote"]:not([hidden])');
  };
  const pay1 = async (page) => { await page.click("#ga-co-continue"); await page.click("#ga-co-go"); };
  const orders = (s) => s.db.q("SELECT o.id, o.public_number, o.status, o.total_minor, json_extract(n.ship_to_json, '$.country') country FROM orders o JOIN order_snapshots n ON n.order_id = o.id ORDER BY o.rowid");
  /** One unpaid order to Germany, then the summary for the UK in another browser. */
  async function changed(browser, opts = {}) {
    const s = setup({ consent: true });
    const one = await open(browser, s);
    await priced(one.page, ADDRESSES.DE);
    await pay1(one.page);
    await one.page.waitForURL(PAY + "/**");
    const two = await open(browser, s, opts);
    await priced(two.page, ADDRESSES.GB);
    return { s, one, ...two, old: orders(s)[0] };
  }
  const text = (page, id) => page.textContent(`#ga-co-${id}`);

  test(`${name}: unpaid order, other address, other device: both orders are shown before anything opens; "Cancel it and use the new details" makes one order for the new address`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { s, one, page, ctx, requests, old } = await changed(l.browser);
    const total = await text(page, "total");
    await pay1(page);
    await page.waitForSelector('[data-screen="earlier"]:not([hidden])');
    assert.equal(await active(page), "ga-co-earlier-h");
    assert.equal(pay.sessions.size, 1, "no page opened, no order made");
    assert.equal(await text(page, "old-number"), old.public_number);
    assert.match(await text(page, "old-to"), /10115 Berlin, Germany/);
    assert.match(await text(page, "old-prints"), /^1 print · 30 × 40 cm$/);
    assert.equal(await text(page, "old-total"), new Intl.NumberFormat("en", { style: "currency", currency: "EUR" }).format(old.total_minor / 100));
    assert.equal(await text(page, "new-total"), total);
    assert.match(await text(page, "new-to"), /United Kingdom/);
    assert.notEqual(await text(page, "new-to"), await text(page, "old-to"));
    if (AXE) assert.deepEqual(await axe(page), []);

    await page.focus("#ga-co-replace");
    await Promise.all([page.waitForURL(PAY + "/**"), page.keyboard.press("Enter"), page.keyboard.press("Enter").catch(() => {})]);
    const all = orders(s);
    assert.deepEqual(all.map((o) => [o.status, o.country]), [["cancelled", "DE"], ["awaiting_payment", "GB"]]);
    const live = [...pay.sessions.values()].filter((x) => x.status === "open");
    assert.deepEqual(live.map((x) => [x.clientReferenceId, x.url]), [[all[1].id, page.url()]]);
    for (const r of requests) assert.ok(!r.url.includes(old.public_number), r.url);
    assert.deepEqual(requests.filter((r) => r.url.endsWith("/cancel")).map((r) => JSON.parse(r.body)), [{ unpaid_only: true }]);

    // The first device: its order is gone, the address it typed is still there.
    await one.page.goto(`${ORIGIN}/checkout/?proof=${s.proof.proofId}`);
    await one.page.waitForSelector('[data-screen="details"]:not([hidden])');
    assert.equal(await one.page.inputValue("#ga-co-line1"), ADDRESSES.DE.line1);
    await one.ctx.close(); await ctx.close();
  });

  test(`${name}: unpaid order, new tab of the same browser: "Pay the earlier order" opens its own page and cancels nothing`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { s, one, ctx, old } = await changed(l.browser);
    const tab = await one.ctx.newPage();
    await tab.goto(`${ORIGIN}/checkout/?proof=${s.proof.proofId}`);
    await priced(tab, ADDRESSES.GB);
    await pay1(tab);
    await tab.waitForSelector('[data-screen="earlier"]:not([hidden])');
    await tab.click("#ga-co-earlier-back");
    await tab.waitForSelector('[data-screen="quote"]:not([hidden])');
    await pay1(tab);
    await tab.waitForSelector('[data-screen="earlier"]:not([hidden])');
    await Promise.all([tab.waitForURL(PAY + "/**"), tab.click("#ga-co-pay-old")]);
    assert.equal(tab.url(), one.page.url());
    assert.deepEqual(orders(s).map((o) => [o.id, o.status]), [[old.id, "awaiting_payment"]]);
    await ctx.close(); await one.ctx.close();
  });

  test(`${name}: same page: nothing changed is still one press; after "Change the address" the choice is shown, never the old payment page`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    const { page, ctx } = await open(l.browser, s);
    // The page stays, as a stopped load or a Back from the browser's cache leaves it.
    const went = [];
    await ctx.route(PAY + "/**", (r) => { went.push(r.request().url()); return r.fulfill({ status: 204 }); });
    const gone = async (n) => { for (let i = 0; i < 250 && went.length < n; i++) await page.waitForTimeout(20); assert.equal(went.length, n, "payment pages opened"); };
    await priced(page, ADDRESSES.DE);
    await pay1(page); await gone(1);
    await page.click("#ga-co-go"); await gone(2);
    assert.equal(went[0], went[1], "one press reopens the same page");
    await page.click("#ga-co-stay");
    await page.click("#ga-co-change");
    await priced(page, ADDRESSES.GB);
    await pay1(page);
    await page.waitForSelector('[data-screen="earlier"]:not([hidden])');
    assert.equal(went.length, 2, "the old page did not open again");
    await page.click("#ga-co-replace"); await gone(3);
    assert.notEqual(went[2], went[0]);
    assert.deepEqual(orders(s).map((o) => [o.status, o.country]), [["cancelled", "DE"], ["awaiting_payment", "GB"]]);
    await ctx.close();
  });

  test(`${name}: the earlier order was paid meanwhile: nothing is cancelled or made, and the return page is told why`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { s, one, page, ctx, old } = await changed(l.browser);
    await pay1(page);
    await page.waitForSelector('[data-screen="earlier"]:not([hidden])');
    pay.complete([...pay.sessions.keys()][0]);
    await Promise.all([page.waitForURL(`${ORIGIN}/checkout/return/?o=${old.id}`), page.click("#ga-co-replace")]);
    assert.deepEqual(orders(s).map((o) => o.status), ["paid"]);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ga.checkout.kept")), old.id);
    await one.ctx.close(); await ctx.close();
  });

  const hook = (s) => { // the provider's own message arrives before the buyer presses
    const sid = [...pay.sessions.keys()][0];
    pay.complete(sid);
    return deliver({ env: s.env, db: s.db, call: caller(W.default, s.env) }, "checkout.session.completed", sid);
  };

  test(`${name}: the payment is already claimed: "Pay the earlier order" and the same page's button go to the return page, never "can no longer be paid"`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { s, one, page, ctx, old } = await changed(l.browser);
    await pay1(page);
    await page.waitForSelector('[data-screen="earlier"]:not([hidden])');
    await hook(s);
    assert.notEqual(orders(s)[0].status, "awaiting_payment");
    await Promise.all([page.waitForURL(`${ORIGIN}/checkout/return/?o=${old.id}`), page.click("#ga-co-pay-old")]);
    await one.ctx.close(); await ctx.close();

    pay = new W.FakePayments(); W.resetFakePayments(pay);
    const b = setup({ consent: true });
    const same = await open(l.browser, b);
    let went = 0;
    await same.ctx.route(PAY + "/**", (r) => { went++; return r.fulfill({ status: 204 }); });
    await priced(same.page, ADDRESSES.DE);
    await pay1(same.page);
    for (let i = 0; i < 250 && !went; i++) await same.page.waitForTimeout(20);
    await hook(b);
    // Not waitForURL: the 204 above aborts the first visit, and a late abort would be taken for this one's.
    const back = `${ORIGIN}/checkout/return/?o=${orders(b)[0].id}`;
    await same.page.click("#ga-co-go");
    for (let i = 0; i < 250 && same.page.url() !== back; i++) await same.page.waitForTimeout(20);
    assert.equal(same.page.url(), back);
    await same.ctx.close();
  });

  test(`${name}: the first payment page never opened: after a new address the earlier order is still cancelled in one press`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    pay.script = { createCheckoutSession: () => { throw new W.PaymentError("timeout"); } };
    const { page, ctx } = await open(l.browser, s);
    await priced(page, ADDRESSES.DE);
    await pay1(page);
    await page.waitForSelector("#ga-co-handoff-note:not([hidden])");
    pay.script = {};
    await page.click("#ga-co-stay"); await page.click("#ga-co-change");
    await priced(page, ADDRESSES.GB);
    await pay1(page);
    await page.waitForSelector('[data-screen="earlier"]:not([hidden])');
    await Promise.all([page.waitForURL(PAY + "/**"), page.click("#ga-co-replace")]);
    assert.deepEqual(orders(s).map((o) => [o.status, o.country]), [["cancelled", "DE"], ["awaiting_payment", "GB"]]);
    await ctx.close();
  });

  test(`${name}: the provider cannot confirm: nothing changes and both choices stay; a price that ran out cancels nothing, or says what was cancelled`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { s, one, page, ctx, old } = await changed(l.browser);
    await pay1(page);
    await page.waitForSelector('[data-screen="earlier"]:not([hidden])');
    pay.script = { expireSession: () => { throw new W.PaymentError("timeout"); } };
    await page.click("#ga-co-replace");
    await page.waitForFunction(() => document.activeElement?.id === "ga-co-earlier-note");
    assert.match(await text(page, "earlier-note"), /could not cancel the earlier order just now\. Nothing was changed\./);
    assert.deepEqual(orders(s).map((o) => o.status), ["awaiting_payment"]);
    pay.script = {};
    // The price ends on the server while the cancel is on its way.
    s.db.raw.prepare("UPDATE quotes SET expires_at = ? WHERE state = 'open'").run(Math.floor(Date.now() / 1000) - 1);
    await page.click("#ga-co-replace");
    await page.waitForSelector("#ga-co-expired:not([hidden])");
    assert.equal(await page.textContent("#ga-co-expired [data-msg]"), `Order ${old.public_number} is cancelled. This price has expired`);
    await page.click("#ga-co-renew");
    await page.waitForSelector("#ga-co-renewed:not([hidden])");
    await pay1(page);
    await page.waitForURL(PAY + "/**");
    assert.deepEqual(orders(s).map((o) => [o.status, o.country]), [["cancelled", "DE"], ["awaiting_payment", "GB"]]);
    await one.ctx.close(); await ctx.close();
  });

  for (const [w, h] of [[390, 844], [320, 640]]) {
    test(`${name}: ${w} px with touch: the two orders fit, 44 px targets`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const { one, page, ctx } = await changed(l.browser, { viewport: { width: w, height: h }, hasTouch: true });
      await page.tap("#ga-co-continue"); await page.tap("#ga-co-go");
      await page.waitForSelector('[data-screen="earlier"]:not([hidden])');
      assert.ok(await noSideScroll(page));
      assert.deepEqual(await page.$$eval("section[data-screen='earlier'] button", (bs) => bs.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.id)), []);
      await one.ctx.close(); await ctx.close();
    });
  }

  test(`${name}: refusals: sample proof, unconfirmed email, checkout closed`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const a = setup({ consent: true, sample: true });
    const one = await open(l.browser, a);
    await one.page.waitForSelector('[data-screen="details"]:not([hidden])');
    await typeAddress(one.page, ADDRESSES.DE);
    await one.page.click("#ga-co-price");
    await one.page.waitForSelector('[data-screen="sample"]:not([hidden])');
    assert.equal(await active(one.page), "ga-co-sample-h");
    assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM quotes").get().n, 0);
    await one.ctx.close();

    const b = setup({ guest: true });
    const two = await open(l.browser, b);
    await two.page.waitForSelector('[data-screen="email"]:not([hidden])');
    await two.ctx.close();

    const c = setup({ consent: true, env: { CHECKOUT_ENABLED: "0" } });
    const three = await open(l.browser, c);
    await three.page.waitForSelector('[data-screen="details"]:not([hidden])');
    await typeAddress(three.page, ADDRESSES.DE);
    await three.page.click("#ga-co-price");
    await three.page.waitForSelector('[data-screen="closed"]:not([hidden])');
    await three.ctx.close();
  });

  for (const [w, h] of [[390, 844], [320, 640]]) {
    test(`${name}: ${w} px with touch: no sideways scroll on details, errors, quote and handoff; 44 px targets`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = setup({ consent: true });
      const { page, ctx } = await open(l.browser, s, { viewport: { width: w, height: h }, hasTouch: true });
      await page.waitForSelector('[data-screen="details"]:not([hidden])');
      assert.ok(await noSideScroll(page), "details");
      await page.tap("#ga-co-price");
      await page.waitForSelector("#ga-co-summary:not([hidden])");
      assert.ok(await noSideScroll(page), "errors");
      await typeAddress(page, ADDRESSES.GB);
      await page.tap("#ga-co-price");
      await page.waitForSelector('[data-screen="quote"]:not([hidden])');
      assert.ok(await noSideScroll(page), "quote");
      await page.tap("#ga-co-continue");
      await page.waitForSelector('[data-screen="handoff"]:not([hidden])');
      assert.ok(await noSideScroll(page), "handoff");
      const small = await page.$$eval("[data-screen='handoff'] button", (bs) => bs.filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height < 44; }).map((b) => b.textContent));
      assert.deepEqual(small, []);
      await ctx.close();
    });
  }

  test(`${name}: axe (WCAG 2.1 A/AA) on details with errors, quote and handoff`, { skip: AXE ? false : "axe-core not found (NODE_PATH or AXE_CORE)" }, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup();
    const { page, ctx } = await open(l.browser, s);
    await page.waitForSelector('[data-screen="details"]:not([hidden])');
    await page.click("#ga-co-price");
    await page.waitForSelector("#ga-co-summary:not([hidden])");
    assert.deepEqual(await axe(page), [], "details with errors");
    await typeAddress(page, ADDRESSES.DE);
    await page.check("#ga-co-consent-box");
    await page.click("#ga-co-price");
    await page.waitForSelector('[data-screen="quote"]:not([hidden])');
    assert.deepEqual(await axe(page), [], "quote");
    await page.click("#ga-co-continue");
    await page.waitForSelector('[data-screen="handoff"]:not([hidden])');
    assert.deepEqual(await axe(page), [], "handoff");
    await ctx.close();
  });
}

// ── the print beside the order, and the steps back to its proof ──
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==", "base64");
const picture = (ctx) => ctx.route(/\/v1\/pieces\/[^/]+\/preview\?size=small$/, (r) => r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: PIXEL }));
const steps = (page) => page.$$eval(".ga-checkout-steps a", (as) => as.map((a) => [a.textContent, a.getAttribute("href")]));

for (const name of BROWSERS) {
  test(`${name}: delivery, summary and payment show the artwork, its words and the paper; delivery shows the catalogue's price; steps 01 to 04 lead back; never the kept number`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    const { page, ctx } = await open(l.browser, s, { piece: true });
    await picture(ctx);
    await page.reload();
    const shown = (screen) => page.waitForSelector(`main > [data-screen="${screen}"]:not([hidden]) [data-co-item]:not([hidden]) img`);
    await shown("details");
    const cat = await (await caller(W.default, s.env)("GET", "/v1/catalog")).json.products[0];
    const v = cat.variants[0], money = new Intl.NumberFormat("en", { style: "currency", currency: v.price.currency }).format(v.price.amount_minor / 100);
    const rows = await page.$$eval("#ga-co-sofar dt", (d) => Object.fromEntries(d.map((x) => [x.textContent, x.nextElementSibling.textContent])));
    assert.deepEqual(rows, { Paper: v.paper, Proof: "Proof 1 · approved", Print: money, Shipping: "Worked out from your address", Tax: "Any tax we are registered to collect is inside the price" });
    assert.match(await page.innerText('main > [data-screen="details"] [data-co-item]'), /^Giclée print · 30 × 40 cm[^\n]*\n+Long flowing strokes/);
    const to = (step) => `/pieces/proof/?id=${s.proof.pieceId}&proof=${s.proof.proofId}&step=${step}`;
    const back = [["01 · Print", to("option")], ["02 · Placement", to("placement")], ["03 · Proof", to("proof")]];
    assert.deepEqual(await steps(page), back);
    assert.equal(await page.getAttribute("#ga-co-to-proof", "href"), to("proof"));

    // to the proof and forward again: what was typed is still there
    await page.fill("#ga-co-name", "Half Typed");
    await page.click("#ga-co-to-proof");
    await page.waitForURL(ORIGIN + to("proof"));
    await page.goto(`${ORIGIN}/checkout/?proof=${s.proof.proofId}&piece=${s.proof.pieceId}`);
    await shown("details");
    assert.equal(await page.inputValue("#ga-co-name"), "Half Typed");

    await typeAddress(page, ADDRESSES.DE);
    await page.click("#ga-co-price");
    await shown("quote");
    assert.match(await page.innerText('main > [data-screen="quote"] [data-co-item]'), /Cotton rag, matte\n+Proof 1 · approved · printed from exactly that file/);
    assert.deepEqual((await steps(page)).map(([x]) => x), ["01 · Print", "02 · Placement", "03 · Proof", "04 · Delivery"]);
    await page.focus('.ga-checkout-steps [data-step="details"] a'); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-co-details-h");
    assert.equal(await page.inputValue("#ga-co-line1"), ADDRESSES.DE.line1);
    // Not beside a price: that one stays the price of the address it was made with.
    await page.fill("#ga-co-line1", "Other street 9");
    await page.reload();
    await shown("quote");
    assert.match(await page.textContent("#ga-co-to"), /Musterstraße 1/);
    await page.click("#ga-co-continue");
    await shown("handoff");
    if (AXE) assert.deepEqual(await axe(page), []);
    await page.click('.ga-checkout-steps [data-step="quote"] a');
    assert.equal(await active(page), "ga-co-quote-h");
    assert.doesNotMatch(await page.content(), /GA-SYN-0001/, "the kept number stays on the piece page");
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.isVisible(".ga-checkout-steps"), false);
    assert.equal(await page.innerText("[data-step-line]"), "STEP 5 OF 6 · SUMMARY");
    assert.ok(await noSideScroll(page));
    await ctx.close();
  });

  test(`${name}: an address without the piece, or with one that is not this proof's: the steps lead to the pieces, and the page works; the price then brings the right one`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true }), other = seedOrderableProof(s.db, s.account);
    for (const piece of [false, other.pieceId]) {
      const { page, ctx } = await open(l.browser, s, { piece });
      await picture(ctx);
      await page.waitForSelector('[data-screen="details"]:not([hidden])');
      await page.waitForLoadState("networkidle");
      assert.deepEqual((await steps(page)).map(([, to]) => to), ["/pieces/", "/pieces/", "/pieces/"]);
      assert.equal(await page.isVisible("#ga-co-to-proof"), false);
      assert.match(await page.textContent("#ga-co-sofar"), /Shown after you give the address/);
      await typeAddress(page, ADDRESSES.DE);
      await page.click("#ga-co-price");
      await page.waitForSelector('main > [data-screen="quote"]:not([hidden]) [data-co-item] img');
      assert.ok((await steps(page))[2][1].includes(`id=${s.proof.pieceId}&`));
      await ctx.close();
    }
  });

  test(`${name}: the proof cannot be read: the steps and "Back to the proof" lead there all the same`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    const { page, ctx } = await open(l.browser, s, { piece: true });
    await ctx.route(/\/proofs\/[^/]+$/, (r) => r.fulfill({ status: 500, contentType: "application/json", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: '{"error":"internal"}' }));
    await page.reload();
    await page.waitForSelector('[data-screen="details"]:not([hidden])');
    await page.waitForLoadState("networkidle");
    const to = `/pieces/proof/?id=${s.proof.pieceId}&proof=${s.proof.proofId}&step=proof`;
    assert.equal((await steps(page))[2]?.[1], to);
    assert.equal(await page.isVisible("#ga-co-to-proof"), true);
    assert.equal(await page.getAttribute("#ga-co-to-proof", "href"), to);
    // without the piece in the address the price brings it
    await page.goto(`${ORIGIN}/checkout/?proof=${s.proof.proofId}`);
    await page.waitForSelector('[data-screen="details"]:not([hidden])');
    await typeAddress(page, ADDRESSES.DE);
    await page.click("#ga-co-price");
    await page.waitForSelector('main > [data-screen="quote"]:not([hidden])');
    assert.equal((await steps(page))[2]?.[1], to);
    await ctx.close();
  });

  test(`${name}: the focus on a step link stays there when the picture arrives`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    const { page, ctx } = await open(l.browser, s, { piece: true });
    let go; const held = new Promise((ok) => { go = ok; });
    await ctx.route(/\/preview\?size=small$/, async (r) => { await held; return r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: PIXEL }); });
    await page.reload();
    await page.waitForSelector("#ga-co-sofar >> text=Proof 1");
    await page.focus('.ga-checkout-steps [data-step="proof"] a');
    go();
    await page.waitForSelector('main > [data-screen="details"] [data-co-item] img');
    assert.equal(await active(page), "03 · Proof");
    await ctx.close();
  });

  test(`${name}: another member in the same tab never sees the address of the one before, typed or sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true, env: { CART_ENABLED: "1" } });
    const { page, ctx } = await open(l.browser, s);
    const first = s.cookie, second = seedMember(s.db, `buyer${++n}@example.test`);
    const cookie2 = seedSession(s.db, second).cookie;
    for (const [cookie, proof] of [[first, s.proof.proofId], [cookie2, seedOrderableProof(s.db, second).proofId]]) assert.equal((await caller(W.default, s.env)("PUT", `/v1/cart/items/${proof}`, { cookie, body: { quantity: 1 } })).status, 200);
    const name1 = () => page.inputValue("#ga-co-name");
    const cart = async () => { await page.goto(`${ORIGIN}/checkout/?cart=1`); await page.waitForSelector('[data-screen="details"]:not([hidden]) #ga-co-name'); };
    await cart();
    await page.fill("#ga-co-name", "First Person");
    await cart();
    assert.equal(await name1(), "First Person", "the same member keeps it");
    s.cookie = cookie2;
    await cart();
    assert.equal(await name1(), "");
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify({ ...sessionStorage })), /First Person/);
    s.cookie = first;
    await cart();
    assert.equal(await name1(), "");
    await typeAddress(page, ADDRESSES.DE);
    await page.click("#ga-co-price");
    await page.waitForSelector('[data-screen="quote"]:not([hidden])');
    s.cookie = cookie2;
    await cart();
    assert.equal(await page.inputValue("#ga-co-line1"), "");
    await ctx.close();
  });

  test(`${name}: a price that differs by country says so on the delivery page`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = setup({ consent: true });
    s.db.raw.prepare("UPDATE variant_regions SET unit_amount_minor = 2000 WHERE region = 'UK'").run();
    const { page, ctx } = await open(l.browser, s, { piece: true });
    await page.waitForSelector("#ga-co-to-proof:not([hidden])");
    assert.match(await page.textContent("#ga-co-sofar"), /12\.34 · depends on the country/);
    await ctx.close();
  });
}
