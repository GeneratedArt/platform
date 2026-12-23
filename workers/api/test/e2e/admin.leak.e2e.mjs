// Leak crawl over the rendered workbench (#76, #82): every queue, the order
// page, the support pages and the audit page, as admin and as support, from the built _site
// against the real Worker. admin.leak.test.mjs reads the API responses; this
// reads what the browser holds after them: the page, its title and address,
// its storage and its console. Synthetic data only.
//
// Run: bundle exec jekyll build && node --test test/e2e/admin.leak.e2e.mjs
import assert from "node:assert/strict";
import { test, before, after, beforeEach } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { captureLogs } from "../helpers/env.mjs";
import { accessToken, installAccessFetch } from "../helpers/access.mjs";
import { loadCommerceWorker } from "../fixtures/commerce/builders.mjs";
import { artwork, personal, sentinelHits, setup, NAME, REF } from "../leak/adminOrder.mjs";
import { playwright, routedContext, SITE } from "./harness.mjs";

const pw = playwright();
const ready = pw && existsSync(join(SITE, "admin", "orders", "view", "index.html"));
const QUEUES = ["needs_attention", "issues", "refund_failed", "disputed", "stuck", "reconciliation", "all"];
// The only pictures are the photos a customer sent, as blob: URLs without a name; any other would be artwork.
const IMAGE = /\.(png|jpe?g|webp|gif|tiff?)\b|masters\/|image_url|data:image/i;

if (!ready) {
  test("workbench leak crawl", { skip: pw ? "_site/admin missing: run `bundle exec jekyll build`" : "playwright not installed" }, () => {});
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
  beforeEach(() => {
    W.resetAccessKeyCache?.();
    W.resetMockSupplier(new W.MockSupplier());
    W.resetFakePayments(new W.FakePayments());
    W.registerOrderMailer(async () => ({ ok: true }));
  });

  async function crawl(t, email) {
    const worker = {
      fetch: (req, env, ctx) => {
        const headers = new Headers(req.headers);
        if (new URL(req.url).pathname.startsWith("/v1/admin/")) headers.set("Cf-Access-Jwt-Assertion", accessToken(email));
        return W.default.fetch(new Request(req, { headers }), env, ctx);
      },
    };
    const { ctx } = await routedContext(browser, { worker, env: t.env, viewport: { width: 1440, height: 900 }, turnstileMock: false });
    const page = await ctx.newPage();
    const said = [];
    page.on("console", (m) => said.push(m.text()));
    page.on("pageerror", (e) => said.push(String(e)));
    const out = [];
    const take = async (name) => {
      const held = await page.evaluate(() => ({
        // The main region: the shared header and footer carry the site's own pictures.
        html: document.querySelector("main").outerHTML,
        // What people see, form fields included.
        text: [document.querySelector("main").innerText, ...[...document.querySelectorAll("main input, main textarea")].map((e) => e.value)].join("\n"),
        title: document.title,
        address: location.href,
        storage: JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
      }));
      out.push({ name, ...held });
      return held;
    };
    for (const q of QUEUES) {
      await page.goto(`/admin/orders/?page=${q}#queue=${q}`); // a new query, so the page loads again
      await page.waitForLoadState("networkidle");
      await take(`queue ${q}`);
    }
    await page.goto(`/admin/orders/view/#${t.orderId}`);
    await page.getByRole("heading", { level: 1 }).filter({ hasText: /^Order GA/ }).waitFor();
    await page.waitForLoadState("networkidle");
    await take("order");
    await page.goto("/admin/support/");
    await page.getByRole("link", { name: REF }).waitFor();
    await take("support list");
    await page.goto(`/admin/support/#${REF}`);
    await page.getByRole("heading", { level: 1, name: `Support request ${REF}` }).waitFor();
    await page.getByText("Photo 1 could not be shown.").waitFor(); // not a real picture here
    await take("support request");
    await page.goto("/admin/audit/");
    await page.waitForLoadState("networkidle");
    await take("audit");
    await ctx.close();
    out.push({ name: "console", html: said.join("\n"), text: "", title: "", address: "", storage: "" });
    return out;
  }
  const quiet = (fn) => captureLogs(fn).then((r) => r.result);
  const all = (p) => [p.html, p.text, p.title, p.address, p.storage].join("\n");

  for (const role of ["support", "admin"]) {
    test(`${role}: no artwork, signal or image on any rendered workbench page; the buyer's contact only where this role may see it`, async () => {
      const t = await setup();
      const pages = await quiet(() => crawl(t, `${role}@example.test`));
      const get = (name) => pages.find((p) => p.name === name);
      const number = t.db.q("SELECT public_number AS n FROM orders WHERE id = ?", t.orderId)[0].n;
      // The order really was on the pages, so finding nothing means something.
      for (const name of ["queue issues", "queue all", "order", "support list", "support request"]) assert.ok(get(name).text.includes(number), `control: ${name} shows the order`);
      for (const p of pages) {
        const held = all(p);
        for (const s of artwork(t)) assert.ok(!held.includes(s), `${p.name} shows ${s.slice(0, 12)}…`);
        assert.deepEqual(sentinelHits(p.name, held), [], p.name);
        assert.ok(!IMAGE.test(p.html), `${p.name} carries an image`);
        // An admin reads the full contact on the order page and a request's own email on the support page, and nowhere else.
        const allowed = role === "admin" && ["order", "support request"].includes(p.name);
        for (const s of personal(t)) assert.ok(!(allowed ? [p.title, p.address, p.storage].join("\n") : held).includes(s), `${p.name} shows a personal field`);
      }
      if (role === "admin") assert.ok(get("order").text.includes(NAME), "control: the admin's order page shows the contact");
      assert.ok(!all(get("support request")).includes(NAME), "a support request shows no name or address");
    });
  }
}
