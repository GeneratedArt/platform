// REL-306 (#52): the /make/ Keep step for own data (client/make/keep-step.ts),
// the bridge from the shell's capture, recipe and bands to keep.ts, against the
// REAL worker in-process (POST /v1/consents, POST /v1/pieces with the D1 and R2
// shims). Covers: an example capture and no capture are refused with a written
// reason and send nothing; a member without consent sees the server's own
// make_artwork and keep_recipe texts unticked, and Keep stays disabled until
// both and the age statement are ticked; then exactly two consents and one
// piece are written; a member who already agreed is not asked again.
// Synthetic recipe and preview only. Run with `npm run test:browser`.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { build } from "esbuild";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { loadWorker, makeCtx, caller, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { R2Shim } from "../helpers/r2.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const pw = await loadPlaywright();
const worker = await loadWorker();
const entry = `import { mountKeepStep } from "./client/make/keep-step.ts"; window.__mountKeepStep = mountKeepStep; import { ensureGuest } from "./client/consumer/session.ts"; window.__ensureGuest = ensureGuest;`;
const bundle = (await build({ stdin: { contents: entry, resolveDir: api, loader: "ts" }, bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-ui.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Make · Keep</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" class="ga-live" role="status" aria-live="polite" aria-atomic="true"></div><div id="ga-alert" class="ga-live" role="alert" aria-live="assertive" aria-atomic="true"></div>
<main class="ga-wrap ga-main"><h1>3 · Render and keep</h1><div id="host" data-keep-own-host></div></main>
<script>${bundle}</script></body></html>`;
const RECIPE = syntheticRecipe(1).points;
const EXAMPLE_GUARD = "An example cannot be kept or ordered. If one were sent to us anyway, our server would refuse it.";

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
const quietly = async (fn) => { const o = [console.log, console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { [console.log, console.error, console.warn] = o; } };

async function member({ consent }) {
  const env = makeEnv({ CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1", SITE_ORIGIN: ORIGIN });
  const call = caller(worker, env);
  const acct = seedMember(env.CONSUMER_DB, `ks${randomBytes(4).toString("hex")}@example.test`);
  const { cookie } = seedSession(env.CONSUMER_DB, acct);
  if (consent) {
    const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
    for (const purpose of Array.isArray(consent) ? consent : ["make_artwork", "keep_recipe"]) {
      const text = t.texts.find((x) => x.purpose === purpose);
      await quietly(() => call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } }));
    }
  }
  const pieces = () => env.CONSUMER_DB.raw.prepare("SELECT id, status FROM pieces WHERE account_id = ?").all(acct);
  return { env, cookie, pieces };
}

/** `turnstile`: the page has a bot check (mock). `faults`: "METHOD path" → [status, body] or "drop", each used once. */
async function open(browser, s, { turnstile = false, faults = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sent = [];
  const wctx = makeCtx();
  await ctx.route(ORIGIN + "/**", (r) => r.fulfill({ contentType: "text/html", body: turnstile ? PAGE.replace('<body class="ga-page"', '<body class="ga-page" data-ga-turnstile-mock="1"') : PAGE }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request(), u = new URL(req.url());
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    sent.push({ method: req.method(), path: u.pathname, body: req.postData() ?? null });
    const call = `${req.method()} ${u.pathname}`, fault = faults[call];
    faults[call] = undefined;
    if (fault === "drop") return r.abort("connectionreset");
    if (fault) return r.fulfill({ status: fault[0], headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(fault[1]) });
    const headers = { Origin: ORIGIN, "content-type": "application/json", ...(s.cookie ? { Cookie: s.cookie } : {}), ...(req.headers()["idempotency-key"] ? { "Idempotency-Key": req.headers()["idempotency-key"] } : {}) };
    const res = await quietly(() => worker.fetch(new Request(req.url(), { method: req.method(), headers, body: req.postData() ?? undefined }), s.env, wctx));
    await wctx.flush();
    for (const c of res.headers.getSetCookie()) if (/^__Host-ga_c=[^;]/.test(c)) s.cookie = c.split(";")[0];
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + "/make/");
  return { page, ctx, sent, faults };
}

/** A visitor with no session, as on a shared /make/?d= link or on a build without a bot-check key. */
async function visitor() {
  const s = await member({ consent: false });
  Object.assign(s.env, { TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) });
  s.cookie = null;
  return s;
}
const ADDRESS = "visitor@example.com";
/** The code step, once the emailed code has been asked for. */
const codeStep = (page) => page.waitForSelector("[data-keep-code] #ga-signin-code");
const mailed = (env) => /\b(\d{6})\b/.exec(env.CONSUMER_DB.q("SELECT text FROM mail_mock_outbox ORDER BY rowid DESC LIMIT 1")[0].text)[1];
const BLAME = /Tick the box|your agreement to keep/;
async function pressKeep(page) {
  await page.waitForSelector("[data-keep-consent-age]");
  await page.evaluate(() => window.__set("own"));
  for (const b of await page.$$("[data-keep-consent] input[type=checkbox]")) await b.check();
  if (await page.isVisible("[data-keep-email]")) await page.fill("[data-keep-email]", ADDRESS);
  await page.focus("[data-keep-own]"); await page.keyboard.press("Enter");
}
/** The failed state once it has settled (the prompt may be redrawn after it). */
async function failed(page) {
  await page.waitForSelector('[data-keep="failed"]');
  await page.waitForTimeout(300);
  return page.evaluate(() => ({
    text: document.getElementById("ga-keep-status").textContent,
    retry: !document.getElementById("ga-keep-retry").hidden,
    signIn: !document.getElementById("ga-keep-signin").hidden,
    main: [...document.querySelectorAll(".ga-keep-actions .ga-btn--accent:not([hidden])")].map((x) => x.id),
    steps: [...document.querySelectorAll(".ga-keep-state")].map((x) => x.textContent),
    ticks: [...document.querySelectorAll("[data-keep-consent] input[type=checkbox]")].map((x) => x.checked),
  }));
}

/** Mounts the step with a mutable source: window.__set({capture: "own"|"example"|null}). */
async function mount(page) {
  await page.evaluate(({ RECIPE }) => {
    const cv = document.createElement("canvas"); cv.width = 300; cv.height = 400;
    const c = cv.getContext("2d"); c.fillStyle = "#1a3a6b"; c.fillRect(0, 0, 300, 400);
    const cap = (example) => ({ capture_id: example ? "cap-ex" : "cap-own", source_class: example ? "sample" : "file_import", is_example: example, style: "flow", engine_version: "1.0.0", t_ms: 12000, src: cv.toDataURL("image/png"), preview: "ab12cd34", desc: "Flow" });
    let cur = null;
    window.__kept = null;
    const step = window.__mountKeepStep(document.getElementById("host"), {
      capture: () => cur,
      recipe: () => (cur && !cur.is_example ? RECIPE : null),
      provenance: () => ({ signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" }),
    }, { onKept: (id) => { window.__kept = id; } });
    window.__set = (k) => { cur = k === null ? null : cap(k === "example"); step.refresh(); };
  }, { RECIPE });
}
/** A build with a site key. `script`: the check's script loads (a fake whose widgets answer only to window.__widgets), else its request hangs. */
async function botCheck({ page, ctx }, { script = true } = {}) {
  await page.clock.install();
  await ctx.route("https://challenges.cloudflare.com/**", (r) => (script ? r.fulfill({ contentType: "text/javascript", body: `window.__widgets = [];
    window.turnstile = { render(host, o) { const el = document.createElement("div"); el.textContent = "check"; host.append(el); return String(window.__widgets.push({ el, o }) - 1); }, remove(id) { window.__widgets[id].el.remove(); } };` }) : undefined));
  await page.evaluate(() => { document.body.dataset.gaTurnstileSitekey = "synthetic"; });
}
const why = (p) => p.textContent("[data-keep-why]");
const disabled = (p) => p.$eval("[data-keep-own]", (b) => b.disabled);
const posts = (sent, path) => sent.filter((x) => x.method === "POST" && x.path === path);

for (const name of BROWSERS) {
  test(`${name}: no capture and an example capture: Keep is disabled with the reason, and nothing is posted`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForFunction(() => document.querySelector("[data-keep-consent]")?.hidden === true);
    assert.equal(await disabled(page), true);
    assert.equal(await why(page), "Take a capture of your own data first.");
    await page.evaluate(() => window.__set("example"));
    assert.equal(await disabled(page), true);
    assert.equal(await why(page), EXAMPLE_GUARD);
    await page.$eval("[data-keep-own]", (b) => b.click());
    assert.equal(posts(sent, "/v1/pieces").length, 0, "an example is never sent");
    assert.equal(s.pieces().length, 0);
    await ctx.close();
  });

  test(`${name}: without consent: the server's two texts, unticked; Keep waits for both and the age box; then two consents and one piece`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: false });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForSelector('[data-keep-consent-purpose="keep_recipe"]');
    await page.evaluate(() => window.__set("own"));
    const boxes = await page.$$eval("[data-keep-consent] input[type=checkbox]", (e) => e.map((x) => [x.dataset.keepConsentPurpose || "age", x.checked]));
    assert.deepEqual(boxes, [["make_artwork", false], ["keep_recipe", false], ["age", false]]);
    assert.equal(await disabled(page), true);
    assert.match(await why(page), /Tick both boxes/);
    await page.check('[data-keep-consent-purpose="make_artwork"]');
    await page.check('[data-keep-consent-purpose="keep_recipe"]');
    assert.equal(await disabled(page), true, "the age statement is still unticked");
    await page.check("[data-keep-consent-age]");
    assert.equal(await disabled(page), false);
    assert.equal(posts(sent, "/v1/consents").length, 0, "nothing is posted before Keep");
    await page.focus("[data-keep-own]"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__kept);
    assert.deepEqual(posts(sent, "/v1/consents").map((x) => JSON.parse(x.body).purpose), ["make_artwork", "keep_recipe"]);
    assert.equal(posts(sent, "/v1/pieces").length, 1);
    assert.equal(s.pieces().length, 1);
    assert.equal(await page.evaluate(() => window.__kept), s.pieces()[0].id);
    await ctx.close();
  });

  test(`${name}: one agreement already given: the other box and the age are asked for, in those words`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: ["make_artwork"] });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForSelector('[data-keep-consent-purpose="keep_recipe"]');
    await page.evaluate(() => window.__set("own"));
    assert.equal(await page.$$eval("[data-keep-consent-purpose]", (e) => e.length), 1);
    assert.equal(await why(page), "Tick the box and confirm your age to keep this piece.");
    await page.check('[data-keep-consent-purpose="keep_recipe"]');
    await page.check("[data-keep-consent-age]");
    assert.equal(await why(page), "");
    await page.click("[data-keep-own]");
    await page.waitForFunction(() => window.__kept);
    assert.deepEqual(posts(sent, "/v1/consents").map((x) => JSON.parse(x.body).purpose), ["keep_recipe"]);
    await ctx.close();
  });

  test(`${name}: consent already given: no checkboxes, Keep keeps at once, no consent is posted`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForFunction(() => document.querySelector("[data-keep-consent]")?.hidden === true);
    await page.evaluate(() => window.__set("own"));
    assert.equal(await disabled(page), false);
    assert.equal(await why(page), "");
    await page.click("[data-keep-own]");
    await page.waitForFunction(() => window.__kept);
    assert.equal(posts(sent, "/v1/consents").length, 0);
    assert.equal(s.pieces().length, 1);
    await ctx.close();
  });

  test(`${name}: no session and no bot check: Keep is off, says that it is not available yet, asks for nothing and sends nothing`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForSelector("[data-keep-note]:not([hidden])");
    await page.evaluate(() => window.__set("own"));
    assert.deepEqual([await disabled(page), await why(page)], [true, "Keeping a piece is not available yet."]);
    assert.equal(await page.isVisible("[data-keep-consent]"), false, "no box to tick");
    assert.equal(await page.isVisible("[data-keep-email]"), false);
    await page.$eval("[data-keep-own]", (x) => x.click());
    assert.match(await page.textContent("[data-keep-note]"), /a new visitor cannot keep a piece yet/);
    assert.equal(sent.filter((r) => r.method === "POST").length, 0);
    await ctx.close();
  });

  test(`${name}: no session, bot check works (a shared link): a guest is made, both consents are recorded, then the code goes to the address and keeps the piece`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx, sent } = await open(l.browser, s, { turnstile: true });
    await mount(page);
    await pressKeep(page);
    await codeStep(page);
    assert.match(await page.textContent("[data-keep-code]"), /If visitor@example\.com can receive mail/);
    assert.equal(s.env.CONSUMER_DB.q("SELECT COUNT(*) n FROM consent_events WHERE event_type = 'given'")[0].n, 2);
    assert.equal(posts(sent, "/v1/pieces").length, 0, "nothing is sent before the code");
    assert.doesNotMatch(await page.innerText("main"), /is kept\.(?! Until)|Kept/, "nothing claims it is kept");
    await page.fill("#ga-signin-code", mailed(s.env)); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__kept);
    assert.match(await page.textContent("#ga-keep-status"), /Signed in\. Your piece is kept\./);
    assert.equal(posts(sent, "/v1/pieces").length, 1);
    assert.equal(s.env.CONSUMER_DB.q("SELECT COUNT(*) n FROM pieces WHERE status = 'kept'")[0].n, 1);
    assert.ok(!page.url().includes("visitor") && !sent.some((r) => r.path.includes("visitor")), "the address is in no URL");
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage })), /visitor@/, "nor stored in the browser");
    await ctx.close();
  });

  test(`${name}: the guest session fails although there is a bot check: try again or sign in, ticks kept, and a retry goes on`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx } = await open(l.browser, s, { turnstile: true, faults: { "POST /v1/session/guest": [403, { error: "turnstile_failed" }] } });
    await mount(page);
    await pressKeep(page);
    const v = await failed(page);
    assert.match(v.text, /Keep it again, or sign in/);
    assert.doesNotMatch(v.text, BLAME);
    assert.deepEqual([v.retry, v.signIn, v.main, v.ticks], [true, true, ["ga-keep-retry"], [true, true, true]]);
    await page.click("#ga-keep-retry");
    await codeStep(page);
    await ctx.close();
  });

  test(`${name}: a guest: what is stored and never sent is listed, and Keep waits for an address`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx, sent } = await open(l.browser, s, { turnstile: true });
    await mount(page);
    await page.waitForSelector("[data-keep-consent-age]");
    await page.evaluate(() => window.__set("own"));
    const stored = await page.innerText("[data-keep-stored]");
    for (const words of [/preview image/, /How far into the drawing/, /Four labels/, /email address/, /The readings themselves/, /date or time of the window/]) assert.match(stored, words);
    for (const b of await page.$$("[data-keep-consent] input[type=checkbox]")) await b.check();
    assert.deepEqual([await disabled(page), await why(page)], [true, "Enter your email address to continue."]);
    await page.fill("[data-keep-email]", "visitor@"); assert.equal(await disabled(page), true);
    await page.fill("[data-keep-email]", ADDRESS);
    assert.equal(await disabled(page), false);
    assert.match(await why(page), /we email you a 6-digit code/);
    assert.equal(sent.filter((r) => r.method === "POST").length, 0, "nothing is sent before Keep");
    await ctx.close();
  });

  test(`${name}: "Back to the piece" from the code: the form is back, says that the piece is not kept, and nothing was sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx, sent } = await open(l.browser, s, { turnstile: true });
    await mount(page);
    await pressKeep(page);
    await codeStep(page);
    await page.click("[data-signin-cancel]");
    await page.waitForSelector("[data-keep-form]:not([hidden])");
    assert.match(await page.textContent("[data-keep-note]"), /not kept yet/);
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-keep-own")), true, "focus on Keep");
    assert.deepEqual(await page.$$eval("[data-keep-note], [data-keep-own]", (e) => e.map((x) => { const r = x.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })), [true, true], "with the sentence on screen beside it");
    await page.waitForFunction(() => /not kept yet/.test(document.getElementById("ga-status").textContent));
    assert.equal(posts(sent, "/v1/pieces").length, 0);
    assert.equal(await page.locator("[data-keep]").count(), 0, "no progress is shown");
    await ctx.close();
  });

  test(`${name}: the code goes out: said while it is sent, with no second form; a second Verify changes nothing`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx, sent } = await open(l.browser, s, { turnstile: true });
    const wait = [1500, 0, 1200]; // the start, the first verify, and any second one
    await ctx.route(/\/v1\/auth\/email\//, async (r) => { if (r.request().method() === "POST") await new Promise((f) => setTimeout(f, wait.shift())); await r.fallback(); });
    await mount(page);
    await pressKeep(page);
    await page.waitForSelector("[data-signin-sending]");
    assert.equal(await page.textContent("[data-signin-sending]"), `Sending a code to ${ADDRESS}…`);
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-signin-sending")), true);
    assert.equal(await page.locator("#ga-signin-email").count(), 0);
    await codeStep(page);
    await page.fill("#ga-signin-code", mailed(s.env));
    await page.evaluate(() => { const f = document.querySelector("[data-keep-code] form"); f.requestSubmit(); f.requestSubmit(); });
    await page.waitForFunction(() => window.__kept);
    await page.waitForTimeout(1500);
    assert.equal(posts(sent, "/v1/auth/email/verify").length, 1);
    assert.equal(await page.locator("#ga-signin-code").count(), 0, "no code form beside a kept piece");
    await ctx.close();
  });

  test(`${name}: the bot check's script cannot load while the code is asked for: said so, and the address can be sent again`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx } = await open(l.browser, s, { turnstile: true });
    await mount(page);
    await page.evaluate(() => window.__ensureGuest());
    await ctx.route("https://challenges.cloudflare.com/**", (r) => r.abort());
    await page.evaluate(() => { delete document.body.dataset.gaTurnstileMock; document.body.dataset.gaTurnstileSitekey = "synthetic"; });
    await ctx.route(/\/v1\/auth\/email\/start/, (r) => (r.request().method() === "POST" ? r.fulfill({ status: 403, headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "content-type": "application/json" }, body: '{"error":"turnstile_failed"}' }) : r.fallback()));
    await pressKeep(page);
    await page.waitForSelector("#ga-signin-email-err");
    assert.match(await page.textContent("#ga-signin-email-err"), /could not be sent/);
    assert.equal(await page.inputValue("#ga-signin-email"), ADDRESS);
    await ctx.close();
  });

  for (const [what, fault] of [["no answer", "drop"], ["a server error", [500, { error: "internal" }]]]) {
    test(`${name}: the code cannot be checked (${what}): the code is not called wrong, the digits stay, and the next try keeps the piece`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = await visitor();
      const { page, ctx } = await open(l.browser, s, { turnstile: true, faults: { "POST /v1/auth/email/verify": fault } });
      await mount(page);
      await pressKeep(page);
      await codeStep(page);
      await page.fill("#ga-signin-code", mailed(s.env)); await page.keyboard.press("Enter");
      await page.waitForSelector("#ga-signin-code-sent");
      assert.match(await page.textContent("#ga-signin-code-sent"), /could not check the code just now/);
      assert.doesNotMatch(await page.textContent("[data-keep-code]"), /not right/);
      assert.deepEqual(await page.$eval("#ga-signin-code", (i) => [i.value.length, document.activeElement === i]), [6, true]);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.__kept);
      await ctx.close();
    });
  }

  test(`${name}: a new code: the countdown is not a live region, the end of it is said once, and the pressed button keeps the focus while it is sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx } = await open(l.browser, s, { turnstile: true });
    await page.clock.install();
    await mount(page);
    await pressKeep(page);
    await codeStep(page);
    const live = () => page.$$eval("[data-keep-code] :is([role=status], [aria-live])", (e) => e.map((x) => x.textContent).join(""));
    assert.match(await page.textContent("[data-keep-code]"), /You can ask for a new code in \d+ s\./);
    assert.equal(await live(), "");
    await page.clock.runFor(61_000);
    assert.equal(await live(), "You can ask for a new code now.");
    let go; const held = new Promise((f) => { go = f; });
    await ctx.route(/\/v1\/auth\/email\/start/, async (r) => { if (r.request().method() === "POST") await held; await r.fallback(); });
    await page.focus('button:has-text("Send a new code")'); await page.keyboard.press("Enter");
    assert.equal(await live(), "Sending a new code…");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Send a new code");
    go();
    await page.waitForSelector("#ga-signin-code-sent");
    await ctx.close();
  });

  test(`${name}: a capture chosen while the code is open does not change what is kept`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const { page, ctx, sent } = await open(l.browser, s, { turnstile: true });
    await mount(page);
    await pressKeep(page);
    await codeStep(page);
    await page.evaluate(() => window.__set("example"));
    await page.fill("#ga-signin-code", mailed(s.env)); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__kept);
    assert.deepEqual(posts(sent, "/v1/pieces").map((r) => JSON.parse(r.body).provenance.source_class), ["import"]);
    await ctx.close();
  });

  for (const [what, fault, words] of [
    ["the connection drops", "drop", /connection dropped/],
    ["the server fails", [500, { error: "internal" }], /could not record your consent/],
    ["the session has just ended", [401, { error: "session_expired" }], /sign-in has ended/],
  ]) {
    test(`${name}: consent cannot be recorded (${what}): the real cause, ticks kept, and the next try keeps the piece`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = await member({ consent: false });
      const { page, ctx } = await open(l.browser, s, { faults: { "POST /v1/consents": fault } });
      await mount(page);
      await pressKeep(page);
      const v = await failed(page);
      assert.match(v.text, words);
      assert.doesNotMatch(v.text, BLAME);
      assert.deepEqual([v.steps[0], v.ticks], ["not done", [true, true, true]]);
      assert.equal(await page.textContent("#ga-keep-h"), "The piece was not kept.", "no piece was sent, so there is no doubt");
      await page.click("[data-keep-own]");
      await page.waitForFunction(() => window.__kept);
      assert.equal(s.pieces().length, 1);
      await ctx.close();
    });
  }

  test(`${name}: the consent wording changed after the page loaded: said so, the new text is shown unticked`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: false });
    const { page, ctx } = await open(l.browser, s, { faults: { "POST /v1/consents": [409, { error: "stale_consent_text" }] } });
    await mount(page);
    await pressKeep(page);
    const v = await failed(page);
    assert.match(v.text, /wording changed/);
    assert.deepEqual(v.ticks, [false, false, false]);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.keepConsentPurpose), "keep_recipe");
    await pressKeep(page);
    await page.waitForFunction(() => window.__kept);
    await ctx.close();
  });

  test(`${name}: the consent text cannot be loaded: said so, the visitor is not blamed; a retry shows the boxes`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: false });
    const { page, ctx, faults } = await open(l.browser, s, { faults: { "GET /v1/consents/texts": [500, { error: "internal" }] } });
    await mount(page);
    await page.waitForSelector("[data-keep-consent-error]");
    faults["GET /v1/consents/texts"] = [500, { error: "internal" }];
    await page.evaluate(() => window.__set("own"));
    await page.click("[data-keep-own]");
    const v = await failed(page);
    assert.match(v.text, /consent text could not be loaded/);
    assert.doesNotMatch(v.text, BLAME);
    assert.equal(v.retry, true);
    await page.click("#ga-keep-retry");
    await page.waitForSelector("[data-keep-consent-age]");
    await pressKeep(page);
    await page.waitForFunction(() => window.__kept);
    await ctx.close();
  });

  for (const script of [true, false]) {
    test(`${name}: the bot check never answers (${script ? "no callback" : "its script hangs"}): Keep stops waiting, says so, and a retry starts a new check`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = await visitor();
      const o = await open(l.browser, s), { page, ctx } = o;
      await botCheck(o, { script });
      await mount(page);
      await pressKeep(page);
      if (script) await page.waitForFunction(() => window.__widgets?.length === 1);
      else await page.waitForSelector('script[src*="challenges.cloudflare.com"]', { state: "attached" });
      await page.clock.fastForward(21_000);
      const v = await failed(page);
      assert.match(v.text, /Keep it again, or sign in/);
      assert.deepEqual([v.retry, v.signIn, v.ticks, await disabled(page)], [true, true, [true, true, true], false]);
      if (script) {
        assert.equal(await page.evaluate(() => window.__widgets[0].el.isConnected), false, "the old check is gone");
        await page.click("#ga-keep-retry");
        await page.waitForFunction(() => window.__widgets.length === 2);
        await page.evaluate(() => window.__widgets[1].o.callback("mock-pass"));
        await codeStep(page);
      }
      await ctx.close();
    });
  }

  test(`${name}: a bot check left open by a draft save does not hold Keep up: Keep shows its own, next to the button, and gives the visitor time to answer it`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await visitor();
    const o = await open(l.browser, s), { page, ctx } = o;
    await botCheck(o);
    await mount(page);
    await page.evaluate(() => { window.__draft = window.__ensureGuest(); });
    await page.waitForFunction(() => window.__widgets?.length === 1);
    await pressKeep(page);
    await page.waitForFunction(() => window.__widgets.length === 2, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__draft), null);
    assert.deepEqual(await page.evaluate(() => window.__widgets.map((w) => !!w.el.closest("[data-keep-step]"))), [false, true]);
    assert.equal(await page.evaluate(() => window.__widgets[0].el.isConnected), false);
    await page.evaluate(() => window.__widgets[1].o["before-interactive-callback"]());
    await page.clock.fastForward(60_000);
    assert.equal(await page.getAttribute("[data-keep]", "data-keep"), "saving");
    await page.evaluate(() => window.__widgets[1].o.callback("mock-pass"));
    await codeStep(page);
    assert.equal(s.env.CONSUMER_DB.count("accounts"), 2, "one guest (the other row is the seeded member)");
    await ctx.close();
  });

  test(`${name}: "Keep it again" and the wording changed: the boxes are unticked, and Keep is off with its reason`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: false });
    const { page, ctx, faults } = await open(l.browser, s, { faults: { "POST /v1/consents": [500, { error: "internal" }] } });
    await mount(page);
    await pressKeep(page);
    await failed(page);
    faults["POST /v1/consents"] = [409, { error: "stale_consent_text" }];
    await page.click("#ga-keep-retry");
    await page.waitForFunction(() => /wording changed/.test(document.getElementById("ga-keep-status").textContent));
    assert.deepEqual((await failed(page)).ticks, [false, false, false]);
    assert.equal(await disabled(page), true);
    assert.match(await why(page), /Tick both boxes/);
    await ctx.close();
  });

  test(`${name}: "Keep it again" and the consent was withdrawn meanwhile: the prompt comes back unticked, with focus on it`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: false });
    const { page, ctx, faults } = await open(l.browser, s, { faults: { "POST /v1/pieces": [500, { error: "internal" }] } });
    await mount(page);
    await pressKeep(page);
    await failed(page);
    const call = caller(worker, s.env);
    const given = (await call("GET", "/v1/consents", { cookie: s.cookie, origin: null })).json.consents.filter((c) => c.state === "given");
    for (const c of given) assert.equal((await call("POST", `/v1/consents/${c.id}/withdraw`, { cookie: s.cookie })).status, 200);
    await page.click("#ga-keep-retry");
    await page.waitForFunction(() => /Tick the box/.test(document.getElementById("ga-keep-status").textContent));
    assert.deepEqual((await failed(page)).ticks, [false, false, false]);
    assert.equal(await disabled(page), true);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.keepConsentPurpose), "keep_recipe");
    await pressKeep(page);
    await page.waitForFunction(() => window.__kept);
    await ctx.close();
  });

  test(`${name}: "Keep it again" and Keep pressed together: one keep runs`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: false });
    const { page, ctx, sent } = await open(l.browser, s, { faults: { "POST /v1/consents": [500, { error: "internal" }] } });
    await mount(page);
    await pressKeep(page);
    await failed(page);
    await page.evaluate(() => { document.getElementById("ga-keep-retry").click(); document.querySelector("[data-keep-own]").click(); });
    await page.waitForFunction(() => window.__kept);
    await page.waitForTimeout(500);
    assert.equal(posts(sent, "/v1/consents").length, 3, "the failed one, then one per purpose");
    assert.equal(posts(sent, "/v1/pieces").length, 1);
    await ctx.close();
  });
}
