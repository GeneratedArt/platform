// REL-409 (#89): /cart/ and /checkout/?cart=1 against the REAL worker
// in-process (D1 shim, fake payments, mock supplier). Synthetic data only.
// Run with `npm run test:browser` (ENGINE_BROWSERS=chromium,webkit).
import assert from "node:assert/strict";
import { test, after, beforeEach } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { makeCtx, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, ADDRESSES, CATALOG } from "../fixtures/commerce/builders.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const PAY = "https://pay.example.test";
const pw = await loadPlaywright();
const W = await loadCommerceWorker();
const UNIT = CATALOG.variants[0].unit_amount_minor;
const eur = (minor) => new RegExp(`€\\s?${(minor / 100).toFixed(2).replace(".", "[.,]")}|${(minor / 100).toFixed(2).replace(".", "[.,]")}\\s?€`);
const css = ["assets/css/ga-ui.css", "assets/css/ga-checkout.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
async function pageOf(file, client) {
  const js = (await build({ entryPoints: [join(api, "client", client)], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
  const body = readFileSync(join(site, file), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/, "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cart</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" role="status" aria-live="polite"></div><div id="ga-alert" role="alert"></div>${body}<script>${js}</script></body></html>`;
}
const PAGES = { "/cart/": await pageOf("cart/index.html", "cart.ts"), "/checkout/": await pageOf("checkout/index.html", "checkout.ts") };
const AXE = (() => {
  try { return readFileSync(process.env.AXE_CORE || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; }
})();

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
let pay;
beforeEach(() => { W.resetFakePayments((pay = new W.FakePayments())); W.resetMockSupplier(new W.MockSupplier()); });

let n = 0;
async function setup({ prints = 2, env = {} } = {}) {
  const db = commerceDb();
  const e = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", CART_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: ORIGIN, ...env });
  const account = seedMember(db, `cartpage${++n}@example.test`);
  const { cookie } = seedSession(db, account);
  const s = { db, env: e, cookie, ctx: makeCtx(), proofs: [] };
  s.fetch = (method, path, body) => W.default.fetch(new Request(API + path, { method, headers: { Origin: ORIGIN, Cookie: cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), e, s.ctx);
  for (let i = 0; i < prints; i++) {
    const p = seedOrderableProof(db, account).proofId;
    s.proofs.push(p);
    if (e.CART_ENABLED === "1") assert.equal((await s.fetch("PUT", `/v1/cart/items/${p}`, { quantity: 1 })).status, 200);
  }
  return s;
}
async function open(browser, s, { path = "/cart/", viewport = { width: 1440, height: 1000 }, hasTouch = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch, locale: "en-GB" });
  await ctx.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => { const t = document.getElementById("ga-status")?.textContent; if (t && window.__said.at(-1) !== t) window.__said.push(t); }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const requests = [];
  await ctx.route(ORIGIN + "/**", (r) => r.fulfill({ contentType: "text/html", body: PAGES[new URL(r.request().url()).pathname] ?? "<!doctype html><title>Other</title>" }));
  await ctx.route(PAY + "/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Pay</title><h1>Payment page (stub)</h1>" }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request();
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    requests.push({ method: req.method(), path: new URL(req.url()).pathname, body: req.postData() ?? null });
    const h = { Origin: ORIGIN, Cookie: s.cookie, "content-type": "application/json" };
    if (req.headers()["idempotency-key"]) h["Idempotency-Key"] = req.headers()["idempotency-key"];
    const res = await W.default.fetch(new Request(req.url(), { method: req.method(), headers: h, body: req.postData() ?? undefined }), s.env, s.ctx);
    await s.ctx.flush();
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + path);
  return { page, ctx, requests };
}
const on = (page, id, screen) => page.waitForSelector(`#${id}[data-screen="${screen}"]`);
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const said = (page, re) => page.waitForFunction((src) => window.__said.some((t) => new RegExp(src).test(t)), re.source);

for (const name of BROWSERS) {
  const { browser, skip } = await launch(pw, name);
  const opts = { skip: skip ?? false, timeout: 60_000 };
  if (browser) browsers.push(browser);

  test(`${name}: keyboard only: change a quantity, remove a print, order the rest; the totals are announced`, opts, async () => {
    const s = await setup({ prints: 3 });
    const { page, ctx, requests } = await open(browser, s);
    await on(page, "ga-cart", "cart");
    assert.match(await page.textContent("#ga-cart-total"), eur(3 * UNIT));
    await page.focus(`[data-quantity="${s.proofs[0]}"]`);
    await page.keyboard.press("2");
    await said(page, /changed to 2\. Prints now/);
    assert.match(await page.textContent("#ga-cart-total"), eur(4 * UNIT));
    assert.equal(await page.evaluate(() => document.activeElement.dataset.quantity), s.proofs[0], "focus stays on the control");
    await page.focus(`[data-remove="${s.proofs[1]}"]`);
    await page.keyboard.press("Enter");
    await said(page, /Print removed\. Prints now/);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.remove), s.proofs[2], "focus moves to the next print");
    assert.deepEqual(requests.filter((r) => r.method === "PUT").map((r) => JSON.parse(r.body)), [{ quantity: 2 }]);

    await page.focus("#ga-cart-go");
    await page.keyboard.press("Enter");
    await on(page, "ga-checkout", "details");
    for (const f of ["name", "line1", "line2", "postal_code", "city", "region"]) await page.fill(`#ga-co-${f}`, ADDRESSES.DE[f] ?? "");
    await page.selectOption("#ga-co-country", "DE");
    await page.focus("#ga-co-price");
    await page.keyboard.press("Enter");
    await on(page, "ga-checkout", "quote");
    const rows = await page.locator("#ga-co-rows th").allTextContents();
    assert.deepEqual(rows.slice(0, 2).map((t) => [/^Print \d · 30 × 40 cm/.test(t), / × 2$/.test(t)]), [[true, true], [true, false]], rows.join("|"));
    await page.focus("#ga-co-continue");
    await page.keyboard.press("Enter");
    await on(page, "ga-checkout", "handoff");
    await page.focus("#ga-co-go");
    await page.keyboard.press("Enter");
    await page.waitForURL(PAY + "/**");
    const req = pay.calls.find((c) => c.op === "createCheckoutSession").input;
    assert.deepEqual([req.quantity, req.moreItems.length], [2, 1]);
    assert.equal(s.db.q("SELECT COUNT(*) n FROM order_lines")[0].n, 2);
    // Back at the cart: empty, with somewhere to go.
    await page.goto(ORIGIN + "/cart/");
    await on(page, "ga-cart", "empty");
    await ctx.close();
  });

  test(`${name}: a cart changed in another tab: the price is refused, a new one is made and works`, opts, async () => {
    const s = await setup();
    const { page, ctx } = await open(browser, s, { path: "/checkout/?cart=1" });
    await on(page, "ga-checkout", "details");
    for (const f of ["name", "line1", "postal_code", "city"]) await page.fill(`#ga-co-${f}`, ADDRESSES.DE[f]);
    await page.selectOption("#ga-co-country", "DE");
    await page.click("#ga-co-price");
    await on(page, "ga-checkout", "quote");
    await s.fetch("PUT", `/v1/cart/items/${s.proofs[1]}`, { quantity: 3 });
    await page.click("#ga-co-continue");
    await on(page, "ga-checkout", "handoff");
    await page.click("#ga-co-go");
    await on(page, "ga-checkout", "quote");
    assert.match(await page.textContent("#ga-co-expired [data-msg]"), /cart has changed/);
    assert.equal(s.db.q("SELECT COUNT(*) n FROM orders")[0].n, 0);
    await page.click("#ga-co-renew");
    await page.waitForFunction(() => document.getElementById("ga-co-renewed").hidden === false);
    assert.match((await page.locator("#ga-co-rows th").allTextContents())[1], /× 3$/);
    await page.click("#ga-co-continue");
    await page.click("#ga-co-go");
    await page.waitForURL(PAY + "/**");
    await ctx.close();
  });

  /** The cart's checkout on a page that stays when a payment page opens. */
  async function cartCheckout(s) {
    const { page, ctx } = await open(browser, s, { path: "/checkout/?cart=1" });
    const went = [];
    await ctx.route(PAY + "/**", (r) => { went.push(r.request().url()); return r.fulfill({ status: 204 }); });
    const gone = async (n) => { for (let i = 0; i < 250 && went.length < n; i++) await page.waitForTimeout(20); assert.equal(went.length, n); };
    const price = async (a) => {
      await on(page, "ga-checkout", "details");
      for (const f of ["name", "line1", "line2", "postal_code", "city"]) await page.fill(`#ga-co-${f}`, a[f]);
      await page.selectOption("#ga-co-country", a.country);
      await page.click("#ga-co-price");
      await on(page, "ga-checkout", "quote");
      await page.click("#ga-co-continue");
      await page.click("#ga-co-go");
    };
    const live = () => s.db.q("SELECT o.id, (SELECT SUM(quantity) FROM order_lines l WHERE l.order_id = o.id) prints FROM orders o WHERE status = 'awaiting_payment'");
    return { page, ctx, went, gone, price, live };
  }
  test(`${name}: unpaid orders hold two of the prints: each is shown and cancelled in turn, then the cart is one order; a new address on the same page prices the same prints`, opts, async () => {
    const s = await setup();
    for (const [i, proof_id] of s.proofs.entries()) {
      const q = await (await s.fetch("POST", "/v1/quotes", { proof_id, ship_to: ADDRESSES.DE })).json();
      const o = await W.default.fetch(new Request(API + "/v1/orders", { method: "POST", headers: { Origin: ORIGIN, Cookie: s.cookie, "content-type": "application/json", "Idempotency-Key": `cart-old-${i}-0123456789` }, body: JSON.stringify({ quote_id: q.quote.id }) }), s.env, s.ctx);
      assert.equal(o.status, 201);
    }
    const { page, ctx, went, gone, price, live } = await cartCheckout(s);
    await price(ADDRESSES.GB);
    await on(page, "ga-checkout", "earlier");
    assert.match(await page.textContent("#ga-co-new-prints"), /^2 prints · /);
    assert.match(await page.textContent("#ga-co-old-prints"), /^1 print · /);
    const first = await page.textContent("#ga-co-old-number");
    await page.click("#ga-co-replace");
    await page.waitForFunction((n) => document.getElementById("ga-co-old-number").textContent !== n, first);
    assert.equal(await page.textContent("#ga-co-earlier-note p"), `Order ${first} is cancelled. Another unpaid order has one of these prints.`);
    assert.equal(went.length, 0);
    await page.click("#ga-co-replace");
    await gone(1);
    assert.deepEqual(live().map((o) => o.prints), [2]);

    // The page is still here, and the order emptied the cart.
    await page.click("#ga-co-stay");
    await page.click("#ga-co-change");
    const made = live()[0].id;
    await price(ADDRESSES.DE);
    await on(page, "ga-checkout", "earlier");
    assert.match(await page.textContent("#ga-co-old-prints"), /^2 prints · /);
    await page.click("#ga-co-replace");
    await gone(2);
    assert.deepEqual(live().map((o) => o.prints), [2]);
    assert.notEqual(live()[0].id, made);
    await ctx.close();
  });

  test(`${name}: a new address after a cart order, then "Pay the earlier order": its prints leave the cart again, also after a reload; the new details still work after a Back`, opts, async () => {
    const s = await setup();
    const { page, ctx, went, gone, price, live } = await cartCheckout(s);
    await price(ADDRESSES.DE);
    await gone(1);
    const inCart = async () => (await (await s.fetch("GET", "/v1/cart")).json()).items.length;
    const kept = live()[0].id;
    await page.click("#ga-co-stay");
    await page.click("#ga-co-change");
    await price(ADDRESSES.GB);
    await on(page, "ga-checkout", "earlier");
    assert.equal(await inCart(), 2);
    await page.reload();
    await on(page, "ga-checkout", "quote");
    const pay1 = async () => { await page.click("#ga-co-continue"); await page.click("#ga-co-go"); await on(page, "ga-checkout", "earlier"); };
    await pay1();
    await page.click("#ga-co-pay-old");
    await gone(2);
    assert.equal(went[1], went[0]);
    assert.deepEqual([live()[0].id, await inCart()], [kept, 0]);
    // Back without paying, and the new details after all.
    await page.waitForFunction(() => !document.getElementById("ga-co-pay-old").hasAttribute("aria-busy"));
    await page.click("#ga-co-replace");
    await gone(3);
    assert.deepEqual(live().map((o) => o.prints), [2]);
    assert.notEqual(live()[0].id, kept);
    // The earlier order was paid when the buyer chose to cancel it: the same.
    await page.click("#ga-co-stay");
    await page.click("#ga-co-change");
    const last = live()[0].id;
    await price(ADDRESSES.DE);
    await on(page, "ga-checkout", "earlier");
    pay.complete([...pay.sessions.values()].find((x) => x.clientReferenceId === last).id);
    await Promise.all([page.waitForURL(`${ORIGIN}/checkout/return/?o=${last}`), page.click("#ga-co-replace")]);
    assert.equal(await inCart(), 0);
    await ctx.close();
  });

  test(`${name}: a print that cannot be ordered blocks the way on and says so; off, empty and signed out have their own words`, opts, async () => {
    const s = await setup();
    s.db.raw.exec("UPDATE variant_regions SET available = 0");
    let t = await open(browser, s);
    await on(t.page, "ga-cart", "cart");
    assert.equal(await t.page.getAttribute("#ga-cart-go", "aria-disabled"), "true");
    assert.equal(await t.page.getAttribute("#ga-cart-go", "href"), null);
    assert.match(await t.page.textContent("#ga-cart-list"), /Cannot be ordered/);
    // A refused change is said, and the control goes back to what the server holds.
    await t.page.selectOption(`[data-quantity="${s.proofs[0]}"]`, "4");
    await t.page.waitForFunction(() => document.getElementById("ga-cart-note").hidden === false);
    assert.equal(await t.page.inputValue(`[data-quantity="${s.proofs[0]}"]`), "1");
    await t.ctx.close();
    t = await open(browser, await setup({ env: { CART_ENABLED: "" } }));
    await on(t.page, "ga-cart", "closed");
    await t.ctx.close();
    const out = await setup({ prints: 0 });
    t = await open(browser, { ...out, cookie: "" });
    await on(t.page, "ga-cart", "signin");
    await t.ctx.close();
  });

  for (const width of [390, 320]) {
    test(`${name}: ${width} px with touch: change, remove, go on; nothing scrolls sideways, targets are 44 px, no axe violation`, opts, async (tc) => {
      const s = await setup();
      const { page, ctx } = await open(browser, s, { viewport: { width, height: 800 }, hasTouch: true });
      await on(page, "ga-cart", "cart");
      assert.ok(await noSideScroll(page));
      const small = await page.$$eval("#ga-cart select, #ga-cart button, #ga-cart .ga-btn, #ga-cart-list a", (els) => els.filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44).map((e) => e.outerHTML.slice(0, 80)));
      assert.deepEqual(small, []);
      if (AXE) {
        await page.addScriptTag({ content: AXE });
        assert.deepEqual(await page.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }).then((r) => r.violations.flatMap((v) => v.nodes.map((x) => `${v.id}: ${x.target.join(" ")}`)))), []);
      } else tc.diagnostic("axe-core not found: contrast and roles not checked here");
      await page.selectOption(`[data-quantity="${s.proofs[0]}"]`, "5");
      await said(page, /changed to 5/);
      await page.tap(`[data-remove="${s.proofs[1]}"]`);
      await said(page, /Print removed/);
      assert.ok(await noSideScroll(page));
      await page.tap("#ga-cart-go");
      await on(page, "ga-checkout", "details");
      assert.ok(await noSideScroll(page));
      await ctx.close();
    });
  }
}
