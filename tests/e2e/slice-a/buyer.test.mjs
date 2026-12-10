// Slice A buyer journey through the real checkout UI (REL-608a #69, with
// S05's #197 pages and S07's #198 contracts).
//
// The built _site (/checkout/, /checkout/return/, /orders/view/) runs in all
// six projects against the local Worker from workers/api/scripts/
// slice_a_local.sh (fake payment client, mock supplier, test hooks). Per
// project, on its own synthetic account:
//   details -> price -> handoff -> the fake hosted page (pay.example.test)
//   -> return with the session complete but unpaid, delivered 3x: the page
//      says "confirming with the bank" and polls
//   -> the paid event, delivered 3x -> "Check now" -> paid
//   -> reload (the order id is kept in the tab, not the address bar)
//   -> /orders/view/ shows the order;
// then from the server's side: one checkout session, one receipt, the
// order paid exactly once. Pages see the Worker's real answers; the session
// cookie is attached by the test's proxy (route.fetch), so no engine-specific
// cookie rule decides the outcome. Nothing leaves for a host outside
// tests/e2e/third-party-hosts.json.
//
//   SLICE_A_STATE=<dir from slice_a_local.sh, seeded with >= 13 accounts>
//   node --test --test-concurrency=1 e2e/slice-a/buyer.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serveSite, ROOT } from "../lib/harness.mjs";
import { PROJECTS, engineUnavailable, launchEngine } from "./projects.mjs";
import { record, writeCapture } from "./evidence.mjs";

const { scan } = await import(resolve(ROOT, "workers/api/test/leak/scan.mjs"));
const STATE = process.env.SLICE_A_STATE || "";
const API = `http://127.0.0.1:${process.env.SLICE_A_PORT || 8787}`; // ga/api-base.html: localhost -> :8787
const ALLOWED_ORIGIN = "http://localhost:5000"; // ALLOWED_ORIGINS in scripts/ci_dev_vars.sh
const PAY_HOST = "pay.example.test"; // FakePayments session URL
const SITE_ORIGIN = "https://site.test"; // SITE_ORIGIN in slice_a_local.sh
const FIRST_BROWSER_ACCOUNT = 7; // accounts 0-6 belong to commerce.test.mjs
const SPEC = "slice-a/buyer (#197 UI, local Worker)";
const THIRD_PARTY = (() => {
  const p = join(ROOT, "tests/e2e/third-party-hosts.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")).third_party : ["fonts.googleapis.com"];
})();
const SHIP = { name: "Test Käuferin", line1: "Musterstraße 1", line2: "", postal_code: "10115", city: "Berlin", region: "", country: "DE" };

function stackUnavailable() {
  if (!STATE) return "SLICE_A_STATE not set (run workers/api/scripts/slice_a_local.sh)";
  for (const f of ["seed.json", "hooks.key"]) if (!existsSync(join(STATE, f))) return `${f} missing in SLICE_A_STATE`;
  if (!existsSync(join(ROOT, "_site/checkout/index.html"))) return "_site has no /checkout/ (bundle exec jekyll build)";
  return null;
}
const why = stackUnavailable();
const seed = why ? null : JSON.parse(readFileSync(join(STATE, "seed.json"), "utf8"));
const KEY = why ? "" : readFileSync(join(STATE, "hooks.key"), "utf8").trim();

async function hook(path, body, method = "POST") {
  const r = await fetch(`${API}/v1/internal/test/${path}`, {
    method,
    headers: { "x-test-key": KEY, origin: ALLOWED_ORIGIN, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

let site;
test.before(async () => {
  if (!why) site = await serveSite();
});
test.after(async () => {
  await site?.close();
});

const CORS = (origin) => ({
  "access-control-allow-origin": origin,
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": "content-type, idempotency-key",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
});

for (const [i, p] of PROJECTS.entries()) {
  const acct = seed?.accounts?.[FIRST_BROWSER_ACCOUNT + i];
  const skip = why ?? engineUnavailable(p.engine) ?? (acct ? null : `seed has no account ${FIRST_BROWSER_ACCOUNT + i} (slice_a_local.sh STATE 13)`);
  test(`${SPEC} · ${p.name}`, { skip: skip ?? false, timeout: 180000 }, async () => {
    const t0 = Date.now();
    const notes = ["import/Keep/proof: seeded (S05 make/keep/proof screens drive their own specs)"];
    const offsite = [];
    const browser = await launchEngine(p.engine);
    let status = "fail";
    const apiLog = [];
    try {
      const origin = `http://127.0.0.1:${site.port}`;
      const context = await browser.newContext({ viewport: p.viewport, hasTouch: p.hasTouch, isMobile: p.hasTouch && p.engine === "chromium" });
      let orderId = null;
      let paySessions = 0;
      await context.route("**/*", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin === origin) return route.continue();
        if (url.origin === API) {
          if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS(origin) });
          // Forwarded from Node, so the browser's own cookie and proxy rules
          // play no part; the Worker sees an allowed origin and the session.
          const headers = { ...req.headers(), origin: ALLOWED_ORIGIN, cookie: acct.cookie };
          for (const h of ["host", "content-length", "accept-encoding"]) delete headers[h];
          let res;
          try {
            res = await fetch(req.url(), { method: req.method(), headers, body: req.postDataBuffer() ?? undefined, redirect: "manual" });
          } catch {
            return route.abort("failed").catch(() => {});
          }
          const body = Buffer.from(await res.arrayBuffer());
          apiLog.push(`${req.method()} ${url.pathname} ${res.status}`);
          if (req.method() === "POST" && url.pathname === "/v1/orders" && res.status < 300) {
            try { orderId = JSON.parse(body.toString()).order?.id ?? orderId; } catch {}
          }
          const rh = {};
          for (const [k, v] of res.headers) if (!["content-encoding", "content-length", "transfer-encoding"].includes(k)) rh[k] = v;
          return route.fulfill({ status: res.status, headers: { ...rh, ...CORS(origin) }, body }).catch(() => {});
        }
        if (url.hostname === PAY_HOST) {
          // The fake hosted page: the bank returns "complete, unpaid" (a
          // delayed method), delivered three times, then sends the buyer back.
          paySessions++;
          assert.ok(orderId, "order created before the payment page");
          const u = await hook("payment/complete", { order_id: orderId, outcome: "unpaid", times: 3 });
          assert.equal(u.status, 200, `unpaid: ${u.text}`);
          // A page, not a 302: WebKit's route.fulfill refuses redirect statuses.
          const back = JSON.stringify(`${origin}/checkout/return/?o=${orderId}`);
          return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><title>Fake hosted payment</title><p>Returning…</p><script>location.replace(${back})</script>` });
        }
        offsite.push({ method: req.method(), url: req.url(), host: url.hostname, body: req.postData() ?? null });
        if (url.hostname === "fonts.googleapis.com") return route.fulfill({ status: 200, contentType: "text/css", body: "" });
        return route.fulfill({ status: 404, body: "" });
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));

      // 04 details
      await page.goto(`${origin}/checkout/?proof=${encodeURIComponent(acct.proofId)}`);
      await page.locator('#ga-checkout[data-screen="details"]').waitFor({ timeout: 20000 });
      for (const [k, v] of Object.entries(SHIP)) {
        const el = page.locator(`#ga-co-${k}`);
        if ((await el.evaluate((n) => n.tagName)) === "SELECT") await el.selectOption(v);
        else await el.fill(v);
      }
      if (await page.locator("#ga-co-consent").isVisible()) await page.locator("#ga-co-consent-box").check();
      await page.locator("#ga-co-price").click();
      // 05 quote: amounts come from POST /v1/quotes
      await page.locator('#ga-checkout[data-screen="quote"]').waitFor({ timeout: 20000 });
      const total = (await page.locator("#ga-co-total").textContent())?.trim();
      assert.ok(total && /\d/.test(total), `total shown: ${total}`);
      notes.push(`quote total ${total}`);
      // 06 handoff -> fake hosted page -> return
      await page.locator("#ga-co-continue").click();
      await page.locator('#ga-checkout[data-screen="handoff"]').waitFor({ timeout: 10000 });
      await page.locator("#ga-co-go").click();
      await page.waitForURL((u) => u.pathname === "/checkout/return/", { timeout: 20000 });
      assert.equal(paySessions, 1, "one visit to the payment page");
      // Pending: complete but unpaid, three deliveries.
      const heading = page.locator("#ga-ret-heading");
      await page.locator('#ga-return[data-view="result"]').waitFor({ timeout: 20000 });
      assert.match((await heading.textContent()) ?? "", /confirming with the bank/i);
      assert.equal(new URL(page.url()).search, "", "?o= removed from the address bar");
      notes.push("return: pending (unpaid x3)");
      // Paid, three deliveries; the page's "Check now" reads the server.
      const paid = await hook("payment/complete", { order_id: orderId, outcome: "paid", times: 3 });
      assert.equal(paid.status, 200, `paid: ${paid.text}`);
      await page.getByRole("button", { name: "Check now" }).click();
      await page.waitForFunction(() => /Payment received/.test(document.getElementById("ga-ret-heading")?.textContent ?? ""), null, { timeout: 30000 });
      notes.push("return: paid (paid x3) after Check now");
      // Reload: the tab keeps the order id.
      await page.reload();
      await page.locator('#ga-return[data-view="result"]').waitFor({ timeout: 20000 });
      assert.match((await heading.textContent()) ?? "", /Payment received/);
      // Overflow at small widths.
      if (p.viewport.width <= 390) {
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 1, `return page overflows by ${over}px at ${p.viewport.width}`);
      }
      // Order page
      await page.goto(`${origin}/orders/view/?o=${orderId}`);
      await page.waitForFunction(() => document.body.innerText.includes("Paid") || document.body.innerText.includes("being made"), null, { timeout: 20000 });
      if (p.viewport.width <= 390) {
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 1, `order page overflows by ${over}px at ${p.viewport.width}`);
      }
      notes.push("order view: paid");

      // Exactly once, from the server side.
      const cap = (await hook("captures?order_id=" + orderId, null, "GET")).json;
      const sessions = cap.payment.filter((c) => c.op === "createCheckoutSession" && c.input?.orderId === orderId);
      assert.equal(sessions.length, 1, "one checkout session");
      assert.ok(sessions[0].input.successUrl.startsWith(`${SITE_ORIGIN}/checkout/return/`), "provider returns to the site");
      const receipts = cap.mail.filter((m) => m.template === "order_receipt" && m.idempotencyKey === `receipt:${orderId}`);
      assert.equal(receipts.length, 1, "one receipt for six deliveries");
      notes.push("server: 1 checkout session, 1 receipt");

      // Nothing left for a host outside the allow-list, and no sentinel did.
      const bad = offsite.filter((r) => !THIRD_PARTY.includes(r.host));
      assert.deepEqual(bad.map((r) => r.host), [], "off-site hosts");
      writeCapture(`buyer-${p.name}`, offsite);
      const hits = scan([{ name: `buyer-${p.name} offsite`, kind: "http_out", content: JSON.stringify(offsite) }], { includeReserved: true });
      assert.deepEqual(hits, []);
      assert.deepEqual(errors, [], "no page errors");
      status = "pass";
    } catch (e) {
      notes.push(`failed at: ${e.message.split("\n")[0].slice(0, 160)}`, `api: ${apiLog.slice(-8).join(", ")}`);
      throw e;
    } finally {
      await browser.close();
      record({ spec: SPEC, project: p.name, mode: "mock", status, ms: Date.now() - t0, notes });
    }
  });
  if (skip) record({ spec: SPEC, project: p.name, mode: "mock", status: "unavailable", ms: 0, notes: [skip] });
}
