// REL-403 (#59) /checkout/return/, REL-405 (#65) receipt and status link,
// REL-504 (#68) / REL-410 (#61) order page: against the REAL worker
// in-process on the assembled tree (orders, payments fake, links, receipt,
// refunds). A small cookie jar stands in for the browser's cookies towards
// the API, so the one-order cookie from the link exchange is real.
// Run with `npm run test:browser` (ENGINE_BROWSERS=chromium,webkit).
import assert from "node:assert/strict";
import { test, after, beforeEach } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { makeCtx, ORIGIN, caller } from "../helpers/app.mjs";
import { makeEnv, seedAccount, seedMember, seedSession } from "../helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, paidOrder, seedOrder, ADDRESSES } from "../fixtures/commerce/builders.mjs";
import { deliver } from "../fixtures/payments/events.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const PAY = "https://pay.example.test";
const pw = await loadPlaywright();
const W = await loadCommerceWorker();
const bundle = (await build({ entryPoints: [join(api, "client", "order-status.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-ui.css", "assets/css/ga-checkout.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const strip = (p) => readFileSync(join(site, p), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/, "");
const page = (b) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Order</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" role="status" aria-live="polite"></div><div id="ga-alert" role="alert"></div>${b}<script>${bundle}</script></body></html>`;
const PAGES = { "/checkout/return/": page(strip("checkout/return/index.html")), "/orders/view/": page(strip("orders/view/index.html")), "/orders/": page(strip("orders/index.html")) };
const AXE = (() => { try { return readFileSync(process.env.AXE_CORE || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; } })();

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
let pay;
let sup;
beforeEach(() => { pay = new W.FakePayments(); W.resetFakePayments(pay); sup = new W.MockSupplier(); W.resetMockSupplier(sup); W.registerOrderMailer(null); });
const PJ = (s) => ({ order_id: s.orderId, job_id: s.jobId });
const holdUntil = (s) => s.db.raw.prepare("SELECT hold_until FROM job_fulfilment WHERE job_id = ?").get(s.jobId).hold_until;
const SKU = "SYN-GICLEE-30X40-EU";
const quietly = async (fn) => { const e = console.error, l = console.log; console.error = console.log = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; } };

let n = 0;
/** An order awaiting payment, made through the real quote and order routes. */
async function unpaidOrder() {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: ORIGIN });
  const account = seedMember(db, `r${++n}@example.test`);
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const proof = seedOrderableProof(db, account);
  const q = await call("POST", "/v1/quotes", { cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  const o = await call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `rt-${n}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const sid = () => db.raw.prepare("SELECT session_id FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no DESC").get(orderId).session_id;
  return { db, env, cookie, orderId, sid, url: o.json.checkout.url };
}

async function open(browser, s, path, { owner = true, viewport = { width: 1440, height: 1000 }, hasTouch = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch });
  const jar = new Map(owner ? [[s.cookie.split("=")[0], s.cookie.split("=").slice(1).join("=")]] : []);
  const requests = [];
  const wctx = makeCtx();
  await ctx.addInitScript(() => {
    window.__said = [];
    window.__h0 = history.length; // before any page script
    new MutationObserver(() => {
      for (const id of ["ga-status", "ga-alert"]) { const t = document.getElementById(id)?.textContent; if (t && window.__said.at(-1) !== t) window.__said.push(t); }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await ctx.route(ORIGIN + "/**", (r) => {
    const u = new URL(r.request().url());
    requests.push({ kind: "page", url: r.request().url(), referer: r.request().headers().referer ?? null });
    r.fulfill({ contentType: "text/html", body: PAGES[u.pathname] ?? "<!doctype html><title>x</title><h1>Other page</h1>" });
  });
  await ctx.route(PAY + "/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Pay</title><h1>Payment page (stub)</h1>" }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request();
    if (req.method() === "OPTIONS") { // the worker's own preflight answer
      const pre = await W.default.fetch(new Request(req.url(), { method: "OPTIONS", headers: req.headers() }), s.env, wctx);
      return r.fulfill({ status: pre.status, headers: Object.fromEntries(pre.headers) });
    }
    requests.push({ kind: "api", method: req.method(), url: req.url(), body: req.postData() ?? null, referer: req.headers().referer ?? null });
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await W.default.fetch(new Request(req.url(), { method: req.method(), headers: { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}), "content-type": "application/json", ...(req.headers()["idempotency-key"] ? { "Idempotency-Key": req.headers()["idempotency-key"] } : {}) }, body: req.postData() ?? undefined }), s.env, wctx);
    await wctx.flush();
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [kv, ...attrs] = sc.split(";"); const [k, ...v] = kv.split("=");
      if (attrs.some((a) => /max-age=0/i.test(a.trim()))) jar.delete(k.trim()); else jar.set(k.trim(), v.join("="));
    }
    const headers = Object.fromEntries([...res.headers].filter(([k]) => k !== "set-cookie"));
    r.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
  });
  const p = await ctx.newPage();
  await p.goto(ORIGIN + path);
  return { page: p, ctx, requests, jar };
}
const active = (p) => p.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const axe = async (p) => { await p.addScriptTag({ content: AXE }); return p.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }).then((r) => r.violations.flatMap((v) => v.nodes.map((x) => `${v.id}: ${x.target.join(" ")}`)))); };

for (const name of BROWSERS) {
  test(`${name}: return page: abandoned → Resume opens the same payment page; ?o= leaves the address bar; reload re-enters from this tab`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await unpaidOrder();
    const { page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await active(p), "ga-ret-notice", "focus lands on the result notice");
    assert.equal(await p.textContent("#ga-ret-heading"), "Your order is saved. It is not paid yet.");
    assert.equal(new URL(p.url()).search, "", "the order id is not left in the address bar");
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the return page");
    await p.reload();
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "Your order is saved. It is not paid yet.");
    const before = pay.sessions.size;
    await Promise.all([p.waitForURL(PAY + "/**"), p.click("text=Resume payment")]);
    assert.equal(p.url(), s.url, "the open attempt's own page");
    assert.equal(pay.sessions.size, before, "no new session while the attempt is open");
    await ctx.close();
  });

  test(`${name}: return page: declined → Try again reopens the open page; expired → a new page; pending polls with no pay button; paid links the receipt`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    // one order per outcome: the server reads the provider at most once per 5 s per order
    let s = await unpaidOrder();
    pay.decline(s.sid());
    let { page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "The payment did not go through.");
    assert.match(await p.textContent("#ga-ret-body"), /only ever one open payment page/);
    let mark = pay.sessions.size;
    await Promise.all([p.waitForURL(PAY + "/**"), p.click("#ga-ret-actions >> text=Try again")]);
    assert.equal(p.url(), s.url, "the still-open page takes another card; no second page");
    assert.equal(pay.sessions.size, mark);
    await ctx.close();

    s = await unpaidOrder();
    pay.lapse(s.sid());
    ({ page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`));
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "The payment page timed out.");
    mark = pay.sessions.size;
    await Promise.all([p.waitForURL(PAY + "/**"), p.click("text=Open a new payment page")]);
    assert.equal(pay.sessions.size, mark + 1, "a new page");
    assert.notEqual(p.url(), s.url);
    await ctx.close();

    s = await unpaidOrder();
    // completed at the provider but not paid yet: pending, no pay button, polls
    pay.complete(s.sid(), { paymentStatus: "unpaid" });
    ({ page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`));
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "We are confirming with the bank. You do not need to pay again.");
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (els) => els.map((e) => e.textContent)), ["Check now"]);
    assert.equal(await p.locator("#ga-ret-actions .ga-btn--accent").count(), 0, "waiting is not an action: no red button");
    assert.match(await p.textContent("#ga-ret-poll"), /Checking again/);
    // the bank confirms: the next poll shows paid and announces it
    pay.complete(s.sid(), { paymentStatus: "paid" });
    await p.waitForFunction(() => document.getElementById("ga-ret-heading").textContent.startsWith("Payment received"), null, { timeout: 15000 });
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (els) => els.map((e) => e.textContent)), ["View the receipt", "Track this order"]);
    await p.waitForFunction((t) => window.__said.includes(t), "Payment received. Your print is ordered."); // announce() writes on the next frame
    await ctx.close();
  });

  test(`${name}: return page: Check now or a second tab while the bank confirms never says "not paid"; a provider that cannot be reached says checking, then recovers`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const PENDING = "We are confirming with the bank. You do not need to pay again.";
    const actions = (p) => p.$$eval("#ga-ret-actions > *", (els) => els.map((e) => e.textContent));
    let s = await unpaidOrder();
    pay.complete(s.sid(), { paymentStatus: "unpaid" });
    const a = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`);
    await a.page.waitForSelector('[data-view="result"]');
    for (let i = 0; i < 2; i++) {
      await Promise.all([a.page.waitForResponse((r) => r.url().includes("refresh=1")), a.page.click("text=Check now")]);
      await a.page.waitForTimeout(100); // the answer is drawn
      assert.equal(await a.page.textContent("#ga-ret-heading"), PENDING);
      assert.deepEqual(await actions(a.page), ["Check now"]);
    }
    const b = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`);
    await b.page.waitForSelector('[data-view="result"]');
    assert.equal(await b.page.textContent("#ga-ret-heading"), PENDING);
    await a.ctx.close(); await b.ctx.close();

    s = await unpaidOrder();
    pay.complete(s.sid(), { paymentStatus: "unpaid" });
    pay.script.retrieveSession = () => { throw new W.PaymentError("unavailable", "down"); };
    const c = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`, { viewport: { width: 320, height: 700 } });
    await c.page.waitForSelector('[data-view="result"]');
    assert.equal(await c.page.textContent("#ga-ret-heading"), "We are checking your payment.");
    assert.deepEqual(await actions(c.page), ["Check now"]);
    assert.equal(await active(c.page), "ga-ret-notice");
    assert.equal(await noSideScroll(c.page), true);
    if (AXE) assert.deepEqual(await axe(c.page), [], "axe while checking");
    delete pay.script.retrieveSession;
    await c.page.waitForFunction((h) => document.getElementById("ga-ret-heading").textContent === h, PENDING, { timeout: 15000 });
    await c.ctx.close();
  });

  test(`${name}: return page: an earlier order that was already paid says why no new one was made; an order cancelled unpaid never says paid`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await unpaidOrder();
    pay.complete(s.sid());
    let { page: p, ctx } = await open(l.browser, s, "/x");
    await p.evaluate((id) => sessionStorage.setItem("ga.checkout.kept", id), s.orderId);
    await p.goto(`${ORIGIN}/checkout/return/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "Payment received. Your print is ordered.");
    assert.match(await p.textContent("#ga-ret-body"), /^This is your earlier order\. You had already paid for it, so it was not cancelled and no new order was made\./);
    await ctx.close();

    const u = await unpaidOrder();
    const r = await caller(W.default, u.env)("POST", `/v1/orders/${u.orderId}/cancel`, { cookie: u.cookie, body: {}, headers: { "Idempotency-Key": "cancel-0123456789abcdef" } });
    assert.equal(r.status, 200, r.text);
    ({ page: p, ctx } = await open(l.browser, u, `/checkout/return/?o=${u.orderId}`));
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "This order is cancelled. Nothing was charged.");
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (x) => x.map((e) => e.textContent)), ["Back to your piece", "Start a new order"]);
    await p.goto(`${ORIGIN}/orders/view/?o=${u.orderId}`);
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await p.isVisible("#ga-ord-cancel"), false);
    assert.equal(await p.isVisible("#ga-ord-unpaid-cancel"), false);
    assert.doesNotMatch(await p.innerText("main"), /refund|paid/i);
    await ctx.close();
  });

  test(`${name}: after a lookup: the order opens from this tab with a bare address, also after a reload; ?o= or a mailed link wins and ends it; a lost grant clears it`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder();
    const visitor = seedSession(s.db, seedAccount(s.db, "guest")).cookie;
    s.db.raw.prepare("INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) SELECT account_id, ?, 'lookup', 1, 9999999999 FROM sessions WHERE id_hash = (SELECT id_hash FROM sessions ORDER BY rowid DESC LIMIT 1)").run(s.orderId);
    const { page: p, ctx, requests } = await open(l.browser, { ...s, cookie: visitor }, "/x");
    const keep = (id) => p.evaluate((v) => sessionStorage.setItem("ga.order.lookup", v), id);
    const kept = () => p.evaluate(() => sessionStorage.getItem("ga.order.lookup"));
    const at = async (path, view) => { await p.goto(ORIGIN + path); await p.waitForSelector(`#ga-order[data-view="${view}"]`); };
    await keep(s.orderId);
    await at("/orders/view/", "order");
    assert.equal(await p.textContent("#ga-ord-h"), "Paid. Production starts shortly.");
    assert.match(await p.textContent("#ga-ord-number"), /^GA-/);
    assert.equal(await p.textContent("#ga-ord-band-text"), "Opened with the code from your email. This page shows this one order only.");
    assert.equal(await p.isVisible("#ga-ord-band"), true);
    assert.equal(await p.isVisible("#ga-ord-end"), false);
    await p.reload();
    await p.waitForSelector('#ga-order[data-view="order"]');
    assert.equal(p.url(), `${ORIGIN}/orders/view/`);
    assert.ok(requests.filter((r) => r.kind === "page").every((r) => !r.url.includes(s.orderId)));

    // An address or a mailed link that names an order is the one that opens.
    const other = `ord_${"a".repeat(32)}`;
    await at(`/orders/view/?o=${other}`, "notfound");
    assert.equal(await kept(), null);
    await at("/orders/view/", "notfound");
    assert.equal(await p.textContent("#ga-ord-h"), "Which order?");
    await keep(other);
    const link = new URL(await W.mintStatusLink(s.env, s.orderId));
    await p.goto(ORIGIN + "/x");
    await at(link.pathname + link.hash, "order");
    assert.match(await p.textContent("#ga-ord-band-text"), /link from your email/);
    assert.equal(await p.isVisible("#ga-ord-end"), true);
    assert.equal(await kept(), null);
    await p.click("#ga-ord-end");
    await p.waitForSelector('#ga-order[data-view="ended"]');

    // Also when that address or link opens nothing: a reload must not show the other order.
    await keep(s.orderId);
    await at("/orders/view/?o=ord_bad", "notfound");
    assert.equal(await p.textContent("#ga-ord-h"), "Which order?");
    assert.equal(await kept(), null);
    await keep(s.orderId);
    await p.goto(ORIGIN + "/x");
    await at(`/orders/view/#t=${"A".repeat(43)}`, "notfound");
    assert.equal(await p.textContent("#ga-ord-h"), "This link no longer works.");
    await p.reload();
    await p.waitForSelector('#ga-order[data-view="notfound"]');
    assert.equal(await p.textContent("#ga-ord-h"), "Which order?");

    // Signed out, or the grant ran out.
    s.db.raw.exec("DELETE FROM order_grants");
    await keep(s.orderId);
    await at("/orders/view/", "notfound");
    assert.equal(await p.textContent("#ga-ord-h"), "We could not open this order.");
    assert.equal(await kept(), null);
    await ctx.close();
  });

  test(`${name}: a forged or unknown order id shows nothing of any order`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await unpaidOrder();
    const { page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=ord_${"0".repeat(32)}`);
    await p.waitForSelector('[data-view="notfound"]');
    assert.equal(await p.textContent("#ga-ret-h"), "We could not find this order.");
    assert.equal(await p.isHidden("#ga-ret-number"), true);
    await ctx.close();
  });

  test(`${name}: status link: the token leaves the address bar before any request, goes only in one POST body, history unchanged; reload keeps the order; receipt from the record`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const link = await W.mintStatusLink(s.env, s.orderId);
    const token = new URL(link).hash.slice(3);
    const { page: p, ctx, requests, jar } = await open(l.browser, s, new URL(link).pathname + new URL(link).hash, { owner: false });
    await p.waitForSelector('[data-view="order"]');
    assert.equal(new URL(p.url()).hash, "", "no fragment left");
    assert.equal(new URL(p.url()).searchParams.get("o"), s.orderId);
    assert.deepEqual(await p.evaluate(() => [history.length - window.__h0]), [0], "history length unchanged since before the first script");
    const withToken = requests.filter((r) => JSON.stringify(r).includes(token));
    assert.equal(withToken.length, 1, JSON.stringify(withToken.map((r) => r.url)));
    assert.equal(withToken[0].method, "POST");
    assert.ok(withToken[0].url.endsWith("/v1/orders/link/exchange") && !withToken[0].url.includes(token));
    assert.ok(jar.has("__Host-ga_o"), "a one-order cookie, not the owner's session");
    assert.equal(await p.isVisible("#ga-ord-band"), true);

    // receipt amounts are the order record's
    await p.waitForSelector("#ga-ord-receipt:not([hidden])");
    const money = (m) => new Intl.NumberFormat("en", { style: "currency", currency: s.snap.currency }).format(m / 100);
    assert.equal(await p.textContent("#ga-ord-rc-total"), money(s.snap.amount_paid_minor ?? s.snap.total_minor));
    assert.equal(await p.getAttribute("#ga-ord-timeline li[aria-current=step]", "aria-current"), "step");
    assert.equal(await p.$$eval("#ga-ord-timeline > li", (li) => li.length), 5);
    assert.match(await p.textContent("#ga-ord-timeline li[aria-current=step]"), /Paid · Now|In production · Now/);

    const number = s.db.raw.prepare("SELECT public_number FROM orders WHERE id = ?").get(s.orderId).public_number;
    assert.match(await p.textContent("#ga-ord-number"), new RegExp(number));
    await p.reload();
    await p.waitForSelector('[data-view="order"]');
    assert.match(await p.textContent("#ga-ord-number"), new RegExp(number));
    assert.equal(requests.filter((r) => JSON.stringify(r).includes(token)).length, 1, "reload never resends the token");

    // Refresh status announces; End this session revokes and clears the cookie
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => /No change|Status updated/.test(document.getElementById("ga-ord-live").textContent));
    await p.click("#ga-ord-end");
    await p.waitForSelector('[data-view="ended"]');
    assert.equal(jar.has("__Host-ga_o"), false);
    await ctx.close();
  });

  test(`${name}: order page: refund pending, refund failed and under review each read in words; 320 px no sideways scroll; axe`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const now = Math.floor(Date.now() / 1000);
    const refund = (state, id) => s.db.raw.prepare(`INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'ops', ?, ?, 'ops:test', ?, ?)`).run(id, s.orderId, s.db.q("SELECT payment_intent_id p FROM orders")[0].p, s.snap.total_minor, s.snap.total_minor, s.snap.currency, state, `refund:${id}`, now, now);
    refund("pending", "rf_1");
    let { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 320, height: 640 }, hasTouch: true });
    await p.waitForSelector('[data-view="order"]');
    // the heading takes the focus once the certificate and receipt have been read, after the order is shown
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-h");
    assert.equal(await p.textContent("#ga-ord-h"), "Your refund is on its way.");
    assert.ok(await noSideScroll(p), "320 px");
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the order page");
    s.db.raw.prepare("UPDATE refunds SET state = 'failed', failure_code = 'expired_card' WHERE id = 'rf_1'").run();
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => document.getElementById("ga-ord-h").textContent === "The refund did not go through.");
    assert.match(await p.textContent("#ga-ord-notice-b"), /You do not need to pay again or order again/);
    // the live region is written on the next animation frame; WebKit can still read it empty here
    await p.waitForFunction(() => /Status updated: The refund did not go through\./.test(document.getElementById("ga-ord-live").textContent));
    assert.ok(!(await p.textContent("main")).includes("expired_card"), "no provider reason code on the page");
    await ctx.close();

    s.db.raw.prepare("DELETE FROM refunds").run();
    s.db.raw.prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, opened_at, updated_at) VALUES ('dp_1', ?, 'pi_x', ?, ?, 'fraudulent', 'needs_response', ?, ?)").run(s.orderId, s.snap.total_minor, s.snap.currency, now, now);
    ({ page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`));
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await p.textContent("#ga-ord-h"), "This order is under review.");
    assert.ok(!(await p.textContent("main")).includes("fraudulent"));
    await ctx.close();
  });

  test(`${name}: delivery evidence: the server timeline follows the mock supplier; tracking link only over https; supplier-confirmed delivery says so`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const at = holdUntil(s) + 1;
    await quietly(() => W.tick(s.env, PJ(s), at));
    const soid = s.db.raw.prepare("SELECT supplier_order_id FROM production_jobs WHERE id = ?").get(s.jobId).supplier_order_id;
    sup.advance(soid, "shipped", { id: "shp_b", tracking_url: "javascript:alert(1)" });
    await quietly(() => W.tick(s.env, PJ(s), at + 60));
    const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await p.textContent("#ga-ord-timeline li[aria-current=step] span"), "Shipped ");
    assert.equal(await p.locator("#ga-ord-ship a, #ga-ord-track:visible").count(), 0, "javascript: tracking is text, not a link");
    assert.match(await p.textContent("#ga-ord-ship"), /SynthPost · tracking number SYN/);
    assert.equal(await p.$$eval("#ga-ord-timeline > li", (li) => li[0].querySelector("span").textContent), "Order placed ");
    sup.advance(soid, "delivered");
    await quietly(() => W.tick(s.env, PJ(s), at + 86400));
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => /Status updated/.test(document.getElementById("ga-ord-live").textContent));
    assert.match(await p.textContent("#ga-ord-delivery"), /^Delivered .*, as reported by our print partner\.$/);
    assert.equal(await p.textContent("#ga-ord-timeline li[aria-current=step] span"), "Delivered ");
    await p.reload();
    await p.waitForSelector('[data-view="order"]');
    assert.match(await p.textContent("#ga-ord-delivery"), /as reported by our print partner/, "re-entry after reload reads the same server state");
    await ctx.close();
  });

  test(`${name}: #65/#68 order page: each step once with its label; the carrier link only once shipped (https, named); an estimate is not a confirmed delivery; Refresh keeps focus and speaks in its status region`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const at = holdUntil(s) + 1;
    await quietly(() => W.tick(s.env, PJ(s), at));
    const soid = s.db.raw.prepare("SELECT supplier_order_id FROM production_jobs WHERE id = ?").get(s.jobId).supplier_order_id;
    const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 390, height: 844 }, hasTouch: true });
    await p.waitForSelector('[data-view="order"]');
    const steps = () => p.$$eval("#ga-ord-timeline > li > span:first-child", (x) => x.map((e) => e.textContent.trim()));
    let labels = await steps();
    t.diagnostic(`steps in production: ${JSON.stringify(labels)}`);
    assert.equal(new Set(labels).size, labels.length, "no step twice");
    assert.ok(labels.some((x) => /placed/i.test(x)) && labels.some((x) => /^Paid/i.test(x)), "placed and paid each appear");
    assert.ok(labels.some((x) => /production/i.test(x)), "the production step is labelled");
    assert.match(await p.textContent("#ga-ord-timeline li[aria-current=step] span"), /production/i);
    assert.equal(await p.locator("#ga-ord-ship a, #ga-ord-track:visible").count(), 0, "no carrier link before shipping");
    const before = await p.$("#ga-ord-delivery") ? await p.textContent("#ga-ord-delivery") : "";
    assert.doesNotMatch(before, /^Delivered/, "nothing claims delivery yet");
    // shipped with an https tracking link; Refresh by keyboard keeps focus on Refresh
    sup.advance(soid, "shipped", { id: "shp_c", tracking_url: "https://track.example.test/SYN123" });
    await quietly(() => W.tick(s.env, PJ(s), at + 60));
    await p.focus("#ga-ord-refresh"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => /Status updated/.test(document.getElementById("ga-ord-live").textContent));
    assert.equal(await active(p), "ga-ord-refresh", "focus stays on Refresh");
    assert.equal(await p.getAttribute("#ga-ord-live", "role"), "status");
    const link = await p.$eval("#ga-ord-track", (a) => ({ name: a.textContent, href: a.href, rel: a.rel }));
    assert.match(link.name, /^Track the parcel with \S.* \(opens in a new tab\)$/, "the link is named by its carrier and says it opens a tab");
    assert.equal(link.href, "https://track.example.test/SYN123");
    assert.match(link.rel, /noopener/);
    labels = await steps();
    assert.equal(new Set(labels).size, labels.length, "no step twice after the refresh");
    const shipped = await p.$("#ga-ord-delivery") ? await p.textContent("#ga-ord-delivery") : "";
    t.diagnostic(`delivery text when shipped: ${JSON.stringify(shipped)}`);
    if (shipped) assert.match(shipped, /^Expected between .* An estimate, not a promise\.$/, "an estimate says it is one");
    // delivered: confirmed by the partner, not an estimate; Refresh again with no change says so
    sup.advance(soid, "delivered");
    await quietly(() => W.tick(s.env, PJ(s), at + 86400));
    await p.focus("#ga-ord-refresh"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => /Status updated: /.test(document.getElementById("ga-ord-live").textContent) && /Delivered/.test(document.getElementById("ga-ord-delivery")?.textContent || ""));
    assert.doesNotMatch(await p.textContent("#ga-ord-delivery"), /Estimated|estimate/);
    await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.getElementById("ga-ord-live").textContent === "No change since the last check.");
    assert.equal(await active(p), "ga-ord-refresh");
    labels = await steps();
    assert.equal(new Set(labels).size, labels.length);
    assert.ok(await noSideScroll(p), "390 px");
    if (AXE) assert.deepEqual(await axe(p), [], "axe when delivered");
    await ctx.close();
  });

  test(`${name}: attention: owner corrects the address by keyboard (errors summarised, country fixed); the attention row resolves once`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    sup.skus[SKU].countries = ["FR"];
    await quietly(() => W.tick(s.env, PJ(s), holdUntil(s) + 1));
    sup.skus[SKU].countries = ["DE", "FR"];
    assert.equal(s.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(s.orderId).status, "needs_attention");

    const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 320, height: 640 }, hasTouch: true });
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await p.textContent("#ga-ord-h"), "Please check your delivery address.");
    assert.match(await p.textContent("#ga-ord-notice-b"), /We decide by .*full refund/);
    assert.equal(await p.isVisible("#ga-ord-fix"), true);
    // the attention state also offers the report path: the problem report and the /support/ link for this order
    assert.equal(await p.isVisible("#ga-ord-report"), true, "report a problem is offered while the order needs attention");
    assert.equal(await p.getAttribute("#ga-ord-support", "href"), `/support/?o=${encodeURIComponent(s.orderId)}`);
    assert.equal(await p.inputValue("#ga-ord-fix-country"), "Germany");
    assert.equal(await p.getAttribute("#ga-ord-fix-country", "readonly"), "");
    assert.ok(await noSideScroll(p), "320 px with the form");
    if (AXE) assert.deepEqual(await axe(p), [], "axe with the correction form");
    // the known address is filled in; clear it. keyboard: submit empty → summary focused → first link moves focus to the field
    assert.deepEqual(await p.$$eval("#ga-ord-fix-fields input", (x) => x.map((e) => e.value)), ["Test Käuferin", "Musterstraße 1", "", "10115", "Berlin", "", "Germany"]);
    for (const f of ["name", "line1", "postal_code", "city"]) await p.fill(`#ga-ord-fix-${f}`, "");
    await p.focus("#ga-ord-fix-send");
    await p.keyboard.press("Enter");
    await p.waitForSelector("#ga-ord-fix-summary:not([hidden])");
    assert.equal(await active(p), "ga-ord-fix-summary");
    await p.keyboard.press("Tab"); await p.keyboard.press("Enter");
    assert.equal(await active(p), "ga-ord-fix-name");
    assert.equal(await p.getAttribute("#ga-ord-fix-name", "aria-invalid"), "true");
    for (const [f, v] of [["name", "Test Käuferin"], ["line1", "Korrekturweg 2"], ["postal_code", "10117"], ["city", "Berlin"]]) await p.fill(`#ga-ord-fix-${f}`, v);
    await p.focus("#ga-ord-fix-send");
    await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.getElementById("ga-ord-fix").hidden);
    await p.waitForFunction((t) => window.__said.includes(t), "Address saved. We are sending the order again."); // announce() writes on the next frame
    assert.notEqual(await p.textContent("#ga-ord-h"), "Please check your delivery address.");
    const att = s.db.raw.prepare("SELECT resolution, resolved_at FROM order_attention WHERE order_id = ?").get(s.orderId);
    assert.equal(att.resolution, "resubmitted");
    assert.ok(att.resolved_at);
    const fixes = s.db.raw.prepare("SELECT ship_to_json FROM order_addresses WHERE order_id = ? AND reason = 'address_fix'").all(s.orderId);
    assert.equal(fixes.length, 1, "one revision for one press");
    assert.equal(JSON.parse(fixes[0].ship_to_json).country, "DE");
    await ctx.close();
  });

  test(`${name}: #84 the action-needed mail: its link opens the order; the signed-in owner corrects the address there, any other reader is told to sign in`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const mails = [];
    W.registerOrderMailer(async (m) => { mails.push(m); return { ok: true, id: `m${mails.length}` }; });
    sup.skus[SKU].countries = ["FR"];
    await quietly(() => W.tick(s.env, PJ(s), holdUntil(s) + 1));
    await quietly(() => W.drainOutbox(s.env, holdUntil(s) + 2));
    const mail = mails.find((m) => m.template === "order_issue_action_needed");
    assert.ok(mail, "the notice was sent");
    const link = new URL(mail.params.status_url);
    assert.equal(link.origin, ORIGIN);
    const path = link.pathname + link.hash;
    for (const owner of [false, true]) {
      const { page: p, ctx } = await open(l.browser, s, path, { owner, viewport: { width: 390, height: 844 }, hasTouch: true });
      await p.waitForSelector('[data-view="order"]');
      assert.equal(new URL(p.url()).hash, "", "the token leaves the address bar");
      assert.equal(await p.textContent("#ga-ord-h"), owner ? "Please check your delivery address." : "We need a corrected delivery address.");
      assert.equal(await p.isVisible("#ga-ord-fix"), owner);
      assert.equal(await p.isVisible("#ga-ord-band"), !owner, "only a link reader is told so");
      if (owner) {
        for (const [f, v] of [["name", "Test Käuferin"], ["line1", "Korrekturweg 2"], ["postal_code", "10117"], ["city", "Berlin"]]) await p.fill(`#ga-ord-fix-${f}`, v);
        await p.focus("#ga-ord-fix-send"); await p.keyboard.press("Enter");
        await p.waitForFunction(() => document.getElementById("ga-ord-fix").hidden);
        assert.equal(s.db.raw.prepare("SELECT resolution FROM order_attention WHERE order_id = ?").get(s.orderId).resolution, "resubmitted");
      }
      assert.ok(await noSideScroll(p));
      await ctx.close();
    }
  });

  test(`${name}: report a problem: keyboard, character count, one report for a double press, the list survives reload; a link reader sees the report but not its text`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const { page: p, ctx, requests } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 390, height: 844 }, hasTouch: true });
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await p.isVisible("#ga-ord-rp-form"), true);
    assert.equal(await p.getAttribute("#ga-ord-support", "href"), `/support/?o=${s.orderId}`, "photos and returns go to /support/ for this order");
    // nothing chosen: the error says so and takes focus
    await p.focus("#ga-ord-rp-send"); await p.keyboard.press("Enter");
    await p.waitForSelector("#ga-ord-rp-err:not([hidden])");
    assert.equal(await active(p), "ga-ord-rp-err");
    assert.equal(await p.textContent("#ga-ord-rp-msg"), "Choose what went wrong.");
    await p.focus("#ga-ord-rp-damage"); await p.keyboard.press("Space");
    assert.equal(await p.isChecked("#ga-ord-rp-damage"), true);
    await p.focus("#ga-ord-rp-text"); await p.keyboard.type("The corner is bent.");
    assert.equal(await p.textContent("#ga-ord-rp-count"), "19 of 1000 characters");
    await p.evaluate(() => { const b = document.getElementById("ga-ord-rp-send"); b.click(); b.click(); });
    await p.waitForFunction(() => document.querySelectorAll("#ga-ord-issues li").length === 1);
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) AS n FROM order_issues WHERE order_id = ?").get(s.orderId).n, 1, "a double press makes one report");
    assert.match(await p.textContent("#ga-ord-issues"), /Arrived damaged · Open, we reply by email/);
    assert.match(await p.textContent("#ga-ord-issues"), /The corner is bent\./, "the owner sees their own text");
    // the list is drawn inside load(); focus moves to the heading right after it, so wait for that, then check
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-rp-done-h", null, { timeout: 5000 }).catch(() => {});
    assert.equal(await active(p), "ga-ord-rp-done-h");
    assert.equal(await p.textContent("#ga-ord-rp-done-h"), "We have your report.");
    assert.ok(await p.$$eval("#ga-ord-timeline li", (li) => li.some((x) => x.textContent.includes("Problem reported"))));
    assert.ok(!requests.some((r) => r.url.includes("corner")), "the text is never in a URL");
    if (AXE) assert.deepEqual(await axe(p), [], "axe with the report form and list");
    await p.reload();
    await p.waitForSelector('[data-view="order"]');
    await p.waitForFunction(() => document.querySelectorAll("#ga-ord-issues li").length === 1);
    await ctx.close();

    // the same order by status link: a link reader may report (#202: order access), never sees the owner's text, never fixes the address
    const link = await W.mintStatusLink(s.env, s.orderId);
    const r = await open(l.browser, s, new URL(link).pathname + new URL(link).hash, { owner: false });
    await r.page.waitForSelector('[data-view="order"]');
    await r.page.waitForFunction(() => document.querySelectorAll("#ga-ord-issues li").length === 1);
    assert.match(await r.page.textContent("#ga-ord-issues"), /Arrived damaged/);
    assert.equal(await r.page.isVisible("#ga-ord-fix"), false);
    assert.ok(!(await r.page.textContent("main")).includes("The corner is bent"), "a link reader never sees the description");
    await r.ctx.close();
  });

  const press = async (p, id) => { // Tab until the control has focus: keyboard only
    for (let i = 0; i < 80; i++) { if ((await p.evaluate(() => document.activeElement?.id)) === id) return; await p.keyboard.press("Tab"); }
    assert.fail(`${id} was not reached with Tab`);
  };

  test(`${name}: #68 /orders/: signed out, empty with a way to make a piece, then the buyer's own orders by page; no example`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    let { page: p, ctx } = await open(l.browser, s, "/orders/", { owner: false });
    await p.waitForSelector('[data-view="signin"]');
    assert.equal(await p.getAttribute('[data-view-only="signin"] a', "href"), "/account/?next=/orders/");
    await ctx.close();

    const none = { ...s, cookie: seedSession(s.db, seedMember(s.db, `none${++n}@example.test`)).cookie };
    ({ page: p, ctx } = await open(l.browser, none, "/orders/", { viewport: { width: 320, height: 640 }, hasTouch: true }));
    await p.waitForSelector('[data-view="empty"]');
    assert.equal(await p.getAttribute('[data-view-only="empty"] a', "href"), "/make/");
    assert.ok(await noSideScroll(p));
    await ctx.close();

    for (let i = 0; i < 24; i++) await seedOrder(s.db, s.account, { now: Math.floor(Date.now() / 1000) - 3600 * (i + 1) });
    ({ page: p, ctx } = await open(l.browser, s, "/orders/", { viewport: { width: 320, height: 640 }, hasTouch: true }));
    await p.waitForSelector('[data-view="list"]');
    assert.equal(await p.$$eval("#ga-ol-list > li", (x) => x.length), 20);
    assert.ok(await noSideScroll(p), "320 px list");
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the list");
    await press(p, "ga-ol-more"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.querySelectorAll("#ga-ol-list > li").length === 25);
    const hrefs = await p.$$eval("#ga-ol-list a", (a) => a.map((x) => x.getAttribute("href")));
    assert.equal(new Set(hrefs).size, 25, "no order twice");
    assert.ok(hrefs.includes(`/orders/view/?o=${s.orderId}`));
    assert.equal(await p.isVisible("#ga-ol-more"), false);
    assert.doesNotMatch(await p.content(), /GA-EXAMPLE|Nothing about the window|signature on delivery/);
    await ctx.close();
  });

  test(`${name}: #68/#66 keyboard only: open an order from the list, open and keep in the cancel dialog, report a problem, then cancel for real: Cancelled and Refund pending in words`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const { page: p, ctx, requests } = await open(l.browser, s, "/orders/", { viewport: { width: 320, height: 640 }, hasTouch: true });
    await p.waitForSelector('[data-view="list"]');
    await p.focus("#ga-ol-list a"); await p.keyboard.press("Enter");
    await p.waitForSelector('#ga-order[data-view="order"]');
    assert.match(await p.textContent("#ga-ord-cx-text"), /^You can cancel until \d+ \w+ \d{4}, .* full refund/);
    await press(p, "ga-ord-cx-open"); await p.keyboard.press("Enter");
    assert.equal(await active(p), "ga-ord-cx-dh");
    assert.ok(await noSideScroll(p), "320 px with the dialog");
    if (AXE) assert.deepEqual(await axe(p), [], "axe with the dialog");
    await press(p, "ga-ord-cx-no"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-cx-open");
    await p.keyboard.press("Enter"); await p.keyboard.press("Escape");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-cx-open");
    assert.equal(requests.filter((r) => r.url.endsWith("/cancel")).length, 0, "keeping the order sends nothing");
    // "close" is a queued event: when it arrives after the buyer has moved on, it must not pull them back
    await p.focus("#ga-ord-rp-damage");
    await p.evaluate(() => document.getElementById("ga-ord-cx-dlg").dispatchEvent(new Event("close")));
    assert.equal(await active(p), "ga-ord-rp-damage");
    await p.focus("#ga-ord-cx-open");
    // report a problem, by keyboard, lands on the confirmation heading
    await press(p, "ga-ord-rp-damage"); await p.keyboard.press("Space");
    await press(p, "ga-ord-rp-text"); await p.keyboard.type("Synthetic report.");
    await press(p, "ga-ord-rp-send"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-rp-done-h");
    // cancel: focus from the top again
    await p.focus("#ga-ord-cx-open"); await p.keyboard.press("Enter");
    await press(p, "ga-ord-cx-yes");
    await p.keyboard.press("Enter"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-notice");
    const main = await p.textContent("main");
    assert.match(main, /Cancelled/); assert.match(main, /Refund pending/);
    assert.equal(await p.isVisible("#ga-ord-cancel"), false);
    assert.equal(requests.filter((r) => r.method === "POST" && r.url.endsWith("/cancel")).length, 1);
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM refunds WHERE order_id = ?").get(s.orderId).n, 1);
    await p.waitForFunction(() => window.__said.some((x) => /^Order cancelled/.test(x)));
    await ctx.close();
  });

  test(`${name}: #66 a cancel that comes too late: the reason in words, a link to report, no refund`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="order"]');
    await p.click("#ga-ord-cx-open");
    const at = holdUntil(s) + 1;
    await quietly(() => W.tick(s.env, PJ(s), at));
    sup.advance(s.db.raw.prepare("SELECT supplier_order_id x FROM production_jobs WHERE id = ?").get(s.jobId).x, "in_production");
    await quietly(() => W.tick(s.env, PJ(s), at + 60));
    await p.click("#ga-ord-cx-yes");
    await p.waitForSelector("#ga-ord-cx-refused:not([hidden])");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-cx-refused");
    assert.equal(await p.textContent("#ga-ord-cx-reason"), "Your print is already being made, so the order can no longer be cancelled.");
    assert.equal(await p.getAttribute("#ga-ord-cx-refused a", "href"), "#ga-ord-rp-h");
    assert.equal(await p.isVisible("#ga-ord-rp-h"), true);
    assert.equal(await p.isVisible("#ga-ord-cx-open"), false);
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM refunds WHERE order_id = ?").get(s.orderId).n, 0);
    await ctx.close();
  });

  test(`${name}: #68 hold, production, shipped, delivered by Refresh at 1440, 390 and 320: ordered list, one current step, exact rel, each change said, no sideways scroll`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    for (const width of [1440, 390, 320]) {
      const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
      const at = holdUntil(s) + 1;
      const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width, height: 800 }, hasTouch: width < 1000 });
      await p.waitForSelector('[data-view="order"]');
      assert.equal(await p.$eval("#ga-ord-timeline", (x) => x.tagName), "OL");
      assert.equal(await p.isVisible("#ga-ord-art-text"), true);
      const step = async (label) => {
        await p.evaluate(() => { window.__said.length = 0; });
        await p.click("#ga-ord-refresh");
        await p.waitForFunction((x) => document.querySelector("#ga-ord-timeline li[aria-current=step] span")?.textContent.trim() === x, label);
        await p.waitForFunction(() => window.__said.some((x) => /^Status updated: /.test(x)));
        assert.equal(await p.$$eval("#ga-ord-timeline li[aria-current=step]", (x) => x.length), 1);
        assert.ok(await noSideScroll(p), `${width} px at ${label}`);
      };
      await quietly(() => W.tick(s.env, PJ(s), at));
      const soid = s.db.raw.prepare("SELECT supplier_order_id x FROM production_jobs WHERE id = ?").get(s.jobId).x;
      sup.advance(soid, "in_production"); await quietly(() => W.tick(s.env, PJ(s), at + 60));
      await step("In production");
      sup.advance(soid, "shipped", { id: `shp_${width}`, tracking_url: "https://track.example.test/SYN" });
      await quietly(() => W.tick(s.env, PJ(s), at + 120));
      await step("Shipped");
      assert.equal(await p.getAttribute("#ga-ord-track", "rel"), "noreferrer noopener");
      sup.advance(soid, "delivered"); await quietly(() => W.tick(s.env, PJ(s), at + 86400));
      await step("Delivered");
      await ctx.close();
    }
  });

  test(`${name}: #65 status link at 320 px by keyboard only: focus on the heading, Tab to the receipt download, Enter gives receipt.txt; #61 a failed refund from a signed event reads in words`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const link = new URL(await W.mintStatusLink(s.env, s.orderId));
    const { page: p, ctx } = await open(l.browser, s, link.pathname + link.hash, { owner: false, viewport: { width: 320, height: 640 } });
    await p.waitForSelector("#ga-ord-receipt:not([hidden])");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-h");
    assert.equal(await p.isVisible("#ga-ord-cancel"), false, "a link reader cannot cancel");
    assert.equal(await p.isVisible("#ga-ord-art-img"), false, "and sees no picture");
    assert.ok((await p.textContent("#ga-ord-art-text")).length > 10);
    await press(p, "ga-ord-rc-text");
    const [dl] = await Promise.all([p.waitForEvent("download"), p.keyboard.press("Enter")]);
    assert.equal(dl.suggestedFilename(), "receipt.txt");
    const body = readFileSync(await dl.path(), "utf8");
    assert.match(body, /^Any tax we are registered to collect is inside the total\.$/m);
    assert.ok(!body.includes(s.email) && !body.includes(link.hash.slice(3)));

    const r = await quietly(() => W.requestRefund(s.env, { orderId: s.orderId, amountMinor: 100, reason: "ops", requestedBy: "ops:test" }));
    pay.setRefund(r.provider_refund_id, "failed", "expired_card");
    await quietly(() => deliver(s, "refund.failed", r.provider_refund_id));
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => document.getElementById("ga-ord-h").textContent === "The refund did not go through.");
    assert.ok(!(await p.textContent("main")).includes("expired_card"));
    await ctx.close();
  });
}

// ── after leaving payment: cancel, until when it can be paid, and the print ──
const cancels = (requests) => requests.filter((r) => r.method === "POST" && r.url.endsWith("/cancel")).map((r) => JSON.parse(r.body));
const status = (s) => s.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(s.orderId).status;
const UNTIL = /You can pay until \d+ \w+ \d{4}, \d\d:\d\d \S+ \(UTC[+−]\d\d:\d\d\)\. After that the order closes by itself\./;

for (const name of BROWSERS) {
  test(`${name}: return page: the unpaid order says until when it can be paid, shows the print and its paper, and one press cancels it`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await unpaidOrder();
    const { page: p, ctx, requests } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`, { viewport: { width: 320, height: 700 } });
    await p.waitForSelector('[data-view="result"]');
    assert.match(await p.textContent("#ga-ret-body"), UNTIL);
    assert.equal(await p.textContent("#ga-ret-paper"), "Cotton rag, matte");
    assert.match(await p.textContent("#ga-ret-art-text"), /^Long flowing strokes/);
    assert.ok(await noSideScroll(p));
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (x) => x.map((e) => [e.textContent, e.classList.contains("ga-btn--accent"), e.getBoundingClientRect().height >= 44])), [["Resume payment", true, true], ["Cancel this order", false, true]]);
    await p.focus("#ga-ret-actions >> text=Cancel this order");
    await p.keyboard.press("Enter"); await p.keyboard.press("Enter").catch(() => {});
    await p.waitForFunction(() => document.getElementById("ga-ret-heading").textContent.startsWith("This order is cancelled"));
    await p.waitForFunction((id) => document.activeElement?.id === id, "ga-ret-notice");
    assert.deepEqual(cancels(requests), [{ unpaid_only: true, reason_code: "changed_mind" }]);
    assert.equal(status(s), "cancelled");
    assert.match(await p.textContent("#ga-ret-body"), /Your piece and its approved proof are kept/);
    const piece = s.db.raw.prepare("SELECT piece_id FROM orders").get().piece_id;
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (x) => x.map((e) => [e.textContent, e.getAttribute("href")])), [["Back to your piece", `/pieces/view/?id=${piece}`], ["Start a new order", `/pieces/proof/?id=${piece}`]]);
    if (AXE) assert.deepEqual(await axe(p), []);
    await ctx.close();
  });

  test(`${name}: cancelling an order paid a moment ago, or one the bank is confirming, cancels and refunds nothing and says why; an unreachable provider leaves it as it is`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    for (const at of ["/checkout/return/", "/orders/view/"]) {
      const [btn, body, notice] = at.startsWith("/orders") ? ["#ga-ord-unpaid-cancel", "#ga-ord-notice-b", "ga-ord-notice"] : ["#ga-ret-actions >> text=Cancel this order", "#ga-ret-body", "ga-ret-notice"];
      const says = (p, re) => p.waitForFunction(([b, r]) => new RegExp(r).test(document.querySelector(b).textContent), [body, re]);
      let s = await unpaidOrder();
      let { page: p, ctx, requests } = await open(l.browser, s, `${at}?o=${s.orderId}`);
      await p.waitForSelector(btn);
      pay.complete(s.sid());
      await p.click(btn);
      await says(p, "^The order was not cancelled: it had already been paid\\.");
      await p.waitForFunction((id) => document.activeElement?.id === id, notice);
      assert.notEqual(status(s), "cancelled");
      assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM refunds").get().n, 0);
      assert.equal(cancels(requests)[0].unpaid_only, true);
      await ctx.close();

      s = await unpaidOrder();
      ({ page: p, ctx } = await open(l.browser, s, `${at}?o=${s.orderId}`));
      await p.waitForSelector(btn);
      pay.complete(s.sid(), { paymentStatus: "unpaid" });
      await p.click(btn);
      await says(p, "^The order was not cancelled: the bank already has a payment for it\\.");
      assert.equal(await p.locator(btn).isVisible(), false, "no cancel while the bank confirms");
      assert.equal(await p.locator("text=Resume payment").isVisible(), false, "and nothing to pay again");
      assert.equal(status(s), "awaiting_payment");
      await ctx.close();

      s = await unpaidOrder();
      ({ page: p, ctx } = await open(l.browser, s, `${at}?o=${s.orderId}`));
      await p.waitForSelector(btn);
      pay.script.expireSession = () => { throw new W.PaymentError("timeout"); };
      await p.click(btn);
      await says(p, "^We could not cancel just now\\. The order is unchanged\\. Try again\\.");
      delete pay.script.expireSession;
      await p.locator(btn).click({ trial: true }); // enabled again once the page has been read
      await p.click(btn);
      await p.waitForFunction(([b]) => !/could not cancel/.test(document.querySelector(b).textContent), [body]);
      assert.equal(status(s), "cancelled");
      await ctx.close();
    }
  });

  test(`${name}: order page: an unpaid order says until when, and can be cancelled; while the bank confirms or cannot be read there is nothing to pay or cancel; a paid order has neither`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const buttons = (p) => p.locator("#ga-ord-actions > :visible").allTextContents();
    let s = await unpaidOrder();
    let { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 320, height: 700 } });
    await p.waitForSelector('[data-view="order"]');
    assert.match(await p.textContent("#ga-ord-notice-b"), UNTIL);
    assert.deepEqual(await buttons(p), ["Resume payment", "Cancel this order"]);
    assert.ok(await noSideScroll(p));
    await p.click("#ga-ord-unpaid-cancel");
    await p.waitForFunction(() => document.getElementById("ga-ord-pill").textContent === "Cancelled");
    await p.waitForFunction((id) => document.activeElement?.id === id, "ga-ord-notice");
    assert.deepEqual(await buttons(p), ["Order this print again"]);
    assert.equal(await p.textContent("#ga-ord-h"), "This order is cancelled. Nothing was charged.");
    await ctx.close();
    for (const setup of [(x) => pay.complete(x.sid(), { paymentStatus: "unpaid" }), () => { pay.script.retrieveSession = () => { throw new W.PaymentError("unavailable", "down"); }; }]) {
      s = await unpaidOrder(); setup(s);
      ({ page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`));
      await p.waitForSelector('[data-view="order"]');
      assert.deepEqual(await buttons(p), []);
      assert.doesNotMatch(await p.textContent("#ga-ord-notice"), /not paid|nothing was charged|You can pay/i);
      await ctx.close();
    }
    delete pay.script.retrieveSession;
  });
}

// ── the order page and receipt beside the design (Release 5) ──
const shown = (p) => p.locator("#ga-ord-actions > :visible").allTextContents();
const reds = (p) => p.locator("main .ga-btn--accent:visible").allTextContents();
const text = (p, id) => p.textContent(`#${id}`);
const refresh = async (p, heading) => { await p.click("#ga-ord-refresh"); await p.waitForFunction((h) => document.getElementById("ga-ord-h").textContent === h, heading); };
const jobOf = (s) => s.db.raw.prepare("SELECT supplier_order_id x FROM production_jobs WHERE id = ?").get(s.jobId).x;
const GETS = "he image file, the print size, your name and delivery address, and nothing else.";

for (const name of BROWSERS) {
  test(`${name}: the heading and the notice follow the state: cancel in the hold, then why it is gone and what to do instead, the parcel as the one red button, then the problem report and the certificate`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    for (const width of [1440, 390, 320]) {
      const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
      const at = holdUntil(s) + 1;
      const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width, height: 800 } });
      await p.waitForSelector('#ga-order[data-view="order"]');
      await p.waitForSelector("#ga-ord-toreceipt:visible");
      assert.equal(await text(p, "ga-ord-h"), "Paid. Production starts shortly.");
      assert.deepEqual([await shown(p), await reds(p)], [["Cancel this order"], []]);
      assert.match(await text(p, "ga-ord-cx-text"), /^You can cancel until /);
      assert.equal(await text(p, "ga-ord-partner"), `Not sent yet. When production starts, it receives t${GETS}`);
      assert.ok((await p.locator("#ga-ord-cx-open").boundingBox()).y < 800, "in the first screen");
      assert.equal(await p.evaluate(() => !!(document.getElementById("ga-ord-art").compareDocumentPosition(document.getElementById("ga-ord-timeline")) & 4)), true, "the artwork comes before the timeline");

      await quietly(() => W.tick(s.env, PJ(s), at));
      await refresh(p, "Your print is being made.");
      assert.deepEqual(await shown(p), ["Cancel this order", "Not available: the print is already being made.", "What you can do instead"]);
      assert.equal(await p.getAttribute("#ga-ord-cx-off", "aria-disabled"), "true");
      assert.equal(await p.getAttribute("#ga-ord-cx-off", "aria-describedby"), "ga-ord-cx-offwhy");
      assert.equal(await p.isVisible("#ga-ord-cx-open"), false);
      assert.equal(await text(p, "ga-ord-partner"), `T${GETS}`);
      assert.equal(await text(p, "ga-ord-cx-why"), "Your print is already being made, so the order can no longer be cancelled.");
      await p.click("#ga-ord-cx-more");
      assert.equal(await active(p), "ga-ord-cx-h");
      assert.ok(await noSideScroll(p));

      sup.advance(jobOf(s), "shipped", { id: `shp_n${width}`, tracking_url: "https://track.example.test/SYN" });
      await quietly(() => W.tick(s.env, PJ(s), at + 60));
      await refresh(p, "Your print is on its way.");
      const label = await text(p, "ga-ord-track");
      assert.match(label, /^Track the parcel with SynthPost \(opens in a new tab\)$/);
      assert.deepEqual([await shown(p), await reds(p)], [[label], [label]]);
      assert.equal(await p.locator("#ga-ord-ship a").count(), 0, "once, in the notice");
      assert.ok((await p.locator("#ga-ord-track").boundingBox()).height >= 44);
      assert.match(await text(p, "ga-ord-notice-b"), /^Tracking number SYN\S*\. The tracking page is the carrier's, not ours\./);
      assert.ok(await noSideScroll(p));

      sup.advance(jobOf(s), "delivered");
      await quietly(() => W.tick(s.env, PJ(s), at + 86400));
      await refresh(p, "Delivered.");
      assert.deepEqual(await shown(p), ["Report a problem", ...((await p.isVisible("#ga-ord-cert")) ? ["See the certificate"] : [])]);
      assert.deepEqual(await reds(p), []);
      await p.click("#ga-ord-problem");
      assert.equal(await active(p), "ga-ord-rp-h");
      if (AXE) assert.deepEqual(await axe(p), []);
      await ctx.close();
    }
  });

  test(`${name}: a link reader is not offered the cancel, sees no name, street or postal code on the page, the receipt or its text; the owner sees all`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const link = new URL(await W.mintStatusLink(s.env, s.orderId));
    const a = await open(l.browser, s, link.pathname + link.hash, { owner: false });
    await a.page.waitForSelector("#ga-ord-receipt:not([hidden])");
    assert.deepEqual(await shown(a.page), []);
    assert.equal(await text(a.page, "ga-ord-notice-b"), "Until production starts, the person who placed the order can sign in and cancel it for a full refund.");
    assert.equal(await a.page.isVisible("#ga-ord-tolist"), false);
    assert.equal(await a.page.textContent("#ga-ord-rc-to dd"), "T. K., 10••• Berlin, Germany");
    assert.doesNotMatch(await a.page.textContent("main"), /Käuferin|Musterstra|10115/);
    const [dl] = await Promise.all([a.page.waitForEvent("download"), a.page.click("#ga-ord-rc-text")]);
    assert.doesNotMatch(readFileSync(await dl.path(), "utf8"), /Käuferin|Musterstra|10115/);
    await a.ctx.close();
    const o = await open(l.browser, s, `/orders/view/?o=${s.orderId}`);
    await o.page.waitForSelector("#ga-ord-receipt:not([hidden])");
    assert.equal(await o.page.textContent("#ga-ord-rc-to dd"), "Test Käuferin, 10115 Berlin, Germany");
    await o.ctx.close();
  });

  test(`${name}: tax: the order page says the sentence of the terms; its receipt the amount the payment recorded, none charged, or the same sentence`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const SENTENCE = "Any tax we are registered to collect is inside the total";
    for (const [tax, receipt] of [[215, "€2.15, inside the total"], [0, "None charged"], [undefined, SENTENCE]]) {
      const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN }, complete: { tax } });
      const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`);
      await p.waitForSelector("#ga-ord-receipt:not([hidden])");
      assert.equal(await p.evaluate(() => [...document.querySelectorAll("#ga-ord-panel dt")].find((x) => x.textContent === "Tax").nextElementSibling.textContent), SENTENCE);
      assert.equal(await p.evaluate(() => [...document.querySelectorAll("#ga-ord-rc-rows th")].find((x) => x.textContent === "Tax").nextElementSibling.textContent), receipt);
      assert.doesNotMatch(await p.textContent("main"), /tax included/i);
      await ctx.close();
    }
  });

  test(`${name}: #receipt opens the receipt alone, also after a reload and by Back; an unpaid order has none; printing the order page prints the receipt only`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    for (const width of [1440, 320]) {
      const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
      const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}#receipt`, { viewport: { width, height: 700 } });
      const alone = async () => {
        await p.waitForSelector('#ga-order[data-receipt][data-view="order"]');
        await p.waitForFunction(() => document.activeElement?.id === "ga-ord-h");
        assert.match(await text(p, "ga-ord-h"), /^Receipt for order GA-/);
        assert.deepEqual(await p.$$eval('#ga-order > [data-view-only="order"] > *', (x) => x.filter((e) => e.checkVisibility()).map((e) => e.id)), ["ga-ord-receipt"]);
        assert.ok((await p.locator("#ga-ord-rc-h").boundingBox()).y < 700, "on the first screen");
        assert.ok(await noSideScroll(p));
      };
      await alone();
      if (AXE) assert.deepEqual(await axe(p), []);
      await p.reload();
      await alone();
      await p.click("#ga-ord-rc-back");
      await p.waitForSelector("#ga-ord-notice:visible");
      assert.equal(await text(p, "ga-ord-h"), "Paid. Production starts shortly.");
      assert.equal(await active(p), "ga-ord-h");
      await p.goBack();
      await alone();
      await p.click("#ga-ord-rc-back");
      await p.click("#ga-ord-toreceipt a");
      await alone();
      await p.click("#ga-ord-rc-back");
      await p.waitForSelector("#ga-ord-notice:visible");
      await p.emulateMedia({ media: "print" });
      assert.deepEqual(await p.$$eval("main > *, main > [data-view-only=order] > *", (x) => x.filter((e) => e.checkVisibility()).map((e) => e.id || e.dataset.viewOnly)), ["order", "ga-ord-receipt"]);
      assert.equal(await p.isVisible("#ga-ord-rc-text"), false, "no buttons on paper");
      if (name === "chromium") assert.equal((await p.pdf({ format: "A4" })).toString("latin1").match(/\/Type \/Page\b/g).length, 1);
      await ctx.close();
    }
    const u = await unpaidOrder();
    const { page: p, ctx } = await open(l.browser, u, `/orders/view/?o=${u.orderId}#receipt`);
    await p.waitForSelector("#ga-ord-notice:visible");
    assert.equal(await text(p, "ga-ord-h"), "Your order is saved. It is not paid yet.");
    await p.emulateMedia({ media: "print" });
    assert.equal(await p.isVisible("#ga-ord-notice"), true, "an unpaid order prints as it is");
    await ctx.close();
  });

  test(`${name}: a receipt that cannot be read says so, is announced and can be asked for again; the order prints as it is meanwhile; a failed refresh prints its message`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const { page: p, ctx } = await open(l.browser, s, "/x", { viewport: { width: 320, height: 700 } });
    const UNREAD = "We could not read the receipt just now.";
    let down = true;
    const no = (r) => (down ? r.fulfill({ status: 500, headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: "{}" }) : r.fallback());
    await ctx.route("**/v1/orders/*/receipt", no);
    await p.goto(`${ORIGIN}/orders/view/?o=${s.orderId}#receipt`);
    await p.waitForSelector("#ga-ord-rc-failed:visible");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-h");
    assert.match(await text(p, "ga-ord-h"), /^Receipt for order GA-/);
    assert.equal(await text(p, "ga-ord-rc-unread"), UNREAD);
    await p.waitForFunction((x) => document.getElementById("ga-alert").textContent === x, UNREAD);
    assert.deepEqual(await p.$$eval("#ga-ord-receipt .ga-btn", (x) => x.filter((e) => e.checkVisibility()).map((e) => e.textContent)), ["Try again", "Track this order"]);
    if (AXE) assert.deepEqual(await axe(p), []);
    assert.ok(await noSideScroll(p));
    await p.focus("#ga-ord-rc-retry");
    await p.evaluate(() => { window.__said = []; });
    await p.keyboard.press("Enter");
    await p.waitForFunction((x) => window.__said.includes(x), UNREAD);
    assert.equal(await active(p), "ga-ord-rc-retry", "the button keeps the focus");
    await p.click("#ga-ord-rc-back");
    await p.waitForSelector("#ga-ord-toreceipt a:visible"); // the way to the receipt stays
    await p.emulateMedia({ media: "print" });
    assert.equal(await p.isVisible("#ga-ord-notice"), true, "no receipt to print: the order prints");
    await p.emulateMedia({ media: "screen" });
    await p.click("#ga-ord-toreceipt a");
    await p.waitForSelector("#ga-order[data-receipt]"); // the button is on the order page too
    down = false;
    await p.focus("#ga-ord-rc-retry"); await p.keyboard.press("Enter");
    await p.waitForSelector("#ga-ord-rc-body:visible");
    assert.equal(await active(p), "ga-ord-h");
    assert.deepEqual([await p.isVisible("#ga-ord-rc-failed"), await p.isVisible("#ga-ord-rc-retry"), await p.isVisible("#ga-ord-print")], [false, false, true]);
    await p.click("#ga-ord-rc-back");
    await ctx.route("**/v1/orders/**", (r) => r.abort());
    await p.click("#ga-ord-refresh");
    await p.waitForSelector('#ga-order[data-view="failed"]');
    await p.emulateMedia({ media: "print" });
    assert.equal(await p.isVisible("#ga-ord-error"), true, "never a blank sheet");
    await ctx.close();
  });

  test(`${name}: one print of a parcel on its way refunded: the parcel stays the heading and the action; nothing to say is no empty box; a sent print is not said to leave`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const at = holdUntil(s) + 1;
    await quietly(() => W.tick(s.env, PJ(s), at));
    const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`);
    await p.waitForSelector('#ga-order[data-view="order"]');
    assert.match(await text(p, "ga-ord-cx-instead"), /Let it arrive\. This page shows when the parcel leaves\./);
    sup.advance(jobOf(s), "shipped", { id: "shp_part", tracking_url: "https://track.example.test/SYN" });
    await quietly(() => W.tick(s.env, PJ(s), at + 60));
    s.db.raw.prepare(`INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at)
      SELECT 'rf_part', id, payment_intent_id, captured_minor, 100, currency, 'ops', 'succeeded', 'refund:rf_part', 'ops:x', 1, 1 FROM orders`).run();
    await refresh(p, "Your print is on its way.");
    assert.match(await text(p, "ga-ord-notice-b"), /^Tracking number .*€1\.00 of what you paid was returned to the card you paid with\.$/);
    assert.match((await reds(p)).join(), /^Track the parcel/);
    assert.equal(await p.isVisible("#ga-ord-cx-leaves"), false);
    assert.equal(await p.isVisible("#ga-ord-cx-instead"), true);
    await ctx.close();

    // an operator closed it as refunded another way, after it was sent to print
    const o = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    await quietly(() => o.call("POST", `/v1/orders/${o.orderId}/cancel`, { cookie: o.cookie, body: {}, headers: { "Idempotency-Key": "cancel-0123456789abcdef" } }));
    const id = o.db.raw.prepare("SELECT provider_refund_id x FROM refunds").get().x;
    pay.setRefund(id, "failed", "expired_card");
    await quietly(() => deliver(o, "refund.failed", id));
    o.db.raw.exec("UPDATE orders SET status = 'refunded', version = version + 1; UPDATE pieces SET status = 'deleting'; UPDATE production_jobs SET supplier_order_id = 'SYN-1'");
    const b = await open(l.browser, o, `/orders/view/?o=${o.orderId}`);
    await b.page.waitForSelector('#ga-order[data-view="order"]');
    assert.equal(await text(b.page, "ga-ord-h"), "Refunded in full.");
    assert.equal(await b.page.isVisible("#ga-ord-notice"), false);
    await b.ctx.close();
  });

  test(`${name}: an address to correct: the form is right under the notice with the known address; a refund is asked for by the problem report, which the buyer sends; an address in doubt was not refused by anyone`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    sup.skus[SKU].countries = ["FR"];
    await quietly(() => W.tick(s.env, PJ(s), holdUntil(s) + 1));
    sup.skus[SKU].countries = ["DE", "FR"];
    let { page: p, ctx, requests } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 390, height: 844 } });
    await p.waitForSelector("#ga-ord-fix:visible");
    assert.ok((await p.locator("#ga-ord-fix-h").boundingBox()).y < 844, "on the first screen of a phone");
    assert.match(await text(p, "ga-ord-notice-b"), /^Our print partner could not use the address on this order\./);
    assert.doesNotMatch(await text(p, "ga-ord-notice"), /postal/i);
    assert.equal(await p.inputValue("#ga-ord-fix-line1"), "Musterstraße 1");
    assert.deepEqual(await reds(p), ["Save the address"]);
    await p.fill("#ga-ord-fix-line1", "Half typed");
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => document.getElementById("ga-ord-live").textContent !== "");
    assert.equal(await p.inputValue("#ga-ord-fix-line1"), "Half typed", "a refresh keeps what is being typed");
    await p.focus("#ga-ord-fix-refund"); await p.keyboard.press("Enter");
    assert.equal(await active(p), "ga-ord-rp-text");
    assert.equal(await p.isChecked("#ga-ord-rp-address"), true);
    assert.equal(await p.inputValue("#ga-ord-rp-text"), "I would like a refund instead of correcting the delivery address.");
    assert.equal(await text(p, "ga-ord-rp-refund"), "This is a report to our team. Sending it does not cancel the order by itself.");
    assert.equal(requests.filter((r) => r.method === "POST").length, 0, "nothing is sent for the buyer");
    await p.click("#ga-ord-rp-send");
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-rp-done-h");
    assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM refunds").get().n, 0);
    await ctx.close();

    const m = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    m.db.raw.exec("INSERT INTO order_events (order_id, seq, kind, actor_kind, detail_json, created_at) SELECT id, version + 1, 'note', 'payment_webhook', json_object('code', 'address_mismatch'), 1 FROM orders; UPDATE orders SET version = version + 1");
    await quietly(() => W.tick(m.env, PJ(m), holdUntil(m) + 1));
    ({ page: p, ctx } = await open(l.browser, m, `/orders/view/?o=${m.orderId}`));
    await p.waitForSelector("#ga-ord-fix:visible");
    assert.match(await text(p, "ga-ord-notice-b"), /^A different address was typed on the payment page, so we have not sent the order to our print partner yet\./);
    assert.doesNotMatch(await p.textContent("main"), /could not use the address/);
    await ctx.close();
  });

  test(`${name}: after a cancel in the hold: nothing was printed, the piece is kept and can be ordered again, a refund row on the page and receipt; then what is owed when the refund fails`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const all = new Intl.NumberFormat("en", { style: "currency", currency: s.snap.currency }).format(s.snap.total_minor / 100);
    assert.equal((await quietly(() => s.call("POST", `/v1/orders/${s.orderId}/cancel`, { cookie: s.cookie, body: {}, headers: { "Idempotency-Key": "cancel-0123456789abcdef" } }))).status, 200);
    const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 320, height: 700 } });
    await p.waitForSelector("#ga-ord-toreceipt:visible");
    assert.equal(await text(p, "ga-ord-h"), "Your refund is on its way.");
    assert.match(await text(p, "ga-ord-notice-b"), /Nothing was printed, and no file, name or address was sent to our print partner\. Your piece is still kept, and you can order a print of it again\.$/);
    assert.equal(await text(p, "ga-ord-partner"), "No file, name or address was sent to it.");
    const piece = s.db.raw.prepare("SELECT piece_id x FROM orders").get().x;
    assert.deepEqual(await shown(p), ["Order this print again"]);
    assert.equal(await p.getAttribute("#ga-ord-again", "href"), `/pieces/proof/?id=${piece}`);
    const rows = () => p.evaluate(() => [[...document.querySelectorAll("#ga-ord-panel dt")].filter((x) => x.textContent === "Refund").map((x) => x.nextSibling.textContent), [...document.querySelectorAll("#ga-ord-rc-foot tr:not(:first-child)")].map((x) => x.textContent)]);
    assert.deepEqual(await rows(), [[`${all} · on its way`], [`Refund${all} · on its way`]]);

    // deleted meanwhile: neither said nor offered; another reader is offered nothing either
    s.db.raw.prepare("UPDATE pieces SET status = 'deleting'").run();
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => !document.getElementById("ga-ord-notice-b").textContent.includes("still kept"));
    assert.deepEqual(await shown(p), []);

    const id = s.db.raw.prepare("SELECT provider_refund_id x FROM refunds").get().x;
    pay.setRefund(id, "failed", "expired_card");
    await quietly(() => deliver(s, "refund.failed", id));
    await refresh(p, "The refund did not go through.");
    assert.equal(await text(p, "ga-ord-tone"), `Refund failed · we still owe you ${all}`);
    assert.match(await text(p, "ga-ord-notice-b"), /You do not need to pay again or order again\. A person on our team now handles this refund and will send it another way\.$/);
    assert.doesNotMatch(await text(p, "ga-ord-notice"), /days/);
    assert.deepEqual([await shown(p), await reds(p)], [["Contact support"], ["Contact support"]]);
    assert.equal(await p.getAttribute("#ga-ord-contact", "href"), `/support/?o=${s.orderId}`);
    assert.deepEqual(await rows(), [[`${all} · failed, still owed to you`], [`Refund${all} · failed, still owed to you`]]);
    assert.equal(await text(p, "ga-ord-pill"), "Refund failed");
    if (AXE) assert.deepEqual(await axe(p), []);
    assert.ok(await noSideScroll(p));
    await ctx.close();
  });

  test(`${name}: a reprint is named as one from the start until it ships, at no charge; the buyer's report is mentioned only when there is one`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    for (const reported of [true, false]) {
      const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
      const at = holdUntil(s) + 1;
      await quietly(() => W.tick(s.env, PJ(s), at));
      sup.advance(jobOf(s), "delivered");
      await quietly(() => W.tick(s.env, PJ(s), at + 60));
      if (reported) assert.equal((await quietly(() => s.call("POST", `/v1/orders/${s.orderId}/issues`, { cookie: s.cookie, body: { type: "damage", description: "Bent." }, headers: { "Idempotency-Key": "issue-0123456789abcdef" } }))).status, 201);
      const job = await quietly(() => W.createReprintJob(s.env, s.orderId, "reprint-0123456789"));
      const { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`);
      await p.waitForSelector('#ga-order[data-view="order"]');
      assert.equal(await text(p, "ga-ord-h"), "A reprint is being made.");
      assert.deepEqual([await text(p, "ga-ord-pill"), await text(p, "ga-ord-tone")], ["Reprint", "Reprint · no charge"]);
      assert.equal(await text(p, "ga-ord-notice-b"), `${reported ? "You reported a problem with this order. " : ""}We are printing this one again for you, at no cost to you.`);
      const again = { ...s, jobId: job.id }, then = holdUntil(again) + 1;
      await quietly(() => W.tick(s.env, PJ(again), then));
      sup.advance(jobOf(again), "shipped", { id: "shp_again", tracking_url: "https://track.example.test/SYN2" });
      await quietly(() => W.tick(s.env, PJ(again), then + 60));
      await refresh(p, "Your print is on its way.");
      assert.match(await text(p, "ga-ord-notice-b"), /^This is the reprint, at no cost to you\./);
      await ctx.close();
    }
  });
}
