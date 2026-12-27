// REL-207 (#73) browser tests for /account/connections/.
//
// Real Chromium, the real built page (run `bundle exec jekyll build` at the repo root and
// `npm run build:connections` first) and the real Worker bundle in-process, routed inside the
// browser as in account.e2e.mjs. Keyboard only, at 1440 and 320 px. Synthetic data only:
// members, consents and pieces are seeded through the Worker; connections are seeded as the
// mock provider's granted rows.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { createRequire } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
import { loadWorker, loadModule, makeCtx, caller, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { apiDir } from "../helpers/d1.mjs";
import { R2Shim } from "../helpers/r2.mjs";
import { makePng } from "../fixtures/consumer-png.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";

const SITE = join(apiDir, "..", "..", "_site");
const API = "https://api.generatedart.com";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".map": "application/json", ".json": "application/json" };
const LAYOUT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

let chromium = null;
try {
  // GA_BROWSER=webkit in connect.yml's WebKit job; the variable keeps its old name.
  chromium = createRequire(import.meta.url)("playwright")[process.env.GA_BROWSER || "chromium"];
} catch {}

if (!chromium) {
  test("connections e2e", { skip: "playwright not installed" }, () => {});
} else if (!existsSync(join(SITE, "account", "connections", "index.html"))) {
  test("connections e2e", { skip: "_site/account/connections missing: run `bundle exec jekyll build` at the repo root" }, () => {});
} else {
  const worker = await loadWorker();
  const { connectApp, mockProvider, registerOrderHold } = await loadModule("test/helpers/connect-app.ts", "connect-app-e2e");
  let browser;
  before(async () => { browser = await chromium.launch(); });
  after(async () => { await browser?.close(); });

  const envFor = () =>
    makeEnv({
      TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
      CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_RETURN_ORIGIN: ORIGIN, CONNECT_CALLBACK_BASE: API, CONNECT_MOCK: "1",
      CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1",
    });

  /** A member with both consents, one granted connection, two connect pieces and one import piece. */
  async function seed(env, provider = "mock") {
    const call = caller(worker, env);
    const acct = seedMember(env.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
    const s = seedSession(env.CONSUMER_DB, acct);
    const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
    for (const purpose of ["make_artwork", "keep_recipe"]) {
      const text = t.texts.find((x) => x.purpose === purpose);
      assert.equal((await call("POST", "/v1/consents", { cookie: s.cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } })).status, 201);
    }
    const pieces = {};
    for (const [name, source_class, seedN] of [["c1", "connect", 1], ["c2", "connect", 2], ["imp", "import", 3]]) {
      const r = await call("POST", "/v1/pieces", {
        cookie: s.cookie, headers: { "Idempotency-Key": randomUUID() },
        body: {
          schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
          recipe: { points_q16: syntheticRecipe(seedN).points.map((p) => Math.round(p * 65535)) },
          provenance: { source_class, signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
          preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
        },
      });
      assert.equal(r.status, 201, r.text);
      pieces[name] = r.json.piece?.id ?? r.json.id;
    }
    const now = Math.floor(Date.now() / 1000);
    const attemptId = randomBytes(12).toString("base64url");
    env.CONSUMER_DB.raw
      .prepare(
        `INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, granted_at, token_expires_at)
         VALUES (?, ?, 'h', ?, ?, 'granted', 'make', '[]', '[]', 'e', ?, ?, ?, ?)`,
      )
      .run(attemptId, acct, provider, randomBytes(16).toString("hex"), now - 60, now + 540, now - 60, now + 3540);
    return { acct, token: s.token, pieces, attemptId };
  }

  async function newContext(env, width, sessionToken, { connectHandler } = {}) {
    const ctx = await browser.newContext({ baseURL: ORIGIN, viewport: { width, height: 900 } });
    const wctx = makeCtx();
    const stray = [];
    await ctx.addInitScript((api) => { window.GA_API_BASE = api; }, API);
    await ctx.addCookies([{ name: "__Host-ga_c", value: sessionToken, domain: "api.generatedart.com", path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN) {
        let p = join(SITE, decodeURIComponent(url.pathname));
        if (existsSync(p) && statSync(p).isDirectory()) p = join(p, "index.html");
        if (!existsSync(p)) return route.fulfill({ status: 404, body: "not found" });
        return route.fulfill({ status: 200, body: readFileSync(p), headers: { "content-type": TYPES[extname(p)] ?? "application/octet-stream" } });
      }
      if (url.origin === API) {
        const headers = new Headers(await req.allHeaders());
        // Playwright WebKit hands intercepted requests over before it attaches cookies (Chromium attaches them,
        // and its job checks real cookie sending). In WebKit only, add the context's cookies for this URL.
        if (process.env.GA_BROWSER === "webkit" && !headers.has("cookie")) {
          const jar = await ctx.cookies(req.url());
          if (jar.length) headers.set("cookie", jar.map((c) => `${c.name}=${c.value}`).join("; "));
        }
        headers.set("cf-connecting-ip", "203.0.113.9");
        const body = ["GET", "HEAD"].includes(req.method()) ? undefined : req.postDataBuffer();
        const request = new Request(req.url(), { method: req.method(), headers, body });
        const target = connectHandler && url.pathname.startsWith("/v1/connect") ? connectHandler : worker;
        const res = await target.fetch(request, env, wctx);
        await wctx.flush();
        const out = {};
        res.headers.forEach((v, k) => { if (k !== "set-cookie") out[k] = v; });
        return route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
      }
      stray.push(url.host);
      return route.abort();
    });
    return { ctx, stray };
  }

  const active = (page) => page.evaluate(() => {
    const a = document.activeElement;
    return { tag: a?.tagName ?? "", text: a?.textContent?.trim() ?? "", disconnect: a?.hasAttribute("data-disconnect") ?? false, confirm: a?.hasAttribute("data-confirm") ?? false, type: a?.getAttribute("type") ?? "", value: a?.getAttribute("value") ?? "" };
  });
  async function tabUntil(page, pred, max = 80) {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press("Tab");
      if (pred(await active(page))) return;
    }
    throw new Error("focus never reached the target");
  }

  for (const width of [1440, 320]) {
    test(`keyboard only at ${width}px: no preselected choice, confirm disabled with its reason, delete → focus on h1 and result announced`, async () => {
      const env = envFor();
      const s = await seed(env);
      const { ctx, stray } = await newContext(env, width, s.token);
      const page = await ctx.newPage();
      await page.goto("/account/connections/");
      await page.locator('[data-provider="mock"] [data-disconnect]').waitFor();
      assert.equal(await page.locator("h1").count(), 1);
      assert.equal(await page.locator("main").count(), 1);

      await tabUntil(page, (a) => a.disconnect);
      await page.keyboard.press("Enter");
      const dialog = page.locator('[data-disconnect-dialog="mock"]');
      await dialog.waitFor();
      assert.equal((await active(page)).text, "Disconnect Mock provider (synthetic data)", "focus moves to the dialog heading");
      assert.equal(await dialog.locator("input[type=radio]:checked").count(), 0, "no option preselected");
      assert.equal(await dialog.locator("[data-piece-count]").getAttribute("data-piece-count"), "2", "the import piece is not counted");
      assert.deepEqual((await dialog.locator("[data-piece-list] a").evaluateAll((as) => as.map((a) => new URL(a.href).searchParams.get("id")))).sort(), [s.pieces.c1, s.pieces.c2].sort());
      await dialog.locator("[data-piece-list] img").nth(1).waitFor();
      assert.match(await dialog.innerText(), /an unpaid order is cancelled\. A paid order goes on, and we keep the print file it needs\./);
      const confirm = dialog.locator("[data-confirm]");
      assert.equal(await confirm.isDisabled(), true);
      const why = dialog.locator("[data-confirm-reason]");
      assert.match(await why.textContent(), /Choose whether to keep or delete/);
      assert.equal(await confirm.getAttribute("aria-describedby"), await why.getAttribute("id"));

      await tabUntil(page, (a) => a.type === "radio");
      await page.keyboard.press("ArrowDown"); // radio group: moves to and checks "delete"
      assert.equal((await active(page)).value, "delete");
      assert.equal(await confirm.isDisabled(), false);
      await tabUntil(page, (a) => a.confirm);
      await page.keyboard.press("Enter");

      await page.locator('[data-provider="mock"][data-kind="disconnected"]').waitFor();
      await page.waitForFunction(() => document.activeElement?.tagName === "H1");
      const status = page.locator("[data-connections-status]");
      await page.waitForFunction(() => document.querySelector("[data-connections-status]")?.textContent?.length > 0);
      assert.match(await status.textContent(), /Mock provider \(synthetic data\) is disconnected\. 2 pieces made from it were deleted\./);
      assert.match(await status.textContent(), /did not confirm that our access ended\. If GeneratedArt still appears in .*connected apps, remove it there\./);
      assert.equal(await page.locator('[data-provider="mock"] [data-disconnect]').count(), 0);

      const left = env.CONSUMER_DB.raw.prepare("SELECT id FROM pieces").all().map((r) => r.id);
      assert.deepEqual(left, [s.pieces.imp]);
      assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM connection_events").get().n, 1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `no horizontal scroll at ${width}px (overflow ${overflow})`);
      assert.deepEqual(stray.filter((h) => !LAYOUT_HOSTS.has(h)), []);
      await ctx.close();
    });
  }

  test("back from the provider: Continue in Make is the red button, until the disconnect choice is open", async () => {
    const env = envFor();
    const s = await seed(env);
    const { ctx } = await newContext(env, 1440, s.token);
    const page = await ctx.newPage();
    const reds = () => page.locator("main .ga-btn--accent").allTextContents();
    await page.goto("/account/connections/?connect=returned");
    await page.getByRole("link", { name: "Continue in Make" }).waitFor();
    assert.deepEqual(await reds(), ["Continue in Make"]);
    await page.locator("[data-disconnect]").click();
    assert.deepEqual(await reds(), ["Disconnect"]);
    await page.locator("[data-cancel]").click();
    assert.deepEqual(await reds(), ["Continue in Make"]);
    await ctx.close();
  });

  test("cancel returns focus to Disconnect and changes nothing", async () => {
    const env = envFor();
    const s = await seed(env);
    const { ctx } = await newContext(env, 1440, s.token);
    const page = await ctx.newPage();
    await page.goto("/account/connections/");
    await page.locator("[data-disconnect]").waitFor();
    await tabUntil(page, (a) => a.disconnect);
    await page.keyboard.press("Enter");
    await tabUntil(page, (a) => a.text === "Cancel");
    await page.keyboard.press("Enter");
    assert.equal((await active(page)).disconnect, true);
    assert.equal(await page.locator("[data-disconnect-dialog]").count(), 0);
    assert.equal(env.CONSUMER_DB.raw.prepare("SELECT status FROM connect_attempts WHERE id = ?").get(s.attemptId).status, "granted");
    await ctx.close();
  });

  test("provider-side loss of access (mock revoked_401): data call 401 → provider_401; page shows Reconnect, no dialog, no piece deleted", async () => {
    const env = envFor();
    const s = await seed(env);
    const { ctx } = await newContext(env, 1440, s.token);
    const page = await ctx.newPage();
    await page.goto("/account/connections/");
    await page.locator("[data-disconnect]").waitFor();
    // What the /make/ flow does (client/connect/flow.ts): a provider read answers 401, then reportProvider401.
    const statuses = await page.evaluate(async (api) => {
      const data = await fetch(`${api}/v1/connect/mock/provider/windows?data=revoked_401`, { headers: { authorization: "Bearer mt.x.y" } });
      const r = await fetch(`${api}/v1/connect/mock`, { method: "DELETE", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: "provider_401" }) });
      return [data.status, r.status];
    }, API);
    assert.deepEqual(statuses, [401, 200]);
    await page.reload();
    const row = page.locator('[data-provider="mock"][data-kind="lost_access"]');
    await row.waitFor();
    await row.locator("[data-reconnect]", { hasText: "Reconnect" }).waitFor();
    // Reconnect opens the leaving notice first; the way out is the notice's own button.
    await row.locator("[data-reconnect]").click();
    assert.match((await active(page)).text, /^You are leaving for the mock provider\.$/);
    assert.match(await row.locator("[data-leaving-continue]").getAttribute("href"), /\/v1\/connect\/mock\/start\?return=connections$/);
    assert.match(await row.locator("[data-leaving]").innerText(), /We ask for read access to one window/);
    await row.locator("[data-cancel]").click();
    assert.equal((await active(page)).text, "Reconnect", "Stay here gives focus back");
    assert.equal(await page.locator("[data-leaving]").count(), 0);
    assert.equal(await page.locator("[data-disconnect]").count(), 0);
    assert.equal(await page.locator("[data-disconnect-dialog]").count(), 0);
    const a = env.CONSUMER_DB.raw.prepare("SELECT status, revoke_reason, disconnected_at FROM connect_attempts WHERE id = ?").get(s.attemptId);
    assert.deepEqual({ ...a }, { status: "revoked", revoke_reason: "provider_401", disconnected_at: null });
    assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM pieces").get().n, 3);
    await ctx.close();
  });

  for (const [why, words] of [["after_import", /This connection was for one window/], ["consent_withdrawn", /You withdrew your consent/], [null, /This connection has ended\./]]) {
    test(`access already over (${why ?? "expired"}): says why, links to Make and Your pieces, and the button names the choice, not a disconnect`, async () => {
      const env = envFor();
      const s = await seed(env);
      const db = env.CONSUMER_DB.raw;
      if (why) db.prepare("UPDATE connect_attempts SET status = 'revoked', revoked_at = 1, revoke_reason = ? WHERE id = ?").run(why, s.attemptId);
      else db.prepare("UPDATE connect_attempts SET token_expires_at = 1 WHERE id = ?").run(s.attemptId);
      const { ctx } = await newContext(env, 390, s.token);
      const page = await ctx.newPage();
      await page.goto("/account/connections/");
      const row = page.locator('[data-kind="ended_choose"]');
      await row.waitFor();
      assert.match(await row.innerText(), words);
      assert.match(await row.innerText(), /You have 2 pieces you kept from a connected wearable\./);
      assert.deepEqual(await row.locator("a.ga-btn").evaluateAll((as) => as.map((a) => a.getAttribute("href"))), ["/make/", "/pieces/"]);
      const b = row.locator("[data-disconnect]");
      assert.equal(await b.textContent(), "Keep or delete these pieces");
      await b.click();
      await row.locator('input[value="keep"]').check();
      await row.getByRole("button", { name: "Save this choice" }).click();
      await page.locator('[data-kind="disconnected"]').waitFor();
      await page.waitForFunction(() => document.querySelector("[data-connections-status]").textContent === "Your choice is recorded. 2 pieces made from it are kept.");
      await ctx.close();
    });
  }

  test("access over and no piece kept from a wearable: nothing to choose, so no button for it", async () => {
    const env = envFor();
    const s = await seed(env);
    env.CONSUMER_DB.raw.prepare("UPDATE connect_attempts SET status = 'revoked', revoke_reason = 'after_import' WHERE id = ?").run(s.attemptId);
    env.CONSUMER_DB.raw.prepare("UPDATE piece_inputs SET source_class = 'import'").run();
    const { ctx } = await newContext(env, 390, s.token);
    const page = await ctx.newPage();
    await page.goto("/account/connections/");
    await page.getByText("You have no pieces from a connected wearable.").waitFor();
    assert.equal(await page.locator("[data-disconnect]").count(), 0);
    await ctx.close();
  });

  /** An attempt that was disconnected with Keep after the seeded pieces were made: they are then older than this connection. */
  function keptEarlier(env, s) {
    const db = env.CONSUMER_DB.raw, now = Math.floor(Date.now() / 1000);
    db.prepare("UPDATE pieces SET created_at = ?").run(now - 500);
    db.prepare(`INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, revoked_at, revoke_reason, disconnected_at, pieces_choice)
      VALUES ('earlier', ?, 'h', 'mock', 'earlier', 'revoked', 'make', '[]', '[]', 'e', ?, ?, ?, 'user_disconnect', ?, 'keep')`).run(s.acct, now - 600, now, now - 300, now - 300);
  }

  test("pieces from before an earlier disconnect: said to exist and to stay; with none newer there is no choice, and none is claimed", async () => {
    const env = envFor();
    const s = await seed(env);
    keptEarlier(env, s);
    const { ctx } = await newContext(env, 390, s.token);
    const page = await ctx.newPage();
    await page.goto("/account/connections/");
    await page.locator("[data-disconnect]").click();
    const dialog = page.locator("[data-disconnect-dialog]");
    assert.match(await dialog.innerText(), /You have no pieces from a connected wearable since you last disconnected Mock provider \(synthetic data\), so there is nothing to choose\.\s+2 older pieces, from before an earlier disconnect, are not part of this\. You find them in Your pieces\./);
    assert.equal(await dialog.locator("input").count(), 0);
    await dialog.locator("[data-confirm]").click();
    const row = page.locator('[data-kind="disconnected"]');
    await row.waitFor();
    await page.waitForFunction(() => document.querySelector("[data-connections-status]").textContent);
    assert.doesNotMatch(await page.locator("main").innerText(), /were deleted|are kept|0 pieces/);
    assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM pieces").get().n, 3);
    await ctx.close();
  });

  test("one newer piece beside two older ones: the choice is about the one", async () => {
    const env = envFor();
    const s = await seed(env);
    keptEarlier(env, s);
    env.CONSUMER_DB.raw.prepare("UPDATE pieces SET created_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) - 10, s.pieces.c2);
    const { ctx } = await newContext(env, 390, s.token);
    const page = await ctx.newPage();
    await page.goto("/account/connections/");
    await page.locator("[data-disconnect]").click();
    const dialog = page.locator("[data-disconnect-dialog]");
    assert.match(await dialog.innerText(), /This is about 1 piece you kept from a connected wearable since you last disconnected .*:[\s\S]*1 older piece, from before an earlier disconnect, is not part of this\. You find it in Your pieces\./);
    assert.match(await dialog.innerText(), /What should happen to this piece\?/);
    await dialog.getByLabel("Delete it").check();
    await dialog.locator("[data-confirm]").click();
    await page.locator('[data-kind="disconnected"]').waitFor();
    assert.match(await page.locator('[data-kind="disconnected"]').innerText(), /Pieces made from it were deleted\.\s+1 older piece, from before an earlier disconnect/);
    assert.deepEqual(env.CONSUMER_DB.raw.prepare("SELECT id FROM pieces").all().map((r) => r.id).sort(), [s.pieces.c1, s.pieces.imp].sort());
    await ctx.close();
  });

  for (const daily of [true, false]) {
    test(`an order holds a piece back, daily job ${daily ? "on: the dialog, the answer and the row say that we delete it later" : "off: they say where to delete it, and promise nothing"}`, async () => {
      const env = { ...envFor(), ...(daily ? { RETENTION_ENABLED: "1" } : {}) };
      const s = await seed(env);
      const app = connectApp({ providers: () => [mockProvider] });
      const off = registerOrderHold(async (_env, id) => id === s.pieces.c1);
      try {
        const { ctx } = await newContext(env, 390, s.token, { connectHandler: { fetch: (req, e, c) => app.fetch(req, e, c) } });
        const page = await ctx.newPage();
        await page.goto("/account/connections/");
        await page.locator("[data-disconnect]").click();
        const dialog = page.locator("[data-disconnect-dialog]");
        assert.match(await dialog.innerText(), daily ? /the piece stays in Your pieces for now, and we delete it once that is done\./ : /the piece is not deleted now\. You can delete it in Your pieces once that is done\./);
        await dialog.getByLabel("Delete them").check();
        await dialog.locator("[data-confirm]").click();
        const row = page.locator('[data-kind="disconnected"]');
        await row.waitFor();
        await page.waitForFunction(() => document.querySelector("[data-connections-status]").textContent);
        assert.match(await page.locator("[data-connections-status]").textContent(), daily ? /1 was not deleted yet, because an order still needs it\. We delete it once that is done\./ : /1 was not deleted, because an order still needs it\. You find it in Your pieces, and can delete it there once that is done\./);
        const said = await row.innerText();
        assert.match(said, /Not every piece could be deleted: 1 is still in Your pieces\./);
        assert.equal(/We try again every day\./.test(said), daily);
        await ctx.close();
      } finally { off(); }
    });
  }

  test("provider that requires deletion: the page shows a statement instead of a choice and confirm is enabled", async () => {
    const env = envFor();
    const forced = {
      key: "fake", scopes: [], access: "open", deleteOnRevoke: "unknown", deletePiecesOnDisconnect: true,
      apiBase: () => "https://fake.example", isConfigured: () => true, authorizeUrl: () => "https://fake.example/a",
      async exchangeCode() { throw new Error("unused"); }, async revoke() { return false; },
    };
    const s = await seed(env, "fake");
    const app = connectApp({ providers: () => [forced] });
    const { ctx } = await newContext(env, 1440, s.token, { connectHandler: { fetch: (req, e, c) => app.fetch(req, e, c) } });
    const page = await ctx.newPage();
    await page.goto("/account/connections/");
    await page.locator('[data-provider="fake"] [data-disconnect]').waitFor();
    await tabUntil(page, (a) => a.disconnect);
    await page.keyboard.press("Enter");
    const dialog = page.locator('[data-disconnect-dialog="fake"]');
    await dialog.waitFor();
    assert.equal(await dialog.locator("input[type=radio]").count(), 0);
    assert.match(await dialog.locator("[data-forced-statement]").textContent(), /terms require us to delete/);
    assert.equal(await dialog.locator("[data-confirm]").isDisabled(), false);
    await tabUntil(page, (a) => a.confirm);
    await page.keyboard.press("Enter");
    await page.locator('[data-provider="fake"][data-kind="disconnected"]').waitFor();
    await page.waitForFunction(() => document.querySelector("[data-connections-status]")?.textContent?.includes("deleted"));
    assert.deepEqual(env.CONSUMER_DB.raw.prepare("SELECT id FROM pieces").all().map((r) => r.id), [s.pieces.imp]);
    await ctx.close();
  });
}
