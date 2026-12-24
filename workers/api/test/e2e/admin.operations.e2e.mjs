// The operations pages with the money, support and audit work on them: why an
// order needs a person, what the customer wrote and sent, the support page,
// amounts and next steps in the money tabs, the daily match, and who did what
// in the audit log. The built _site against the real Worker, under the
// Content-Security-Policy the site is served with. Synthetic data only.
//
// Run: bundle exec jekyll build && node --test test/e2e/admin.operations.e2e.mjs
// SHOTS=<dir> also saves each state at 1440, 390 and 320 px.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { captureLogs, seedMember } from "../helpers/env.mjs";
import { ACCESS_ENV, accessToken, asOperator, installAccessFetch } from "../helpers/access.mjs";
import { grantRoleSql } from "../../scripts/grant_role.mjs";
import { paidOrder, loadCommerceWorker, seedOrder, driveTo, ADDRESSES } from "../fixtures/commerce/builders.mjs";
import { renderHeaders } from "../../../../scripts/render-headers.mjs";
import { playwright, routedContext, SITE, ORIGIN, LAYOUT_HOSTS } from "./harness.mjs";

const pw = playwright();
const ready = pw && existsSync(join(SITE, "admin", "orders", "view", "index.html"));
const ADMIN = "admin@example.test";
const SUPPORT = "support@example.test";
const NOW = () => Math.floor(Date.now() / 1000);
const HOSTILE = `<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script> The lower corner is bent.\nThe paper is creased too.`;
const WIDTHS = { 1440: 900, 390: 844, 320: 640 };

function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, (_, x) => (x + y) % 256))])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

// The policy Cloudflare serves for a path, as a <meta> (which cannot carry the last two directives).
function policyFor(path) {
  const block = renderHeaders({}).split("\n\n").findLast((b) => {
    const rule = b.split("\n")[0];
    return rule.endsWith("*") ? path.startsWith(rule.slice(0, -1)) : rule === path;
  });
  const csp = /^ {2}Content-Security-Policy(?:-Report-Only)?: (.*)$/m.exec(block)[1];
  return csp.split("; ").filter((d) => !/^(frame-ancestors|report-uri)/.test(d)).join("; ");
}

if (!ready) {
  test("operations pages", { skip: pw ? "_site/admin missing: run `bundle exec jekyll build`" : "playwright not installed" }, () => {});
} else {
  const W = await loadCommerceWorker();
  let browser;
  let restoreFetch;
  before(async () => {
    restoreFetch = installAccessFetch();
    browser = await pw.chromium.launch();
  });
  after(async () => {
    await browser?.close();
    restoreFetch?.();
  });
  const quiet = (fn) => captureLogs(fn).then((r) => r.result);
  let n = 0;
  const key = () => `opse2e-${++n}-0123456789abcdef`;

  async function setup() {
    W.resetMockSupplier(new W.MockSupplier());
    const pay = new W.FakePayments();
    W.resetFakePayments(pay);
    W.registerOrderMailer(async () => ({ ok: true }));
    const env = { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1", SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1", LEDGER_MATCH_ENABLED: "1" };
    const t = await quiet(() => paidOrder({ env, ship: ADDRESSES.DE }));
    t.pay = pay;
    for (const [email, role] of [[ADMIN, "admin"], [SUPPORT, "support"]]) {
      seedMember(t.db, email);
      t.db.raw.exec(grantRoleSql({ email, role, reason: "operations browser test" }));
    }
    seedMember(t.db, "norole@example.test");
    t.numberOf = (id) => t.db.q("SELECT public_number AS n FROM orders WHERE id = ?", id)[0].n;
    t.number = t.numberOf(t.orderId);
    t.act = (email, action, params, reason = "Agreed after reading the report", order = t.orderId) =>
      quiet(() => t.call("POST", `/v1/admin/orders/${order}/actions`, { headers: asOperator(email), body: { action, reason, idempotency_key: key(), ...(params ? { params } : {}) } }));
    return t;
  }
  // A customer's report through the public route, with two photos.
  async function damageReport(t, description = HOSTILE) {
    const photo_ids = [];
    for (const size of [[320, 200], [200, 300]]) {
      const bytes = png(...size);
      const headers = { Origin: ORIGIN, Cookie: t.cookie, "Content-Type": "image/png", "X-Order-Ref": t.orderId, "Content-Length": String(bytes.length) };
      const res = await quiet(() => W.default.fetch(new Request("https://api.generatedart.com/v1/support/uploads", { method: "POST", headers, body: bytes }), t.env, t.call.ctx));
      photo_ids.push((await res.json()).photo_id);
    }
    const r = await quiet(() => t.call("POST", "/v1/support/requests", { cookie: t.cookie, body: { category: "damaged", order_ref: t.orderId, description, photo_ids, idempotency_key: key() } }));
    assert.equal(r.status, 201, r.text);
    return r.json.request_ref;
  }
  async function question(t, description = "Do you ship to islands?") {
    const r = await quiet(() => t.call("POST", "/v1/support/requests", { body: { category: "other", contact_email: "asker@example.test", description, turnstile_token: "mock-pass", idempotency_key: key() } }));
    assert.equal(r.status, 201, r.text);
    return r.json.request_ref;
  }

  async function open(t, email, width = 1440) {
    const worker = {
      fetch: (req, env, ctx) => {
        const headers = new Headers(req.headers);
        if (email && new URL(req.url).pathname.startsWith("/v1/admin/")) headers.set("Cf-Access-Jwt-Assertion", accessToken(email));
        return W.default.fetch(new Request(req, { headers }), env, ctx);
      },
    };
    const rewrite = (path, html) => html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${policyFor(path)}">`);
    const r = await routedContext(browser, { worker, env: t.env, viewport: { width, height: WIDTHS[width] }, turnstileMock: false, rewrite });
    await r.ctx.addInitScript(() => {
      window.__urls = { made: 0, revoked: 0 };
      window.__csp = [];
      document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      const { createObjectURL, revokeObjectURL } = URL;
      URL.createObjectURL = (b) => (window.__urls.made++, createObjectURL.call(URL, b));
      URL.revokeObjectURL = (u) => (window.__urls.revoked++, revokeObjectURL.call(URL, u));
    });
    const page = await r.ctx.newPage();
    page.setDefaultTimeout(8000);
    const urls = [];
    page.on("request", (q) => urls.push(q.url()));
    return { ...r, page, urls };
  }
  const main = (page) => page.locator("main").innerText();
  const h1 = (page, name) => page.getByRole("heading", { level: 1, name }).waitFor();
  const rowOf = (page, text) => page.getByRole("row").filter({ hasText: text });
  const focused = (page) => page.evaluate(() => document.activeElement?.textContent?.trim());

  // At each width: no sideways page scroll, 44 px controls on phones, a visible focus on each control.
  async function fits(page, name) {
    for (const [w, height] of Object.entries(WIDTHS)) {
      await page.setViewportSize({ width: Number(w), height });
      const seen = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const controls = [...document.querySelectorAll("main a, main button, main select, main input:not([type=checkbox]), dialog a, dialog button, dialog select, dialog textarea")]
          .filter((e) => e.checkVisibility());
        const small = controls
          .map((e) => [e.textContent.trim().slice(0, 30), Math.round(e.getBoundingClientRect().height)])
          .filter(([, h]) => h < 44);
        const at = document.activeElement;
        const noFocus = controls.filter((e) => (!document.querySelector("dialog[open]") || e.closest("dialog")) && (e.focus({ focusVisible: true, preventScroll: true }), getComputedStyle(e).outlineStyle === "none")).map((e) => e.id || e.textContent.trim());
        at?.focus({ preventScroll: true });
        return { over: doc.scrollWidth - doc.clientWidth, small, noFocus, csp: window.__csp };
      });
      assert.ok(seen.over <= 0, `${name} ${w}: the page scrolls sideways by ${seen.over}px`);
      if (Number(w) < 600) assert.deepEqual(seen.small, [], `${name} ${w}: controls under 44 px`);
      assert.deepEqual(seen.noFocus, [], `${name} ${w}: controls without a visible focus`);
      assert.deepEqual(seen.csp, [], `${name}: nothing the site policy refuses`);
      if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}-${w}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  for (const role of [ADMIN, SUPPORT]) {
    test(`order page, ${role.split("@")[0]}: why it needs a person and by when, what the customer wrote as text, the support reference and the photos`, async () => {
      const t = await setup();
      const ref = await damageReport(t);
      await quiet(() => W.openAttention(t.env, t.orderId, t.jobId, "address", "rejected_address"));
      const { page, ctx, stray } = await open(t, role);
      await page.goto(`/admin/orders/view/#${t.orderId}`);
      await h1(page, `Order ${t.number}`);
      await page.getByRole("heading", { level: 2, name: "Why this order needs a person" }).waitFor();
      const text = await main(page);
      const deadline = t.db.q("SELECT deadline_at AS d FROM order_attention")[0].d;
      assert.match(text, /problem with the delivery address/);
      assert.match(text, /rejected address/);
      assert.ok(text.includes(new Date(deadline * 1000).toISOString().slice(0, 16).replace("T", " ")), "the deadline is written out");
      assert.match(text, /the order is cancelled and refunded, unless/);
      assert.match(text, /only those prints are refunded/);
      // The customer's text is shown as they typed it and is never markup.
      assert.ok(text.includes(HOSTILE), "the customer's words are on the page");
      assert.equal(await page.evaluate(() => window.__pwned), undefined);
      assert.equal(await page.locator('main img[src="x"], main script').count(), 0);
      await page.waitForFunction(() => [...document.querySelectorAll("main img")].filter((i) => i.naturalWidth > 0).length === 2);
      assert.deepEqual(await page.evaluate(() => window.__urls), { made: 2, revoked: 2 }, "each object URL is let go");
      assert.equal(await page.getByRole("link", { name: ref }).getAttribute("href"), `/admin/support/#${ref}`);
      await fits(page, `order-attention-${role.split("@")[0]}`);
      assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), []);
      await ctx.close();
    });
  }

  test("order page: past the deadline with the supplier silent, the page does not say that the supplier refused", async () => {
    const t = await setup();
    t.db.raw.prepare("UPDATE production_jobs SET state = 'submitting' WHERE id = ?").run(t.jobId);
    await quiet(() => W.openAttention(t.env, t.orderId, t.jobId, "other", "rejected_other"));
    t.db.raw.exec("UPDATE order_attention SET deadline_at = opened_at - 10");
    const silent = new W.MockSupplier();
    for (const k of Object.getOwnPropertyNames(W.MockSupplier.prototype)) if (/find|list|get/i.test(k)) silent[k] = async () => { throw new Error("down"); };
    W.resetMockSupplier(silent);
    assert.equal((await quiet(() => W.expireAttention(t.env))).blocked, 1);
    assert.equal(t.db.q("SELECT COUNT(*) AS n FROM order_cancellations")[0].n, 0, "nobody asked the supplier to cancel");
    const { page, ctx } = await open(t, ADMIN);
    await page.goto(`/admin/orders/view/#${t.orderId}`);
    await h1(page, `Order ${t.number}`);
    const text = await main(page);
    assert.match(text, /could not be cancelled safely, so no refund was made/);
    assert.doesNotMatch(text, /supplier refused/);
    await ctx.close();
  });

  test("lists: Show more pressed twice loads the next page once, in the orders, support and reconciliation lists", async () => {
    const t = await setup();
    const sr = t.db.raw.prepare("INSERT INTO support_requests (id, ref, category, description, contact_email, policy_flag, state, idempotency_key, created_at) VALUES (?, ?, 'other', 'q', 'asker@example.test', 'not_applicable', 'received', ?, ?)");
    for (let i = 0; i < 120; i++) sr.run(`sr_${i}`, `SR-${String(i).padStart(10, "0")}`, `k${i}`, 1000 + i);
    const lm = t.db.raw.prepare("INSERT INTO ledger_mismatches (id, dedupe_key, run_id, kind, severity, provider, provider_ref, actual_json, first_seen_at, last_seen_at, state) VALUES (?, ?, 'lr_t', 'orphan_charge', 'critical', 'payment', ?, '{\"amount_minor\":4200}', ?, 1, 'open')");
    for (let i = 0; i < 120; i++) lm.run(`lm_${String(i).padStart(24, "0")}`, `d${i}`, `pi_${i}`, 1000 + i);
    for (let i = 0; i < 119; i++) await driveTo(t.db, (await seedOrder(t.db, t.account)).orderId, "paid");
    const { page, ctx } = await open(t, SUPPORT);
    for (const path of ["/admin/orders/#queue=all", "/admin/support/", "/admin/orders/#queue=reconciliation"]) {
      await page.goto("about:blank");
      await page.goto(path);
      const more = page.getByRole("button", { name: "Show more" });
      await more.waitFor();
      const keys = () => page.locator("main tbody tr").allInnerTexts();
      while (await more.isVisible()) {
        const before = (await keys()).length;
        await more.evaluate((b) => (b.click(), b.click()));
        await page.waitForFunction((k) => document.querySelectorAll("main tbody tr").length > k, before);
        await page.waitForLoadState("networkidle");
      }
      const rows = await keys();
      assert.deepEqual([rows.length, new Set(rows).size], [120, 120], path);
    }
    await ctx.close();
  });

  test("order page: a cart order lists each print; a photo that is gone says so", async () => {
    const t = await setup();
    await damageReport(t, "Both prints are scratched.");
    t.db.raw.prepare("INSERT INTO order_lines (id, order_id, line_no, proof_id, variant_id, product_title, size_label, supplier_sku, quantity, unit_amount_minor, currency) SELECT id || 'b', order_id, 2, 'pf_b', variant_id, 'Second print', '50 × 70 cm', supplier_sku, 2, 2345, currency FROM order_lines WHERE order_id = ?").run(t.orderId);
    await t.bucket.delete(t.db.q("SELECT r2_key AS k FROM support_photos WHERE seq = 2")[0].k);
    const { page, ctx } = await open(t, SUPPORT);
    await page.goto(`/admin/orders/view/#${t.orderId}`);
    await page.getByRole("heading", { level: 2, name: "Prints in this order" }).waitFor();
    assert.match(await rowOf(page, "Second print").innerText(), /50 × 70 cm\s+2\s+€23\.45/);
    await page.getByText("Photo 2 could not be shown.").waitFor();
    await fits(page, "order-lines");
    await ctx.close();
  });

  test("support page: every open request, with or without an order; the reference stays in the fragment; photos and masked email for support, who may only review", async () => {
    const t = await setup();
    const damage = await damageReport(t);
    const general = await question(t);
    const { page, ctx, urls } = await open(t, SUPPORT);
    await page.goto("/admin/orders/");
    await page.getByRole("navigation", { name: "Workbench" }).getByRole("link", { name: "Support" }).click();
    await h1(page, "Support requests");
    assert.match(await rowOf(page, damage).innerText(), new RegExp(`Damaged.*${t.number}`, "s"));
    assert.match(await rowOf(page, general).innerText(), /No order/);
    await fits(page, "support-list");

    await page.getByRole("link", { name: general }).click();
    await h1(page, `Support request ${general}`);
    assert.equal(await focused(page), `Support request ${general}`);
    let text = await main(page);
    assert.match(text, /Do you ship to islands\?/);
    assert.ok(text.includes("a***@") && !text.includes("asker@example.test"), "the email as the server masks it");
    for (const name of ["Resolve", "Close request"]) {
      const b = page.getByRole("button", { name, exact: true });
      assert.equal(await b.getAttribute("aria-disabled"), "true");
      assert.equal(await page.locator(`#${await b.getAttribute("aria-describedby")}`).innerText(), "Needs the admin role.");
      await b.click({ force: true });
      assert.equal(await page.getByRole("dialog").count(), 0);
    }
    await fits(page, "support-general-support");

    await page.goto(`/admin/support/#${damage}`);
    await h1(page, `Support request ${damage}`);
    text = await main(page);
    assert.ok(text.includes(HOSTILE));
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    await page.waitForFunction(() => [...document.querySelectorAll("main img")].filter((i) => i.naturalWidth > 0).length === 2);
    assert.deepEqual(await page.evaluate(() => window.__urls), { made: 2, revoked: 2 });
    assert.equal(await page.getByRole("link", { name: t.number }).getAttribute("href"), `/admin/orders/view/#${t.orderId}`);

    // Support marks it in review, by keyboard: a reason is asked for, one change is made, focus comes back.
    await page.getByRole("button", { name: "Mark as in review" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Mark as in review" }).press("Enter");
    await dialog.getByRole("alert").filter({ hasText: "at least 10 characters" }).waitFor();
    await fits(page, "support-dialog-error");
    await page.locator("#action-reason").fill("Looking at the photos now");
    await page.evaluate(() => {
      const f = document.querySelector("dialog form");
      f.requestSubmit();
      f.requestSubmit();
    });
    await dialog.waitFor({ state: "detached" });
    await page.getByRole("status").filter({ hasText: "in review" }).waitFor();
    assert.equal(await focused(page), "Mark as in review");
    assert.equal(t.db.q("SELECT state FROM support_requests WHERE ref = ?", damage)[0].state, "in_review");
    assert.equal(t.db.q("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'support_in_review'")[0].n, 1);
    // The site's own addresses never carry the reference before the "#".
    for (const u of urls.filter((x) => x.startsWith(ORIGIN))) assert.ok(!u.split("#")[0].includes("SR-"), u);
    await ctx.close();
  });

  test("support page, admin: a refund must be made on the order first, then the request resolves; a closed one offers no change; a request without an order offers no refund", async () => {
    const t = await setup();
    const damage = await damageReport(t, "The corner is bent.");
    const general = await question(t);
    const { page, ctx } = await open(t, ADMIN);
    await page.goto(`/admin/support/#${damage}`);
    await h1(page, `Support request ${damage}`);
    await page.getByRole("button", { name: "Resolve", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await page.locator("#action-resolution").selectOption("refund");
    await page.locator("#action-reason").fill("Partial refund agreed with the customer");
    await dialog.getByRole("button", { name: "Resolve" }).click();
    await dialog.getByRole("alert").filter({ hasText: "Make the refund on the order page first" }).waitFor();
    assert.equal(await dialog.getByRole("alert").getByRole("link").getAttribute("href"), `/admin/orders/view/#${t.orderId}`);
    await fits(page, "support-resolve-refused");
    assert.equal((await t.act(ADMIN, "refund", { amount_minor: 100 })).status, 200);
    await dialog.getByRole("button", { name: "Resolve" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual({ ...t.db.q("SELECT state, resolution FROM support_requests WHERE ref = ?", damage)[0] }, { state: "resolved", resolution: "refund" });
    assert.match(await main(page), /Resolved[\s\S]*Refund/);
    for (const name of ["Mark as in review", "Resolve", "Close request"]) {
      const b = page.getByRole("button", { name, exact: true });
      assert.equal(await b.getAttribute("aria-disabled"), "true", name);
      assert.equal(await page.locator(`#${await b.getAttribute("aria-describedby")}`).innerText(), "This request is already resolved.");
    }
    await fits(page, "support-resolved");

    await page.goto(`/admin/support/#${general}`);
    await h1(page, `Support request ${general}`);
    assert.ok((await main(page)).includes("asker@example.test"), "the admin role reads the email");
    await page.getByRole("button", { name: "Resolve", exact: true }).click();
    assert.deepEqual(await page.locator("#action-resolution option").allInnerTexts(), ["Answered, nothing sent"]);
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Support requests" }).click();
    await h1(page, "Support requests");
    assert.equal(await rowOf(page, damage).count(), 0, "a resolved request leaves the open list");
    await page.getByRole("link", { name: "Resolved" }).click();
    await rowOf(page, damage).waitFor();
    await ctx.close();
  });

  test("support page: an empty list says so; an unknown reference, a member without a role and no Access show the one not-found page", async () => {
    const t = await setup();
    const { page, ctx } = await open(t, SUPPORT);
    await page.goto("/admin/support/");
    await page.getByText("No open requests.").waitFor();
    await fits(page, "support-empty");
    await page.goto("/admin/support/#SR-0000000000");
    await h1(page, "Page not found");
    const texts = [await main(page)];
    await ctx.close();
    for (const email of ["norole@example.test", null]) {
      const x = await open(t, email);
      await x.page.goto("/admin/support/");
      await h1(x.page, "Page not found");
      texts.push(await main(x.page));
      assert.deepEqual(x.calls.map((c) => c.path).filter((p) => p.startsWith("/v1/admin/")), ["/v1/admin/me"]);
      await x.ctx.close();
    }
    assert.equal(new Set(texts).size, 1);
  });

  test("support page: a list's count that arrives late does not appear on the not-found page, and later messages still do", async () => {
    const t = await setup();
    const { page, ctx } = await open(t, SUPPORT);
    // announce() waits 30 ms. Held for 400 ms, as on a slow computer, it comes after the next page.
    await page.addInitScript(() => {
      const later = window.setTimeout.bind(window);
      window.setTimeout = (f, ms, ...a) => later(ms === 30 ? () => { f(); window.__said = (window.__said ?? 0) + 1; } : f, ms === 30 ? 400 : ms, ...a);
    });
    await page.goto("/admin/support/");
    await page.getByText("No open requests.").waitFor();
    await page.goto("/admin/support/#SR-0000000000");
    await h1(page, "Page not found");
    await page.waitForFunction(() => window.__said === 1);
    assert.doesNotMatch(await main(page), /0 open requests/);
    await page.goto("/admin/support/#state=closed");
    await page.locator("[data-admin-status]", { hasText: "0 closed requests." }).waitFor();
    await ctx.close();
  });

  test("audit log: who, what changed in words and money, the order number as a link; filters by action and by order number, which stays out of every address", async () => {
    const t = await setup();
    const { orderId: other } = await seedOrder(t.db, t.account);
    await driveTo(t.db, other, "paid");
    await t.act(ADMIN, "refund", { amount_minor: 500 }, "Partial refund for a scuff");
    await t.act(SUPPORT, "note", undefined, "Customer called <b>twice</b>");
    await t.act(SUPPORT, "note", undefined, "A note on the other order", other);
    await t.act(SUPPORT, "reprint", undefined, "Trying a reprint as support");
    const { page, ctx, urls } = await open(t, ADMIN);
    await page.goto("/admin/audit/");
    await rowOf(page, "Partial refund for a scuff").first().waitFor();
    const refund = await rowOf(page, "Partial refund for a scuff").filter({ hasText: "requested" }).first().innerText();
    assert.ok(refund.includes(ADMIN) && refund.includes("€5.00"), refund);
    assert.equal(await rowOf(page, "Partial refund for a scuff").first().getByRole("link", { name: `Order ${t.number}` }).getAttribute("href"), `/admin/orders/view/#${t.orderId}`);
    assert.ok((await rowOf(page, "<b>twice</b>").innerText()).includes(SUPPORT));
    const text = await main(page);
    assert.match(await rowOf(page, "operations browser test").filter({ hasText: SUPPORT }).innerText(), /Role of support@example\.test\s+rol_[0-9a-f]{24}/, "whose role changed");
    assert.ok(!/request_fp|request fp|[{}]|_minor|ord_[0-9a-f]/.test(text), "no raw data or internal id");
    await fits(page, "audit");

    await page.getByLabel("Action").selectOption("note");
    await page.getByRole("button", { name: "Filter" }).click();
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 2);
    await page.getByLabel("Order number, id or reference").fill(t.number.toLowerCase());
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1);
    assert.match(await main(page), /Customer called/);
    await fits(page, "audit-filtered");
    // Copied from a document: the dash and the space are not the typed ones.
    for (const pasted of [t.number.replace("-", "\u2013"), t.number.replace("-", "\u2011"), `\u202f${t.number}`]) {
      await page.getByLabel("Order number, id or reference").fill("GA-0000000000");
      await page.keyboard.press("Enter");
      await page.getByText("No entries for this filter.").waitFor();
      await page.getByLabel("Order number, id or reference").fill(pasted);
      await page.keyboard.press("Enter");
      await rowOf(page, "Customer called").waitFor();
    }
    await page.getByLabel("Order number, id or reference").fill("\u0141\u00f3d\u017a");
    await page.keyboard.press("Enter");
    await page.getByText("No entries for this filter.").waitFor();
    assert.equal(await page.locator("main [role=alert]").count(), 0);
    for (const u of urls) assert.ok(!u.toUpperCase().includes(t.number), u);
    await ctx.close();

    const s = await open(t, SUPPORT);
    await s.page.goto("/admin/audit/");
    await s.page.getByRole("alert").filter({ hasText: "Only the admin role" }).waitFor();
    assert.equal(await s.page.locator("main form").count(), 0, "no filter for a log they may not read");
    assert.ok(!(await main(s.page)).includes("@"));
    await fits(s.page, "audit-support");
    await s.ctx.close();
  });

  test("money tabs: a failed refund and a dispute show the amount, the cause, the date and the next step", async () => {
    const t = await setup();
    await t.act(ADMIN, "refund", { amount_minor: 500 });
    const rf = t.db.q("SELECT provider_refund_id AS p FROM refunds")[0].p;
    t.pay.setRefund(rf, "failed", "expired_or_canceled_card");
    await quiet(() => W.applyRefundEvent(t.env, t.pay.refunds.get(rf)));
    const { orderId } = await seedOrder(t.db, t.account);
    await driveTo(t.db, orderId, "disputed");
    const due = NOW() + 6 * 86400;
    t.db.raw.prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, due_by, opened_at, updated_at) VALUES ('dp_1', ?, 'pi_x', 1345, 'EUR', 'product_not_received', 'needs_response', ?, 1, 1)").run(orderId, due);
    const { page, ctx } = await open(t, SUPPORT);
    await page.goto("/admin/orders/#queue=refund_failed");
    await rowOf(page, t.number).waitFor();
    let row = await rowOf(page, t.number).innerText();
    assert.match(row, /€5\.00/);
    assert.match(row, /card is expired or cancelled/i);
    assert.match(row, /another way/);
    await fits(page, "money-refund-failed");
    // A second payment: Refund on the order would pay back the first one and cancel the print.
    const { orderId: twice } = await seedOrder(t.db, t.account);
    await driveTo(t.db, twice, "paid");
    t.db.raw.prepare("INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, failure_code, idempotency_key, requested_by, created_at, updated_at) VALUES ('rf_dup', ?, 'pi_second', 1345, 1345, 'EUR', 'duplicate_payment', 'failed', 'insufficient_funds', 'refund:rf_dup', 'system', 5, 5)").run(twice);
    await page.reload();
    await rowOf(page, t.numberOf(twice)).waitFor();
    row = await rowOf(page, t.numberOf(twice)).innerText();
    assert.match(row, /second payment/);
    assert.match(row, /Refund it at the payment provider/);
    assert.match(row, /Do not use Refund on the order/);
    assert.doesNotMatch(row, /from the order/);
    await fits(page, "money-refund-second-payment");
    await page.getByRole("link", { name: "Disputes" }).click();
    await rowOf(page, t.numberOf(orderId)).waitFor();
    row = await rowOf(page, t.numberOf(orderId)).innerText();
    assert.match(row, /€13\.45/);
    assert.match(row, /did not arrive/);
    assert.ok(row.includes(new Date(due * 1000).toISOString().slice(0, 16).replace("T", " ")));
    assert.match(row, /Send evidence/);
    await fits(page, "money-disputes");
    await ctx.close();
  });

  test("reconciliation tab: a charge without an order is listed with its amount and next step; the empty text says whether a check ever finished", async () => {
    const t = await setup();
    const { page, ctx } = await open(t, SUPPORT);
    const tab = async () => {
      await page.goto("about:blank");
      await page.goto("/admin/orders/#queue=reconciliation");
    };
    await tab();
    await page.getByText("No daily check has finished yet, so nothing has been compared.").waitFor();
    assert.ok(!(await main(page)).includes("Nothing in this queue."));
    await fits(page, "reconciliation-never-ran");

    const at = NOW() + 7200;
    const run = (now) => quiet(() => W.runLedgerMatch(t.env, { start: true, now, window: { start: NOW() - 86400, end: now - 200 } }));
    assert.equal((await run(at)).state, "ok");
    await tab();
    await page.getByText("No open mismatch.").waitFor();
    assert.match(await main(page), /Last successful check: \d{4}-\d\d-\d\d/);
    await fits(page, "reconciliation-empty");

    const charge = t.pay.orphanCharge(4200);
    assert.equal((await run(at + 3600)).state, "ok");
    await tab();
    const row = rowOf(page, charge.id);
    await row.waitFor();
    const text = await row.innerText();
    assert.match(text, /A payment without an order/);
    assert.match(text, /€42\.00/);
    assert.match(text, /No order/);
    assert.match(text, /Refund it there/);
    assert.equal(await page.locator("main tbody button").count(), 0, "no resolve button");
    await fits(page, "reconciliation");
    await ctx.close();
  });
}
