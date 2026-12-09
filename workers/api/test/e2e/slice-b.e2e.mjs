// REL-608b (#74) Slice B acceptance, connect half: disconnect in mid-flow, 429, the expiry
// sweep, keyboard with reduced motion, privacy capture and fail-closed configuration, against
// the REL-203 mock provider (CONNECT_MOCK=1) in real Chromium. Each test title carries the
// matrix ids it covers in [B:...]; docs/release/slice-b-matrix.json maps every connect_attempts
// status and every B2 screen variant to one of these ids (test/matrix.slice-b.test.mjs checks).
// Synthetic data only; WebKit is not installed here, so WebKit runs stay pending in the matrix.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { createRequire } from "node:module";
import { loadModule, ORIGIN } from "../helpers/app.mjs";
import { connectHarness, API } from "../helpers/connect-browser.mjs";
import { captureLogs } from "../helpers/env.mjs";

let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch {}

if (!playwright) {
  test("slice-b e2e", { skip: "playwright not installed" }, () => {});
} else {
  let chromium;
  before(async () => { chromium = await playwright[process.env.GA_BROWSER || "chromium"].launch(); }); // GA_BROWSER=webkit in connect.yml's WebKit job
  after(async () => { await chromium?.close(); });
  const { mockProvider, connectApp, envFor, visitor, open, waitState, activeId, rows, goViaProvider } = await connectHarness(() => chromium);
  const { expireOpenAttempts } = await loadModule("src/db/connect.ts", "slice-b-db");
  const { RETURNED_TTL_S } = await loadModule("src/connect/state.ts", "slice-b-state");

  const waitFor = async (fn, what) => {
    for (let i = 0; i < 60; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); }
    assert.fail(`timed out waiting for ${what}`);
  };

  function countingConnect() {
    const calls = { revoke: 0 };
    const provider = { ...mockProvider, async revoke(token, ctx) { calls.revoke++; return mockProvider.revoke(token, ctx); } };
    const app = connectApp({ providers: () => [provider] });
    return { calls, handler: { fetch: (r, e, c) => app.fetch(r, e, c) } };
  }

  test("[B:disconnect_mid_flow] with a live token on the window list: Disconnect revokes once, no read follows, focus on the Connect card, no piece", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const c = countingConnect();
    const { ctx, page, seen } = await open(env, v, { connectHandler: c.handler });
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    assert.equal(rows(env)[0].status, "granted");
    const before = seen.length;
    await page.locator("[data-connect-disconnect]").click();
    await waitState(page, "disconnected");
    await page.waitForFunction(() => document.activeElement?.id === "make-connect-card");
    await page.waitForFunction(() => /disconnected/.test(document.querySelector("[data-connect-status]")?.textContent ?? ""));
    assert.equal(c.calls.revoke, 1, "the mock revoke is called once");
    const r = rows(env)[0];
    assert.deepEqual([r.status, r.revoke_reason, r.pieces_choice], ["revoked", "user_disconnect", "keep"]);
    const after = seen.slice(before);
    assert.deepEqual(after.filter((x) => /\/provider\/windows\//.test(x)), [], "no window read after the disconnect");
    assert.equal(after.filter((x) => x.startsWith("DELETE ")).length, 1);
    assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) AS n FROM pieces").get().n, 0, "no piece exists for the account");
    assert.equal(await page.locator("input[type=radio]").count(), 0, "the window list is gone");
    await ctx.close();
  });

  test("[B:rate_limited] a 429 from the provider ends on a screen with Try again and Import instead; the token stays usable", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v, { data: "rate_limited" });
    await goViaProvider(page, "granted");
    await waitState(page, "error");
    assert.equal(await page.locator("[data-connect-heading]").textContent(), "The windows could not be read.");
    assert.equal(await page.locator("[data-try-again]").count(), 1);
    assert.equal(await page.locator("[data-import-instead]").count(), 1);
    assert.equal(rows(env)[0].status, "granted", "a 429 does not end the grant");
    await ctx.close();
  });

  test("[B:sweep_expiry] after a granted read, denied, error and an abandoned not_listed start, the expiry sweep leaves no row in started, returned or exchanging", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    // not_listed last: the visitor never comes back from the provider, so its start stays open.
    for (const scenario of ["granted", "denied", "error", "not_listed"]) {
      const { ctx, page } = await open(env, v);
      await goViaProvider(page, scenario);
      if (scenario === "not_listed") await page.getByText("This app is not available to your account.").waitFor();
      else await page.waitForURL(`${ORIGIN}/make/`);
      if (scenario === "granted") await waitState(page, "windows");
      else if (scenario !== "not_listed") await waitState(page, scenario);
      await ctx.close();
    }
    const open_ = () => rows(env).filter((r) => ["started", "returned", "exchanging"].includes(r.status));
    assert.ok(open_().length >= 1, "the abandoned start is still open before the sweep");
    const latest = Math.max(...rows(env).map((r) => r.expires_at));
    await expireOpenAttempts(env.CONSUMER_DB, latest + 1, RETURNED_TTL_S);
    assert.deepEqual(open_(), [], "no open row past its expiry");
    const statuses = rows(env).map((r) => r.status).sort();
    assert.ok(statuses.includes("denied") && statuses.includes("error") && statuses.includes("expired"), statuses.join(","));
  });

  test("[B:keyboard_reduced_motion] at 1440 with prefers-reduced-motion: the granted path by keyboard only (consent included); focus after the return and after the selection", async () => {
    const env = envFor();
    const v = await visitor(env);
    const { ctx, page } = await open(env, v, { width: 1440 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/make/");
    assert.equal(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), true);
    await waitState(page, "consent");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await waitState(page, "leaving");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "granted", exact: true }).focus();
    await page.keyboard.press("Enter");
    await waitState(page, "windows");
    // Boards C focus-return table: after the return from the provider, the window list heading.
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-picker-heading")), true);
    // Keyboard only: Tab into the radio group, Space selects, Tab to the continue button.
    let onRadio = false;
    for (let i = 0; i < 20 && !onRadio; i++) {
      await page.keyboard.press("Tab");
      onRadio = await page.evaluate(() => document.activeElement?.getAttribute("type") === "radio");
    }
    assert.ok(onRadio, "a window radio is reachable by Tab");
    await page.keyboard.press("Space");
    let onGo = false;
    for (let i = 0; i < 20 && !onGo; i++) {
      await page.keyboard.press("Tab");
      onGo = await page.evaluate(() => document.activeElement?.textContent?.trim() === "Make the artwork");
    }
    assert.ok(onGo, "the continue button is reachable by Tab");
    await page.keyboard.press("Enter");
    await waitState(page, "done");
    // After the window selection, the panel's heading (the read result) has focus.
    assert.equal(await activeId(page), "heading");
    // No running transition or animation under reduced motion.
    const moving = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length);
    assert.equal(moving, 0);
    await ctx.close();
  });

  test("[B:privacy_capture] the whole granted journey: no API request carries a window time or reading, and no table or log holds the token", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const { ctx, page } = await open(env, v);
    const sent = [];
    const fromProvider = [];
    let token = null;
    page.on("request", (req) => {
      const u = new URL(req.url());
      if (u.origin !== API) return;
      if (u.pathname.startsWith("/v1/connect/mock/provider/")) return; // the provider itself (same origin in mock mode)
      sent.push(`${req.method()} ${u.pathname}${u.search} ${req.postData() ?? ""}`);
    });
    page.on("response", async (res) => {
      const u = new URL(res.url());
      if (u.pathname.startsWith("/v1/connect/mock/provider/windows")) fromProvider.push(await res.text().catch(() => ""));
      if (u.pathname.endsWith("/v1/connect/mock/token")) token = (await res.json().catch(() => ({}))).access_token ?? token;
    });
    const logs = await captureLogs(async () => {
      await goViaProvider(page, "granted");
      await waitState(page, "windows");
      await page.locator("input[type=radio]").first().check();
      await page.getByRole("button", { name: "Make the artwork" }).click();
      await waitState(page, "done");
      await waitFor(() => rows(env)[0]?.status === "revoked", "after_import revoke");
    });
    assert.ok(token && token.length > 10, "the token answer was seen");
    assert.ok(fromProvider.length >= 2, "windows and one window were read");
    // Sentinels from what the provider sent: window start/end times and sample values.
    const sentinels = new Set();
    for (const body of fromProvider) {
      const j = JSON.parse(body);
      for (const w of j.windows ?? (j.window ? [j.window] : [])) { sentinels.add(String(w.start)); sentinels.add(String(w.end)); }
      for (const s of (j.samples ?? []).slice(0, 50)) sentinels.add(JSON.stringify(s));
    }
    assert.ok(sentinels.size >= 4);
    const outbound = sent.join("\n");
    for (const s of sentinels) assert.ok(!outbound.includes(s), `a provider value reached our API: ${s.slice(0, 40)}`);
    // The only request that carries the token is the one DELETE that revokes it.
    assert.deepEqual(sent.filter((x) => x.includes(token)).map((x) => x.split(" ").slice(0, 2).join(" ")), ["DELETE /v1/connect/mock"]);
    const dump = JSON.stringify(env.CONSUMER_DB.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map(({ name }) => env.CONSUMER_DB.raw.prepare(`SELECT * FROM "${name}"`).all()));
    assert.ok(!dump.includes(token), "token in D1");
    for (const s of sentinels) assert.ok(!dump.includes(s), "provider value in D1");
    const logText = logs.lines.join("\n");
    assert.ok(/"msg":"connect"/.test(logText), "connect log lines were captured");
    assert.ok(!logText.includes(token), "token in a log line");
    await ctx.close();
  });

  test("[B:not_open] fail-closed: google_health without a client shows the not-open block, and the Import card still works", async () => {
    const env = envFor({ CONNECT_MOCK: undefined });
    const v = await visitor(env, { consent: true });
    const { ctx, page, seen } = await open(env, v, { provider: "google_health" });
    await page.goto("/make/");
    await waitState(page, "not_open");
    assert.equal(await page.locator(".gk-connect-actions .ga-btn--ink").textContent(), "Import a file instead");
    await page.locator("[data-import-instead]").click();
    assert.equal(await activeId(page), "make-import-card");
    assert.equal(seen.some((x) => x.includes("/start")), false);
    await ctx.close();
  });

  test("[B:no_session] no session and none can be made: the panel says reload, offers Import, and makes no /start call", async () => {
    const env = envFor();
    const { ctx, page, seen } = await open(env, { token: "not-a-session" });
    await page.goto("/make/");
    await waitState(page, "no_session");
    assert.equal(await page.locator("[data-connect-heading]").textContent(), "Reload to connect.");
    assert.equal(await page.locator(".gk-connect-actions .ga-btn--ink").textContent(), "Import a file instead");
    assert.equal(seen.some((x) => x.includes("/start")), false);
    assert.equal(rows(env).length, 0);
    await ctx.close();
  });
}
