// REL-213 (#87): open mode against rollback, in the browser. The Google adapter runs against
// synthetic stand-ins (REL-204 #71 fixtures); the mode is the Worker variable
// CONNECT_GOOGLE_HEALTH_MODE, set locally on the test env exactly as wrangler would. Nothing
// here records or implies a provider approval: production stays guarded by
// scripts/check_provider_verification.mjs. Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { connectHarness, KEY } from "../helpers/connect-browser.mjs";
import { loadModule, caller } from "../helpers/app.mjs";
import { apiDir } from "../helpers/d1.mjs";
import { googleStandIns, GOOGLE_CONFIG, FIXTURE_NOW } from "../helpers/google-standins.mjs";

let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch { /* skipped below */ }

const RECORD = JSON.parse(readFileSync(join(apiDir, "../../docs/release/provider-verification.json"), "utf8")).providers.google_health;

if (!playwright) {
  test("connect-modes e2e", { skip: "playwright not installed" }, () => {});
} else {
  let chromium;
  before(async () => { chromium = await playwright.chromium.launch(); });
  after(async () => { await chromium?.close(); });
  const h = await connectHarness(() => chromium);
  const { connectApp, inviteCodeHash, envFor, visitor, open, waitState, rows } = h;
  const { googleHealth } = await loadModule("src/connect/providers/googleHealth.ts", "modes-google");

  /** Every connect state the panel shows, and every access event it sends, in order. */
  const watch = (ctx) => ctx.addInitScript(() => {
    window.__states = []; window.__access = [];
    document.addEventListener("ga:connect-access", (e) => window.__access.push(e.detail));
    new MutationObserver(() => {
      const s = document.querySelector("[data-connect-state]")?.dataset.connectState;
      if (s && window.__states.at(-1) !== s) window.__states.push(s);
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-connect-state"] });
  });
  const access = (page) => page.locator("[data-connect-access]").first().getAttribute("data-connect-access");

  async function session(env, g, { consent = true } = {}) {
    const v = await visitor(env, { consent });
    const o = await open(env, v, { provider: "google_health", connectHandler: g.handler, extra: g.extra });
    await o.ctx.clock.setFixedTime(FIXTURE_NOW);
    await watch(o.ctx);
    return { v, ...o };
  }

  /** leaving → synthetic Google → back → the window list; checks the scope list against the record. */
  async function grantedPath(page, g) {
    await waitState(page, "leaving");
    const labels = (await page.locator("[data-leaving-scopes] li strong").allTextContents()).map((s) => `${s} (read only)`);
    assert.deepEqual(labels, googleHealth.scopes.map((s) => s.label), "the leaving screen lists the adapter's scopes");
    assert.equal(labels.length, RECORD.scopes.length, "as many as the verification record");
    for (const li of await page.locator("[data-leaving-scopes] li").allTextContents()) assert.match(li, /read only(Used only to find|Your artwork is drawn from)/, "each permission has its reason");
    const notice = await page.locator("#gk-panel-wear").innerText();
    for (const re of [/^You are leaving for Google to sign in to Fitbit or Pixel Watch\./, /Not requested: location, write access, your profile, or access while you are away\./, /shows a google\.com address/, /Your browser asks Google for the list of your nights and workouts\./, /access ends and we ask Google to revoke it/]) assert.match(notice, re);
    assert.doesNotMatch(notice, /nothing is read until/i, "the list is fetched on return");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.hostname === "accounts.google.com");
    const auth = new URLSearchParams(g.calls.authorize.at(-1));
    assert.deepEqual(auth.get("scope").split(" ").sort(), [...RECORD.scopes].sort(), "the authorise URL asks for exactly the recorded scopes");
    await page.locator("#allow").click();
    await waitState(page, "windows");
  }

  const redeem = async (env, page) => {
    const code = "INVITE-" + randomBytes(4).toString("hex");
    env.CONSUMER_DB.raw.prepare("INSERT INTO connect_invites (id, provider, code_hash, created_at) VALUES (?, 'google_health', ?, ?)").run(randomBytes(8).toString("hex"), await inviteCodeHash(KEY, code), 1);
    await page.locator("[data-invite-code]").fill(code);
    await page.locator("[data-invite-submit]").click();
  };

  test("open mode: no invite screen at any point, access reported as open, the granted path reaches the windows", async () => {
    const env = envFor({ ...GOOGLE_CONFIG, CONNECT_GOOGLE_HEALTH_MODE: "open" });
    const g = googleStandIns({ connectApp, googleHealth });
    const s = await session(env, g);
    const list = await caller(h.worker, env)("GET", "/v1/connect", { cookie: `__Host-ga_c=${s.v.token}`, origin: null });
    assert.equal(list.json.providers.find((p) => p.key === "google_health").access, "open");
    await s.page.goto("/make/");
    await grantedPath(s.page, g);
    assert.equal(await access(s.page), "open");
    const states = await s.page.evaluate(() => window.__states);
    assert.ok(!states.includes("invite"), `no invite screen: ${states.join(" → ")}`);
    assert.deepEqual((await s.page.evaluate(() => window.__access)).map((d) => d.access).filter((a, i, all) => all.indexOf(a) === i), ["open"]);
    assert.equal(rows(env).at(-1).status, "granted");
    await s.ctx.close();
  });

  test("rollback (mode removed): the invite screen is back for everyone not invited, nothing starts before a code, and an invited account still reaches the windows", async () => {
    const env = envFor({ ...GOOGLE_CONFIG, CONNECT_GOOGLE_HEALTH_MODE: "open" });
    const g = googleStandIns({ connectApp, googleHealth });
    // Before the rollback this account connected without an invite.
    const before = await session(env, g);
    await before.page.goto("/make/");
    await grantedPath(before.page, g);
    await before.ctx.close();

    delete env.CONNECT_GOOGLE_HEALTH_MODE; // the rollback: the variable removed, as in the runbook
    for (const who of ["a new account", "the account that connected in open mode"]) {
      const s = who === "a new account" ? await session(env, g) : await (async () => {
        const o = await open(env, before.v, { provider: "google_health", connectHandler: g.handler, extra: g.extra });
        await o.ctx.clock.setFixedTime(FIXTURE_NOW); await watch(o.ctx); return { v: before.v, ...o };
      })();
      await s.page.goto("/make/");
      await waitState(s.page, "invite");
      assert.equal(await access(s.page), "invite_only", who);
      assert.equal(s.seen.some((x) => x.includes("/start")), false, `${who}: no /start before an invite`);
      const direct = await caller(g.handler, env)("GET", "/v1/connect/google_health/start?return=make", { cookie: `__Host-ga_c=${s.v.token}`, origin: null });
      assert.deepEqual([direct.status, direct.json?.error], [403, "connect_invite_required"], `${who}: the server refuses a start too`);
      if (who === "a new account") {
        await redeem(env, s.page);
        await grantedPath(s.page, g);
      }
      await s.ctx.close();
    }
    assert.equal(rows(env).filter((r) => r.status === "granted" || r.status === "revoked").length, 2, "two grants: one in open mode, one invited after the rollback");
  });

  test("fail closed: without the Google client the panel reports closed and shows not-open, whatever the mode says", async () => {
    for (const mode of ["open", undefined]) {
      const env = envFor({ CONNECT_GOOGLE_HEALTH_MODE: mode });
      const g = googleStandIns({ connectApp, googleHealth });
      const s = await session(env, g);
      await s.page.goto("/make/");
      await waitState(s.page, "not_open");
      assert.equal(await access(s.page), "closed", String(mode));
      assert.equal(s.seen.some((x) => x.includes("/start")), false);
      await s.ctx.close();
    }
  });
}
