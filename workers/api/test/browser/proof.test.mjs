// REL-308 (#54) /pieces/proof/ against the REAL worker (in-process: D1 and
// R2 shims, mock master renderer, real consent and owner checks). Only
// S07's GET /v1/catalog is a fixture (REL-401 #36 is not on this branch).
// Run with `npm run test:browser`.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { loadWorker, makeCtx, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { R2Shim } from "../helpers/r2.mjs";
import { makePng } from "../fixtures/consumer-png.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const pw = await loadPlaywright();
const worker = await loadWorker();
const Ex = (await import(join(api, "test/helpers/app.mjs"))).loadModule;
const examples = await Ex("client/engine/examples.ts", "proof-page-examples");
const bundle = (await build({ entryPoints: [join(api, "client", "proof.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-pieces.css", "assets/css/ga-proof.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const body = readFileSync(join(site, "pieces/proof/index.html"), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/, "");
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Make a print</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body><div id="ga-status" role="status" aria-live="polite"></div><div id="ga-alert" role="alert"></div>${body}<script>${bundle}</script></body></html>`;
const VARIANTS = readFileSync(join(api, "test/fixtures/masters/variants.sql"), "utf8");
const CATALOG = {
  version: "fixture", currency: "EUR", shippable_countries: ["IE"], destination: null,
  products: [{ id: "prod_giclee", slug: "giclee", name: "Giclée print", description: "", variants: [
    { id: "var_test_small", sku: "GA-T", name: "Giclée print · 30 × 40 cm", paper: "Cotton rag, matte", aspect: "3:4", price: { amount_minor: 8900, currency: "EUR", tax_included: true }, size_label: null, available: true, sheet_mm: { w: 300, h: 400 }, safe_inset_mm: 5 },
  ] }],
};

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });

async function setup({ sample = false, proofs = "1" } = {}) {
  const env = makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40),
    CONSUMER_KEEP_ENABLED: "1", MASTER_RENDER_MOCK: "1", PROOFS_ENABLED: proofs,
  });
  env.CONSUMER_DB.raw.exec(VARIANTS);
  const acct = seedMember(env.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const { cookie } = seedSession(env.CONSUMER_DB, acct);
  const ctx = makeCtx();
  const call = async (method, path, b, headers = {}) => {
    const res = await worker.fetch(new Request(API + path, { method, headers: { Origin: ORIGIN, Cookie: cookie, ...(b ? { "content-type": "application/json" } : {}), ...headers }, body: b ? JSON.stringify(b) : undefined }), env, ctx);
    await ctx.flush();
    return res;
  };
  const t = await (await call("GET", "/v1/consents/texts?locale=en")).json();
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const text = t.texts.find((x) => x.purpose === purpose);
    await call("POST", "/v1/consents", { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" });
  }
  const r = sample ? examples.EXAMPLES[0].recipe : syntheticRecipe(3);
  const kept = await call("POST", "/v1/pieces", {
    schema_version: 1, engine_version: "1.0.0", style_id: sample ? examples.EXAMPLES[0].painter : "flow", capture_t_ms: 12000,
    recipe: { points_q16: r.points.map((p) => Math.round(p * 65535)) },
    provenance: { source_class: "import", signal_kind: sample ? "other" : "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
    preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
  }, { "Idempotency-Key": randomUUID() });
  assert.equal(kept.status, 201, await kept.clone().text());
  const piece = (await kept.json()).piece;
  return { env, cookie, ctx, piece };
}

async function open(browser, s, { viewport = { width: 1440, height: 1000 }, hasTouch = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch });
  await ctx.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => {
      for (const id of ["ga-status", "ga-alert"]) { const t = document.getElementById(id)?.textContent; if (t && window.__said.at(-1) !== t) window.__said.push(t); }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await ctx.route(ORIGIN + "/**", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request();
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, PUT" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    const u = new URL(req.url());
    if (u.pathname === "/v1/catalog") return r.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ ...CATALOG, ...s.catalog }) });
    // `s.hook(path)` may hold a request (a promise) or drop it ("abort"), for the image-loading states
    const h = s.hook?.(u.pathname);
    if (h === "abort") return r.abort("connectionreset");
    if (h) await h;
    const res = await worker.fetch(new Request(req.url(), { method: req.method(), headers: { Origin: ORIGIN, Cookie: s.cookie, "content-type": "application/json" }, body: req.postData() ?? undefined }), s.env, s.ctx);
    await s.ctx.flush();
    const headers = Object.fromEntries(res.headers);
    r.fulfill({ status: res.status, headers: { ...headers, ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  await page.goto(`${ORIGIN}/pieces/proof/?id=${s.piece.id}`);
  return { page, ctx };
}
const active = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const name of BROWSERS) {
  test(`${name}: keyboard only: option → placement → proof queued → ready → approve; a later change needs a new proof`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await setup();
    const { page, ctx } = await open(l.browser, s);
    await page.waitForSelector('[data-screen="option"]:not([hidden])');
    assert.equal(await active(page), "ga-option-heading");
    assert.match(await page.textContent("#ga-option-list"), /€89\.00/);
    await page.focus("#ga-option-next"); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-place-heading");

    // placement with keys; the readout changes
    const before = await page.textContent("#ga-place-readout");
    await page.focus('[data-scale="1"]');
    for (let i = 0; i < 10; i++) await page.keyboard.press("+");
    await page.keyboard.press("Shift+ArrowLeft");
    const after1 = await page.textContent("#ga-place-readout");
    assert.notEqual(after1, before);
    assert.match(after1, /The artwork is 110\.0% of the sheet/);
    assert.equal(await active(page), "Larger", "focus stays on the control");

    await page.focus("#ga-place-next"); await page.keyboard.press("Enter");
    await page.waitForSelector('[data-proof-view~="ready"]:not([hidden]) #ga-proof-art img', { timeout: 15000 });
    const said = await page.evaluate(() => window.__said);
    // safe line drawn from the catalogue variant (5 mm on 300 x 400 mm)
    const safe = await page.$eval("#ga-proof-safe", (e) => ({ hidden: e.hidden, left: e.style.left, top: e.style.top }));
    assert.equal(safe.hidden, false);
    assert.ok(Math.abs(parseFloat(safe.left) - 5 / 3) < 0.01 && Math.abs(parseFloat(safe.top) - 1.25) < 0.01, JSON.stringify(safe));
    assert.ok(said.includes("Proof queued."), said.join(" | "));
    assert.ok(said.includes("Proof 1 is ready."), said.join(" | "));

    // approve without the tick moves focus to the checkbox
    await page.focus("#ga-proof-approve"); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-proof-ack");
    assert.equal(await page.getAttribute("#ga-proof-continue", "aria-disabled"), "true");
    await page.keyboard.press("Space");
    await page.focus("#ga-proof-approve"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__said.includes("Proof 1 approved."));
    // the page names its checkout once /checkout/ ships (#57); until then an approved proof says ordering opens soon
    const checkout = await page.getAttribute("#ga-proof-continue", "data-checkout");
    if (checkout) {
      assert.equal(await page.getAttribute("#ga-proof-continue", "aria-disabled"), "false");
      assert.match(await page.getAttribute("#ga-proof-continue", "href"), new RegExp(`^${checkout}\\?proof=`));
    } else {
      assert.equal(await page.getAttribute("#ga-proof-continue", "aria-disabled"), "true");
      assert.equal(await page.textContent("#ga-proof-continue-reason"), "Ordering a print opens soon. Your approved proof is kept for it.");
    }
    const row1 = s.env.CONSUMER_DB.raw.prepare("SELECT * FROM proofs").get();
    assert.ok(row1.approved_at);
    assert.deepEqual(JSON.parse(row1.crop_json), { scale: 1100, x: 70, y: 50 });

    // change the placement: needs a new proof, continue disabled with its reason beside it
    await page.focus("#ga-proof-change"); await page.keyboard.press("Enter");
    assert.equal(await active(page), "ga-place-heading");
    assert.equal(await page.isHidden("#ga-place-changed"), true, "same placement: no notice yet");
    await page.focus('[data-move="1,0"]'); await page.keyboard.press("ArrowRight");
    assert.match(await page.textContent("#ga-place-changed"), /not the placement in Proof 1/);
    await page.focus("#ga-place-next"); await page.keyboard.press("Enter");
    await page.waitForSelector('[data-proof-view="changed"]:not([hidden])');
    assert.match(await page.textContent("#ga-proof-changed-msg"), /Needs a new proof/);
    assert.equal(await page.getAttribute("#ga-proof-continue", "aria-disabled"), "true");
    assert.match(await page.textContent("#ga-proof-continue-reason"), /Needs a new proof: this is not the placement in Proof 1/);
    await page.focus("#ga-proof-rerender"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__said.includes("Proof 2 is ready."), null, { timeout: 15000 });
    const rows = s.env.CONSUMER_DB.raw.prepare("SELECT * FROM proofs ORDER BY version").all();
    assert.deepEqual(rows.map((r) => [r.version, r.approved_at === null]), [[1, false], [2, true]]);
    assert.deepEqual(rows[0], row1, "proof 1 unchanged");
    // the tick was about Proof 1: a new proof asks again
    await page.waitForSelector('#ga-proof-art[data-image="shown"] img');
    assert.equal(await page.isChecked("#ga-proof-ack"), false);
    assert.equal(await page.getAttribute("#ga-proof-approve", "aria-disabled"), "true");
    assert.match(await page.textContent("#ga-proof-approve-reason"), /I have checked the crop and edges/);
    // reload restores the working placement and the last proof from sessionStorage
    await page.reload();
    await page.waitForSelector('[data-proof-view~="ready"]:not([hidden]) #ga-proof-art img', { timeout: 15000 });
    assert.equal(await page.textContent("#ga-proof-title"), "Proof 2");
    await ctx.close();
  });

  for (const [w, h] of [[390, 844], [320, 640]]) {
    test(`${name}: ${w} px with touch: no sideways scroll on option, placement and proof`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = await setup();
      const { page, ctx } = await open(l.browser, s, { viewport: { width: w, height: h }, hasTouch: true });
      await page.waitForSelector('[data-screen="option"]:not([hidden])');
      assert.ok(await noSideScroll(page), "option");
      await page.tap("#ga-option-next");
      for (let i = 0; i < 5; i++) await page.tap('[data-scale="1"]');
      assert.ok(await noSideScroll(page), "placement");
      const small = await page.$$eval("#ga-place-controls button", (bs) => bs.filter((b) => { const r = b.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).map((b) => b.textContent));
      assert.deepEqual(small, []);
      await page.tap("#ga-place-next");
      await page.waitForSelector('[data-proof-view~="ready"]:not([hidden]) #ga-proof-art img', { timeout: 15000 });
      assert.ok(await noSideScroll(page), "proof");
      await ctx.close();
    });
  }

  test(`${name}: a sample piece is refused; with proofs closed the page says not open yet`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const a = await setup({ sample: true });
    const one = await open(l.browser, a);
    await one.page.waitForSelector('[data-screen="sample"]:not([hidden])');
    await one.ctx.close();
    const b = await setup({ proofs: "0" });
    const two = await open(l.browser, b);
    await two.page.waitForSelector('[data-screen="option"]:not([hidden])');
    await two.page.click("#ga-option-next");
    await two.page.click("#ga-place-next");
    await two.page.waitForSelector('[data-screen="closed"]:not([hidden])');
    assert.equal(b.env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) AS n FROM proofs").get().n, 0);
    await two.ctx.close();
  });
}

// #54: the proof image's loading and failure states, the print size shown, and focus after approval.
for (const name of BROWSERS) {
  test(`${name}: proof image: loading text until it arrives; a failed load says so and loads again in place; the print file matches the variant; focus moves to Continue after approval`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await setup();
    let release, seen = 0;
    const held = new Promise((ok) => { release = ok; });
    s.hook = (path) => {
      if (!/\/preview$/.test(path) || path.startsWith(`/v1/pieces/${s.piece.id}/preview`)) return null;
      seen++;
      return seen === 1 ? held : seen === 2 ? "abort" : s.later?.() ?? null;
    };
    const { page, ctx } = await open(l.browser, s, { viewport: { width: 390, height: 844 }, hasTouch: true });
    await page.waitForSelector('[data-screen="option"]:not([hidden])');
    await page.focus("#ga-option-next"); await page.keyboard.press("Enter");
    await page.focus("#ga-place-next"); await page.keyboard.press("Enter");
    // ready, image held: the loading text is shown and the box is busy
    await page.waitForSelector('#ga-proof-art[data-image="loading"]', { timeout: 15000 });
    assert.equal((await page.textContent("#ga-proof-art")).trim(), "Loading the proof image…");
    assert.equal(await page.getAttribute("#ga-proof-art", "aria-busy"), "true");
    // Approve waits for the image, ticked or not, and says why
    const approvals = () => s.env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) AS n FROM proofs WHERE approved_at IS NOT NULL").get().n;
    const approve = () => page.$eval("#ga-proof-approve", (b) => [b.getAttribute("aria-disabled"), document.getElementById(b.getAttribute("aria-describedby")).textContent]);
    await page.focus("#ga-proof-ack"); await page.keyboard.press("Space");
    assert.deepEqual(await approve(), ["true", "Wait until the proof image is shown."]);
    await page.focus("#ga-proof-approve"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__said.includes("Wait until the proof image is shown."));
    assert.equal(approvals(), 0);
    release();
    await page.waitForSelector('#ga-proof-art[data-image="shown"] img');
    assert.equal(await page.getAttribute("#ga-proof-art", "aria-busy"), null);
    assert.deepEqual(await approve(), ["false", ""], "the tick was kept; the image was all it waited for");
    // the print file and the image are the chosen variant's size and shape (var_test_small: 360 × 480, 3:4)
    const v = s.env.CONSUMER_DB.raw.prepare("SELECT * FROM variants WHERE id = 'var_test_small'").get();
    const facts = await page.$$eval("#ga-proof-facts dt", (d) => Object.fromEntries(d.map((x) => [x.textContent, x.nextElementSibling.textContent])));
    const row = s.env.CONSUMER_DB.raw.prepare("SELECT m.width_px, m.height_px FROM proofs p JOIN master_renders m ON m.id = p.master_id").get();
    assert.equal(facts["Print file"], `${row.width_px} × ${row.height_px} px`);
    assert.ok(JSON.stringify(v).includes(String(row.width_px)) && JSON.stringify(v).includes(String(row.height_px)), "the master's size is the variant's setting");
    const img = await page.$eval("#ga-proof-art img", (i) => [i.naturalWidth, i.naturalHeight]);
    assert.equal(img[0] * 4, img[1] * 3, "the shown image is 3:4 like the variant");
    // a second draw fails: the message, an alert, and a button that loads it again in place
    await page.evaluate(() => { const a = document.getElementById("ga-proof-art"); delete a.dataset.proofId; });
    await page.focus("#ga-proof-change"); await page.keyboard.press("Enter");
    await page.focus("#ga-place-next"); await page.keyboard.press("Enter");
    await page.waitForSelector('#ga-proof-art[data-image="failed"]');
    assert.match(await page.textContent("#ga-proof-art"), /The proof image could not be loaded\. Your proof is not changed\./);
    await page.waitForFunction(() => window.__said.includes("The proof image could not be loaded."));
    assert.deepEqual(await approve(), ["true", "Load the proof image first."]);
    await page.focus("#ga-proof-approve"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__said.includes("Load the proof image first."));
    assert.equal(await active(page), "ga-proof-art-retry", "focus goes to what it waits for");
    assert.equal(approvals(), 0);
    await page.keyboard.press("Enter");
    await page.waitForSelector('#ga-proof-art[data-image="shown"] img');
    assert.equal(await active(page), "ga-proof-heading", "focus lands on the heading, not on the removed button");
    assert.equal(seen, 3);
    // approve by keyboard (ticked above): focus moves to Continue
    await page.focus("#ga-proof-approve"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__said.includes("Proof 1 approved."));
    assert.equal(await active(page), "ga-proof-continue");
    assert.ok(await noSideScroll(page));
    // #89: no cart until the owner opens it; then the approved print can be added from here
    assert.equal(await page.isVisible("#ga-proof-cart"), false);
    s.catalog = { cart: true };
    s.env.CART_ENABLED = "1";
    s.env.CONSUMER_DB.raw.exec("INSERT INTO variant_regions (variant_id, region, supplier, supplier_sku, size_label, available) VALUES ('var_test_small', 'EU', 'mock', 'SYN-T', '30 × 40 cm', 1)");
    await page.reload();
    await page.waitForSelector("#ga-proof-cart:not([hidden])");
    await page.focus("#ga-proof-cart"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__said.includes("The print is in your cart."));
    assert.equal(await page.getAttribute("#ga-proof-cart-done a", "href"), "/cart/");
    assert.equal(s.env.CONSUMER_DB.raw.prepare("SELECT quantity AS n FROM cart_items").get().n, 1);
    assert.ok(await noSideScroll(page));
    // reload with the image held: an approved proof is approved, with no Approve button meanwhile
    let free;
    s.later = () => new Promise((ok) => { free = ok; });
    await page.reload();
    await page.waitForSelector('#ga-proof-art[data-image="loading"]');
    assert.equal(await page.isHidden("#ga-proof-approve"), true);
    assert.equal(await page.textContent("#ga-proof-approved"), "Proof 1 is approved and fixed.");
    free();
    await page.waitForSelector('#ga-proof-art[data-image="shown"] img');
    await ctx.close();
  });

  test(`${name}: a proof image that arrives but is not a picture counts as not loaded, and Approve keeps waiting`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await setup();
    const { page, ctx } = await open(l.browser, s);
    await ctx.route(/\/proofs\/[^/]+\/preview$/, (r) => r.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: "not a picture" }));
    await page.click("#ga-option-next");
    await page.click("#ga-place-next");
    await page.waitForSelector('#ga-proof-art[data-image="failed"]', { timeout: 15000 });
    await page.check("#ga-proof-ack");
    assert.equal(await page.getAttribute("#ga-proof-approve", "aria-disabled"), "true");
    assert.equal(await page.textContent("#ga-proof-approve-reason"), "Load the proof image first.");
    await ctx.close();
  });
}
