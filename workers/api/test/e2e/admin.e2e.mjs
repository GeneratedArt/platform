// REL-509 (#76) workbench in a browser: /admin/, /admin/orders/,
// /admin/orders/view/ and /admin/audit/ from the built _site against the
// real Worker, with a test Cloudflare Access signer, fake payments and the
// mock supplier. Keyboard only, at 1440 and 390 px. Synthetic data only.
//
// Run: bundle exec jekyll build && node --test test/e2e/admin.e2e.mjs
// (CI: site-tests.yml, with Playwright from tests/node_modules).
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { seedMember, captureLogs } from "../helpers/env.mjs";
import { ACCESS_ENV, accessToken, installAccessFetch } from "../helpers/access.mjs";
import { grantRoleSql } from "../../scripts/grant_role.mjs";
import { paidOrder, loadCommerceWorker, ADDRESSES } from "../fixtures/commerce/builders.mjs";
import { playwright, routedContext, SITE, LAYOUT_HOSTS } from "./harness.mjs";

const pw = playwright();
const ready = pw && existsSync(join(SITE, "admin", "orders", "view", "index.html"));
if (!ready) {
  test("workbench e2e", { skip: pw ? "_site/admin missing: run `bundle exec jekyll build`" : "playwright not installed" }, () => {});
} else {
  const W = await loadCommerceWorker();
  const ENV = { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" };
  const SENTINEL = "SENTINEL-OPS-4R7";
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

  async function setup() {
    const sup = new W.MockSupplier();
    W.resetMockSupplier(sup);
    W.resetFakePayments(new W.FakePayments());
    W.registerOrderMailer(async () => ({ ok: true }));
    const t = await captureLogs(() => paidOrder({ env: ENV, ship: { ...ADDRESSES.DE, name: `Kunde ${SENTINEL}` } })).then((r) => r.result);
    for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
      seedMember(t.db, email);
      t.db.raw.exec(grantRoleSql({ email, role, reason: "workbench browser test" }));
    }
    seedMember(t.db, "norole@example.test");
    // The ship-to name carries a sentinel; an open issue puts the order in the issues queue.
    t.sup = sup;
    t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES ('iss_e2e_1', ?, 'customer', 'damage', ?, 'open', 'e2e-issue-1', ?)").run(t.orderId, `bent corner ${SENTINEL}`, Math.floor(Date.now() / 1000));
    return t;
  }

  // Cloudflare Access in front of /v1/admin/*: every API request from this
  // browser context carries the operator's signed assertion (or none).
  async function open(t, email, viewport) {
    const worker = {
      fetch: (req, env, ctx) => {
        const headers = new Headers(req.headers);
        if (email && new URL(req.url).pathname.startsWith("/v1/admin/")) headers.set("Cf-Access-Jwt-Assertion", accessToken(email));
        return W.default.fetch(new Request(req, { headers }), env, ctx);
      },
    };
    const r = await routedContext(browser, { worker, env: t.env, viewport, turnstileMock: false });
    const page = await r.ctx.newPage();
    return { ...r, page };
  }
  const focused = (page) => page.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.trim(), role: document.activeElement?.getAttribute("role"), id: document.activeElement?.id }));
  async function tabTo(page, name, max = 80) {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press("Tab");
      const f = await focused(page);
      if (f.text === name) return f;
    }
    throw new Error(`could not reach "${name}" with Tab`);
  }
  const refunds = (t) => t.db.q("SELECT * FROM refunds WHERE order_id = ?", t.orderId);
  const audit = (t, action) => t.db.q("SELECT * FROM audit_log WHERE action = ? ORDER BY at, id", action);

  test("an alert's ?queue= link opens that queue; a tab press then wins over it; an unknown name falls back", async () => {
    const t = await setup();
    const { ctx, page } = await open(t, "admin@example.test", { width: 1440, height: 900 });
    const heading = (name) => page.getByRole("heading", { level: 2, name }).waitFor();
    await page.goto("/admin/orders/?queue=disputed");
    await heading("Disputes");
    await page.getByRole("link", { name: "Stuck" }).click();
    await heading("Stuck");
    await page.goto("/admin/orders/?queue=nope");
    await heading("Needs attention");
    await ctx.close();
  });

  for (const [label, viewport] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]]) {
    test(`${label} px, admin, keyboard only: queue → order → refund dialog; empty reason is an alert; refund applies once; focus returns`, async () => {
      const t = await setup();
      const { ctx, page, stray } = await open(t, "admin@example.test", viewport);
      await page.goto("/admin/orders/#queue=issues");
      assert.equal(await page.locator('meta[name="robots"]').getAttribute("content"), "noindex, nofollow");
      await page.getByRole("heading", { level: 2, name: "Issues" }).waitFor();
      const ref = t.db.q("SELECT public_number FROM orders WHERE id = ?", t.orderId)[0].public_number;
      await tabTo(page, ref);
      await Promise.all([page.waitForURL(/\/admin\/orders\/view\/#ord_/), page.keyboard.press("Enter")]);
      await page.getByRole("heading", { level: 1, name: `Order ${ref}` }).waitFor();
      assert.equal((await focused(page)).tag, "H1");

      // The refund dialog: empty reason → role=alert, focused.
      const opener = await tabTo(page, "Refund");
      assert.equal(opener.tag, "BUTTON");
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      assert.equal((await focused(page)).id, "action-reason");
      await tabTo(page, "Refund €13.45");
      await page.keyboard.press("Enter");
      await dialog.getByRole("alert").filter({ hasText: "at least 10 characters" }).waitFor();
      assert.equal((await focused(page)).role, "alert");
      assert.equal(refunds(t).length, 0);

      // With a reason: the refund applies once, the dialog closes, focus is back on the Refund button.
      await page.locator("#action-reason").focus();
      await page.keyboard.type("Customer reported a damaged print");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("status").filter({ hasText: "Refund" }).waitFor();
      assert.equal((await focused(page)).text, "Refund");
      assert.equal(refunds(t).length, 1);
      assert.equal(W.fakePayments().count("createRefund"), 1);
      const rows = audit(t, "refund");
      assert.deepEqual(rows.map((r) => r.outcome).sort(), ["applied", "requested"]);
      assert.equal(rows[0].actor_role, "admin");
      assert.ok(rows.every((r) => !`${r.before_json}${r.after_json}`.includes("damaged")), "the reason stays out of before/after");

      // No artwork or sentinel in any rendered admin page or API response.
      const html = await page.content();
      assert.ok(!/\.(png|jpe?g|webp)\b/i.test(html), "no image on the workbench");
      assert.ok(!html.includes(SENTINEL) || html.includes(`Kunde ${SENTINEL}`), "only the admin contact shows the name");
      assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), []);
      await ctx.close();
    });

    test(`${label} px, support: refund and cancel are disabled with the reason beside them; resend and note work; audit page refuses`, async () => {
      const t = await setup();
      const { ctx, page } = await open(t, "support@example.test", viewport);
      await page.goto(`/admin/orders/view/#${t.orderId}`);
      await page.getByRole("heading", { level: 1 }).filter({ hasText: "Order" }).waitFor();
      for (const name of ["Refund", "Cancel the order", "Reprint", "Retry the supplier order", "Resolve an issue"]) {
        const b = page.getByRole("button", { name, exact: true });
        assert.equal(await b.getAttribute("aria-disabled"), "true", name);
        const why = await b.getAttribute("aria-describedby");
        assert.equal(await page.locator(`#${why}`).textContent(), "Needs the admin role.");
      }
      // A disabled control does nothing: no dialog, no request, no audit row.
      await tabTo(page, "Refund");
      await page.keyboard.press("Enter");
      assert.equal(await page.getByRole("dialog").count(), 0);
      assert.equal(audit(t, "refund").length, 0);

      // Masked contact: the name never reaches support. What the customer wrote does.
      const seen = await page.content();
      assert.ok(!seen.includes(`Kunde ${SENTINEL}`));
      assert.ok(seen.includes(`bent corner ${SENTINEL}`));

      // Resend the receipt: allowed for support, audited, focus returns.
      await tabTo(page, "Resend an email");
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").waitFor();
      await page.keyboard.type("Customer asked for the receipt again");
      await page.getByRole("dialog").getByRole("button", { name: "Resend an email" }).press("Enter");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      assert.equal((await focused(page)).text, "Resend an email");
      assert.equal(audit(t, "resend_mail").at(-1).actor_role, "support");

      // Escape closes a dialog without a request; focus returns to its button.
      await tabTo(page, "Add a note");
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      assert.equal((await focused(page)).text, "Add a note");
      assert.equal(audit(t, "note").length, 0);

      // The audit log is admin only.
      await page.goto("/admin/audit/");
      await page.getByRole("alert").filter({ hasText: "Only the admin role" }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Audit log" }).count(), 0, "no audit link for support");
      await ctx.close();
    });
  }

  test("a slow refresh after an action never moves focus away from the next control", async () => {
    const t = await setup();
    const { ctx, page } = await open(t, "support@example.test", { width: 1440, height: 900 });
    await page.goto(`/admin/orders/view/#${t.orderId}`);
    await page.getByRole("heading", { level: 1 }).filter({ hasText: "Order" }).waitFor();
    await tabTo(page, "Resend an email");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.type("Customer asked for the receipt again");
    let refreshed = 0;
    await page.route(`**/v1/admin/orders/${t.orderId}`, async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.fallback();
      refreshed++;
    });
    await page.getByRole("dialog").getByRole("button", { name: "Resend an email" }).press("Enter");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    assert.equal((await focused(page)).text, "Resend an email");
    await tabTo(page, "Add a note");
    await page.waitForTimeout(700);
    assert.equal(refreshed, 1, "the order was read again");
    assert.equal((await focused(page)).text, "Add a note");
    await ctx.close();
  });

  // The supplier refuses the address: job held, order needs_attention (#67).
  async function heldForAddress() {
    const t = await setup();
    const sku = Object.keys(t.sup.skus)[0];
    const countries = t.sup.skus[sku].countries;
    t.sup.skus[sku].countries = ["FR"];
    const hold = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
    const r = await captureLogs(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 1)).then((x) => x.result);
    assert.deepEqual(r, { ended: "job_on_hold" });
    t.sup.skus[sku].countries = countries;
    return t;
  }
  const revisions = (t) => t.db.q("SELECT seq, ship_to_json FROM order_addresses WHERE order_id = ? ORDER BY seq", t.orderId);
  const noSideScroll = (page) => page.evaluate(() => document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth);

  for (const [label, viewport] of [["390", { width: 390, height: 844 }], ["320", { width: 320, height: 640 }]]) {
    test(`${label} px, admin, keyboard only: retry with a corrected address; field errors are announced and focused; a double submit applies once`, async () => {
      const t = await heldForAddress();
      const { ctx, page, stray } = await open(t, "admin@example.test", viewport);
      await page.goto(`/admin/orders/view/#${t.orderId}`);
      await page.getByRole("heading", { level: 1 }).filter({ hasText: "Order" }).waitFor();
      const opener = await tabTo(page, "Retry the supplier order");
      assert.equal(opener.tag, "BUTTON");
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      assert.equal((await focused(page)).id, "action-reason");
      await page.keyboard.type("Customer confirmed the corrected street by phone");

      // The address box sits above the reason, like the refund amount; its fields stay hidden until it is ticked (Space).
      assert.equal(await page.locator("#action-address").isHidden(), true);
      await page.keyboard.press("Shift+Tab");
      assert.equal((await focused(page)).id, "action-change-address");
      await page.keyboard.press("Space");
      await page.locator("#action-address").waitFor();
      assert.equal(await page.locator("#action-addr-line1").inputValue(), t.db.q("SELECT ship_to_json FROM order_snapshots WHERE order_id = ?", t.orderId).map((r) => JSON.parse(r.ship_to_json).line1)[0], "prefilled");
      assert.match(await page.locator("#action-addr-country").textContent(), /cannot change/);
      assert.ok(await noSideScroll(page), "no sideways scroll with the dialog open");

      // Client check: an emptied required line is marked and focused; nothing sent.
      await page.keyboard.press("Tab"); // name
      await page.keyboard.press("Tab"); // line1
      assert.equal((await focused(page)).id, "action-addr-line1");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await tabTo(page, "Retry the supplier order");
      await page.keyboard.press("Enter");
      await dialog.getByRole("alert").filter({ hasText: "1 problem" }).waitFor();
      assert.equal((await focused(page)).id, "action-addr-line1");
      assert.equal(await page.locator("#action-addr-line1").getAttribute("aria-invalid"), "true");
      assert.equal(await page.locator("#action-addr-line1-error").textContent(), "Fill this in.");
      assert.equal(audit(t, "resubmit").length, 0);

      // Server check: a postal code that fails the country pattern comes back as a field error.
      await page.keyboard.type("Korrekturweg 77");
      const pc = page.locator("#action-addr-postal_code");
      await pc.focus();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("ABCDE");
      await tabTo(page, "Retry the supplier order");
      await page.keyboard.press("Enter");
      await dialog.getByRole("alert").filter({ hasText: "1 problem" }).waitFor();
      await page.waitForFunction(() => document.activeElement?.id === "action-addr-postal_code");
      assert.equal(await pc.getAttribute("aria-invalid"), "true");
      assert.match(await page.locator("#action-addr-postal_code-error").textContent(), /format/);
      assert.equal(await page.locator("#action-addr-line1").getAttribute("aria-invalid"), null, "cleared once fixed");
      assert.equal(audit(t, "resubmit").length, 0, "a 422 writes no audit row");
      assert.equal(revisions(t).length, 1);

      // Fix it, then submit twice in the same tick: one request is applied.
      await pc.focus();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("10117");
      // Two layers: the dialog sends one request, and the server key would absorb a second.
      let posts = 0;
      page.on("request", (r) => {
        if (r.method() === "POST" && r.url().includes(`/v1/admin/orders/${t.orderId}/actions`)) posts++;
      });
      await page.evaluate(() => {
        const f = document.querySelector("dialog form");
        f.requestSubmit();
        f.requestSubmit();
      });
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("status").filter({ hasText: "sent to the supplier again" }).waitFor();
      assert.equal((await focused(page)).text, "Retry the supplier order", "focus back on the opener");
      assert.equal(posts, 1, "the dialog sent one request");
      const revs = revisions(t);
      assert.equal(revs.length, 2, "one new revision");
      assert.equal(JSON.parse(revs[1].ship_to_json).line1, "Korrekturweg 77");
      assert.equal(JSON.parse(revs[1].ship_to_json).postal_code, "10117");
      const rows = audit(t, "resubmit");
      assert.deepEqual(rows.map((r) => r.outcome).sort(), ["applied", "requested"]);
      assert.equal(rows[0].actor_role, "admin");
      assert.ok(rows.every((r) => !JSON.stringify(r).includes("Korrekturweg")), "the address stays out of the audit log");
      // No value of either revision, nor the contact email, in any audit row.
      const email = t.db.q("SELECT contact_email FROM order_snapshots WHERE order_id = ?", t.orderId)[0].contact_email;
      const secrets = [email, ...revs.flatMap((r) => Object.entries(JSON.parse(r.ship_to_json)).filter(([k]) => k !== "country").map(([, v]) => String(v)))].filter((v) => v && v.length > 2);
      const all = t.db.q("SELECT * FROM audit_log");
      // Random ids, request ids and timestamps are removed first: a short value
      // such as the 5-digit postal code can otherwise match inside one by chance.
      const content = (r) => JSON.stringify(r).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "").replace(/[0-9a-f]{16,}/g, "").replace(/\d{9,}/g, "");
      for (const r of all) for (const v of secrets) assert.ok(!content(r).includes(v), `audit row ${r.id} holds no address or contact value`);
      if (process.env.E2E_AUDIT_EVIDENCE) console.log("AUDIT_EVIDENCE", JSON.stringify(rows));
      assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), []);
      await ctx.close();
    });
  }

  test("server refusal shows in the dialog: a refund above what is left is 422, announced in role=alert, nothing refunded; the same dialog then succeeds", async () => {
    const t = await setup();
    const { ctx, page } = await open(t, "admin@example.test", { width: 1440, height: 900 });
    await page.goto(`/admin/orders/view/#${t.orderId}`);
    await page.getByRole("heading", { level: 1 }).filter({ hasText: "Order" }).waitFor();
    await tabTo(page, "Refund");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await page.locator("#action-amount").fill("99999");
    await page.locator("#action-reason").fill("Partial refund for a scuffed frame");
    await dialog.getByRole("button", { name: /^Refund/ }).press("Enter");
    await dialog.getByRole("alert").filter({ hasText: "Check the values" }).waitFor();
    assert.equal((await focused(page)).role, "alert");
    assert.equal(refunds(t).length, 0);
    assert.equal(W.fakePayments().count("createRefund"), 0);
    await page.locator("#action-amount").fill("5.00");
    await dialog.getByRole("button", { name: /^Refund/ }).press("Enter");
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(refunds(t).map((r) => r.amount_minor), [500]);
    await ctx.close();
  });

  test("no Access token, an email without identity, a member without a role and the switch off: the same not-found page, no order data", async () => {
    const t = await setup();
    const texts = [];
    for (const email of [null, "stranger@example.test", "norole@example.test"]) {
      const { ctx, page, calls } = await open(t, email, null);
      await page.goto(`/admin/orders/view/#${t.orderId}`);
      await page.getByRole("heading", { level: 1, name: "Page not found" }).waitFor();
      texts.push(await page.locator("main").innerText());
      assert.deepEqual(calls.map((c) => c.path).filter((p) => p.startsWith("/v1/admin/")), ["/v1/admin/me"], "nothing past /me is requested");
      await ctx.close();
    }
    t.env.ADMIN_WORKBENCH_ENABLED = undefined;
    const off = await open(t, "admin@example.test", null);
    await off.page.goto("/admin/");
    await off.page.getByRole("heading", { level: 1, name: "Page not found" }).waitFor();
    texts.push(await off.page.locator("main").innerText());
    await off.ctx.close();
    assert.equal(new Set(texts).size, 1);
  });

  test("admin audit page lists the refund with its reason; support's denied API attempt is recorded", async () => {
    const t = await setup();
    // Support tries the API directly: 403, one denied row.
    const denied = await W.default.fetch(
      new Request(`https://api.generatedart.com/v1/admin/orders/${t.orderId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://generatedart.com", "Cf-Access-Jwt-Assertion": accessToken("support@example.test") },
        body: JSON.stringify({ action: "refund", reason: "trying a refund as support", idempotency_key: "e2e-denied-0123456789abcdef" }),
      }),
      t.env,
      t.call.ctx,
    );
    assert.equal(denied.status, 403);
    const { ctx, page } = await open(t, "admin@example.test", { width: 1440, height: 900 });
    await page.goto("/admin/audit/");
    await page.getByRole("heading", { level: 1, name: "Audit log" }).waitFor();
    await page.getByRole("cell", { name: "denied" }).first().waitFor();
    assert.ok((await page.content()).includes("trying a refund as support"));
    assert.equal(audit(t, "refund").filter((r) => r.outcome === "denied").length, 1);
    await ctx.close();
  });
}
