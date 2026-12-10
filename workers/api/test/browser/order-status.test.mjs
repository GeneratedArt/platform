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
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, paidOrder, ADDRESSES } from "../fixtures/commerce/builders.mjs";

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
const PAGES = { "/checkout/return/": page(strip("checkout/return/index.html")), "/orders/view/": page(strip("orders/view/index.html")) };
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
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    requests.push({ kind: "api", method: req.method(), url: req.url(), body: req.postData() ?? null, referer: req.headers().referer ?? null });
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await W.default.fetch(new Request(req.url(), { method: req.method(), headers: { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}), "content-type": "application/json", ...(req.headers()["idempotency-key"] ? { "Idempotency-Key": req.headers()["idempotency-key"] } : {}) }, body: req.postData() ?? undefined }), s.env, wctx);
    await wctx.flush();
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [kv, ...attrs] = sc.split(";"); const [k, ...v] = kv.split("=");
      if (attrs.some((a) => /max-age=0/i.test(a.trim()))) jar.delete(k.trim()); else jar.set(k.trim(), v.join("="));
    }
    const headers = Object.fromEntries([...res.headers].filter(([k]) => k !== "set-cookie"));
    r.fulfill({ status: res.status, headers: { ...headers, ...cors }, body: Buffer.from(await res.arrayBuffer()) });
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
    assert.match(await p.textContent("#ga-ret-poll"), /Checking again/);
    // the bank confirms: the next poll shows paid and announces it
    pay.complete(s.sid(), { paymentStatus: "paid" });
    await p.waitForFunction(() => document.getElementById("ga-ret-heading").textContent.startsWith("Payment received"), null, { timeout: 15000 });
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (els) => els.map((e) => e.textContent)), ["View the receipt", "Track this order"]);
    await p.waitForFunction((t) => window.__said.includes(t), "Payment received. Your print is ordered."); // announce() writes on the next frame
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
    const h0 = await p.evaluate(() => history.length);
    await p.waitForSelector('[data-view="order"]');
    assert.equal(new URL(p.url()).hash, "", "no fragment left");
    assert.equal(new URL(p.url()).searchParams.get("o"), s.orderId);
    assert.equal(await p.evaluate(() => history.length), h0, "history length unchanged");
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
      VALUES (?, ?, 'pi_x', ?, ?, ?, 'ops', ?, ?, 'ops:test', ?, ?)`).run(id, s.orderId, s.snap.total_minor, s.snap.total_minor, s.snap.currency, state, `refund:${id}`, now, now);
    refund("pending", "rf_1");
    let { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 320, height: 640 }, hasTouch: true });
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await active(p), "ga-ord-h");
    assert.equal(await p.textContent("#ga-ord-notice-h"), "Your refund is on its way.");
    assert.ok(await noSideScroll(p), "320 px");
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the order page");
    s.db.raw.prepare("UPDATE refunds SET state = 'failed', failure_code = 'expired_card' WHERE id = 'rf_1'").run();
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => document.getElementById("ga-ord-notice-h").textContent === "The refund did not go through.");
    assert.match(await p.textContent("#ga-ord-notice-b"), /You do not need to pay again or order again/);
    // the live region is written on the next animation frame; WebKit can still read it empty here
    await p.waitForFunction(() => /Status updated: The refund did not go through\./.test(document.getElementById("ga-ord-live").textContent));
    assert.ok(!(await p.textContent("main")).includes("expired_card"), "no provider reason code on the page");
    await ctx.close();

    s.db.raw.prepare("DELETE FROM refunds").run();
    s.db.raw.prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, opened_at, updated_at) VALUES ('dp_1', ?, 'pi_x', ?, ?, 'fraudulent', 'needs_response', ?, ?)").run(s.orderId, s.snap.total_minor, s.snap.currency, now, now);
    ({ page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`));
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await p.textContent("#ga-ord-notice-h"), "This order is under review.");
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
    assert.equal(await p.$$eval("#ga-ord-ship a", (a) => a.length), 0, "javascript: tracking is text, not a link");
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
    assert.equal(await p.$$eval("#ga-ord-ship a", (a) => a.length), 0, "no carrier link before shipping");
    const before = await p.$("#ga-ord-delivery") ? await p.textContent("#ga-ord-delivery") : "";
    assert.doesNotMatch(before, /^Delivered/, "nothing claims delivery yet");
    // shipped with an https tracking link; Refresh by keyboard keeps focus on Refresh
    sup.advance(soid, "shipped", { id: "shp_c", tracking_url: "https://track.example.test/SYN123" });
    await quietly(() => W.tick(s.env, PJ(s), at + 60));
    await p.focus("#ga-ord-refresh"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => /Status updated/.test(document.getElementById("ga-ord-live").textContent));
    assert.equal(await active(p), "ga-ord-refresh", "focus stays on Refresh");
    assert.equal(await p.getAttribute("#ga-ord-live", "role"), "status");
    const link = await p.$eval("#ga-ord-ship a", (a) => ({ name: a.textContent, href: a.href, rel: a.rel }));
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
    assert.equal(await p.textContent("#ga-ord-notice-h"), "Please check your delivery address.");
    assert.match(await p.textContent("#ga-ord-notice-b"), /We decide by .*full refund/);
    assert.equal(await p.isVisible("#ga-ord-fix"), true);
    // the attention state also offers the report path: the problem report and the /support/ link for this order
    assert.equal(await p.isVisible("#ga-ord-report"), true, "report a problem is offered while the order needs attention");
    assert.equal(await p.getAttribute("#ga-ord-support", "href"), `/support/?o=${encodeURIComponent(s.orderId)}`);
    assert.equal(await p.inputValue("#ga-ord-fix-country"), "Germany");
    assert.equal(await p.getAttribute("#ga-ord-fix-country", "readonly"), "");
    assert.ok(await noSideScroll(p), "320 px with the form");
    if (AXE) assert.deepEqual(await axe(p), [], "axe with the correction form");
    // keyboard: submit empty → summary focused → first link moves focus to the field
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
    assert.notEqual(await p.textContent("#ga-ord-notice-h"), "Please check your delivery address.");
    const att = s.db.raw.prepare("SELECT resolution, resolved_at FROM order_attention WHERE order_id = ?").get(s.orderId);
    assert.equal(att.resolution, "resubmitted");
    assert.ok(att.resolved_at);
    const fixes = s.db.raw.prepare("SELECT ship_to_json FROM order_addresses WHERE order_id = ? AND reason = 'address_fix'").all(s.orderId);
    assert.equal(fixes.length, 1, "one revision for one press");
    assert.equal(JSON.parse(fixes[0].ship_to_json).country, "DE");
    await ctx.close();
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
    await p.waitForFunction(() => document.activeElement?.id === "ga-ord-rp-h", null, { timeout: 5000 }).catch(() => {});
    assert.equal(await active(p), "ga-ord-rp-h");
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
}
