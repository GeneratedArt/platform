// Slice A bought with the keyboard only (REL-608a #69), Chromium at 1440x900
// under prefers-reduced-motion: reduce, on the built _site against the local
// Worker from workers/api/scripts/slice_a_local.sh.
//
//   import -> window -> style -> capture -> consent -> Keep -> piece -> proof
//   -> approve -> delivery details -> price -> payment -> return -> paid
//
// No pointer and no script moves the page on: every control is reached with
// Tab (arrow keys inside a radio group) and used with Enter, Space or typing,
// so a control that cannot be reached or worked from the keyboard fails here.
// After each step the focus must be on that step's heading. Two steps differ by
// design: approving a proof moves to "Continue to delivery", and the return page
// moves to the notice that holds its result. At capture the still frame must be
// a finished drawing that does not change by itself. The two waits for a server
// (the proof, the bank) and the system's file dialog are the test's.
//
//   SLICE_A_STATE=<dir from slice_a_local.sh, seeded with >= 18 accounts>
//   node --test --test-concurrency=1 e2e/slice-a/keyboard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serveSite, ROOT } from "../lib/harness.mjs";
import { engineUnavailable, launchEngine } from "./projects.mjs";
import { record } from "./evidence.mjs";

const STATE = process.env.SLICE_A_STATE || "";
const API = `http://127.0.0.1:${process.env.SLICE_A_PORT || 8787}`; // ga/api-base.html: localhost -> :8787
const ALLOWED_ORIGIN = "http://localhost:5000"; // ALLOWED_ORIGINS in scripts/ci_dev_vars.sh
const PAY_HOST = "pay.example.test"; // FakePayments session URL
const ACCOUNT = Number(process.env.SLICE_A_KEYBOARD_ACCOUNT || 17); // 0-10: commerce.test.mjs, 11-16: buyer.test.mjs
const SPEC = "slice-a/keyboard (local Worker, reduced motion)";
const PROJECT = "chromium-1440-keyboard";
const FIXTURE = join(ROOT, "workers/api/test/fixtures/leak/sentinel_import.csv");
const SHIP = { name: "Test Buyer", line1: "Musterweg 1", postal_code: "10115", city: "Berlin" };

function unavailable() {
  if (!STATE) return "SLICE_A_STATE not set (run workers/api/scripts/slice_a_local.sh)";
  for (const f of ["seed.json", "hooks.key"]) if (!existsSync(join(STATE, f))) return `${f} missing in SLICE_A_STATE`;
  if (!existsSync(join(ROOT, "_site/checkout/index.html"))) return "_site has no /checkout/ (bundle exec jekyll build)";
  return engineUnavailable("chromium");
}
const why = unavailable();
const acct = why ? null : JSON.parse(readFileSync(join(STATE, "seed.json"), "utf8")).accounts[ACCOUNT];
const skip = why ?? (acct ? null : `seed has no account ${ACCOUNT} (slice_a_local.sh STATE 18)`);
const KEY = why ? "" : readFileSync(join(STATE, "hooks.key"), "utf8").trim();

async function payment(orderId, outcome) {
  const r = await fetch(`${API}/v1/internal/test/payment/complete`, {
    method: "POST",
    headers: { "x-test-key": KEY, origin: ALLOWED_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ order_id: orderId, outcome }),
  });
  assert.equal(r.status, 200, `payment ${outcome}`);
}

const CORS = (origin) => ({
  "access-control-allow-origin": origin,
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": "content-type, idempotency-key",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
});

/** The page's keyboard, and nothing else. */
function keyboard(page) {
  const active = () => page.evaluate(() => {
    const e = document.activeElement;
    if (!e || e === document.body) return { tag: "body", text: "" };
    const r = e.getBoundingClientRect();
    return { tag: e.tagName.toLowerCase(), id: e.id, text: (e.getAttribute("aria-label") || e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80), w: r.width, h: r.height };
  });
  const press = (k) => page.keyboard.press(k);
  return {
    active,
    press,
    /** Tab forward until `selector` has the focus. */
    async tabTo(selector, max = 80) {
      const passed = [];
      for (let i = 0; i < max; i++) {
        await press("Tab");
        if (await page.evaluate((s) => !!document.activeElement?.matches(s), selector)) {
          const a = await active();
          assert.ok(a.w > 0 && a.h > 0, `${selector} has the focus but no size`);
          return;
        }
        const a = await active();
        passed.push(a.id || a.text.slice(0, 24) || a.tag);
      }
      assert.fail(`${selector} is not reachable with Tab; passed ${passed.slice(0, 40).join(" | ")}`);
    },
    /** The focus is on `selector`, the element that names the step, and it shows `text`. */
    async onStep(step, selector, text) {
      const at = () => page.evaluate((s) => {
        const e = document.activeElement;
        const name = e?.getAttribute("aria-labelledby") ? document.getElementById(e.getAttribute("aria-labelledby"))?.textContent : e?.textContent;
        return { ok: !!e?.matches(s), text: (name ?? "").replace(/\s+/g, " ").trim() };
      }, selector).catch(() => ({ ok: false, text: "" })); // between two pages
      for (const until = Date.now() + 30000; Date.now() < until; await page.waitForTimeout(50)) {
        const a = await at();
        if (a.ok && text.test(a.text)) return;
      }
      const a = await active();
      assert.fail(`${step}: the focus is on <${a.tag}> "${a.text}", not on ${selector} with ${text}`);
    },
  };
}

let site;
test.before(async () => { if (!skip) site = await serveSite(); });
test.after(async () => { await site?.close(); });

test(`${SPEC} · ${PROJECT}`, { skip: skip ?? false, timeout: 180000 }, async () => {
  const t0 = Date.now();
  const notes = [];
  let status = "fail";
  const browser = await launchEngine("chromium");
  try {
    const origin = `http://127.0.0.1:${site.port}`;
    const auth = { origin: ALLOWED_ORIGIN, cookie: acct.cookie };
    // The seed gives the Keep consents; withdraw them so the page has to ask.
    const listed = await (await fetch(`${API}/v1/consents`, { headers: auth })).json();
    for (const c of listed.consents ?? []) {
      if (c.state !== "given" || !["make_artwork", "keep_recipe"].includes(c.purpose)) continue;
      const w = await fetch(`${API}/v1/consents/${encodeURIComponent(c.id)}/withdraw`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" });
      assert.equal(w.status, 200, `withdraw ${c.purpose} before the run`);
    }

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    let orderId = null;
    const apiLog = [];
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin) return route.continue();
      if (url.origin === API) {
        if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS(origin) });
        // Forwarded from Node with the synthetic session, as in buyer.test.mjs.
        const headers = { ...req.headers(), ...auth };
        for (const h of ["host", "content-length", "accept-encoding"]) delete headers[h];
        let res;
        try {
          res = await fetch(req.url(), { method: req.method(), headers, body: req.postDataBuffer() ?? undefined, redirect: "manual" });
        } catch {
          return route.abort("failed").catch(() => {});
        }
        const body = Buffer.from(await res.arrayBuffer());
        apiLog.push(`${req.method()} ${url.pathname} ${res.status}`);
        if (req.method() === "POST" && url.pathname === "/v1/orders" && res.status < 300) orderId = JSON.parse(body.toString()).order?.id ?? orderId;
        const rh = Object.fromEntries([...res.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding"].includes(k)));
        return route.fulfill({ status: res.status, headers: { ...rh, ...CORS(origin) }, body }).catch(() => {});
      }
      if (url.hostname === PAY_HOST) {
        await payment(orderId, "unpaid");
        const back = JSON.stringify(`${origin}/checkout/return/?o=${orderId}`);
        return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><title>Fake hosted payment</title><p>Returning…</p><script>location.replace(${back})</script>` });
      }
      if (url.hostname === "fonts.googleapis.com") return route.fulfill({ status: 200, contentType: "text/css", body: "" });
      return route.fulfill({ status: 404, body: "" });
    });
    // Counts the frames the page asks for; the still capture step asks for none.
    await context.addInitScript(() => {
      window.__gaFrames = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => { window.__gaFrames++; return raf(f); };
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
    const kb = keyboard(page);
    const seen = [];
    const step = async (name, selector, text) => { await kb.onStep(name, selector, text); seen.push(name); };
    const use = async (selector, key = "Enter") => { await kb.tabTo(selector); await kb.press(key); };
    const posts = (path) => apiLog.filter((l) => l.startsWith(`POST ${path} `));

    // 01 import: the file, then its window
    await page.goto(`${origin}/make/`);
    await use('button[data-path="import"]');
    await step("import", "[data-import-heading]", /Import a file/);
    const chooser = page.waitForEvent("filechooser", { timeout: 10000 });
    await use("#gk-import-file");
    await (await chooser).setFiles(FIXTURE); // the system's own file dialog
    await step("window", "[data-picker-heading]", /Choose one window/);
    if (!(await page.locator('[data-picker-host] input[type="radio"]:checked').count())) await use('[data-picker-host] input[type="radio"]', "Space");
    await use("[data-picker-host] .ga-btn--accent");
    // 02 style, 03 capture
    await step("style", "#gk-h2", /Choose a painter/);
    await use('[data-next="3"]');
    await step("capture", "#gk-h3", /until you say so/);
    await page.locator("[data-capture]:not([disabled])").waitFor({ timeout: 60000 });
    // Capture is enabled before the first frame is drawn, by design; the canvas
    // names its painter once the frame is on it.
    await page.locator("[data-gen][data-painter]").waitFor({ timeout: 60000 });

    // Reduced motion: the capture step holds one finished frame.
    const frame = () => page.evaluate(() => {
      const c = document.querySelector("[data-gen]");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const colours = new Set();
      for (let i = 0; i < d.length; i += 64) colours.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      return { image: c.toDataURL(), colours: colours.size };
    });
    const first = await frame();
    const raf = await page.evaluate(() => window.__gaFrames);
    await page.waitForTimeout(1500);
    const later = await frame();
    assert.ok(first.colours > 1, `the still frame is a drawing (${first.colours} colours)`);
    assert.ok(later.image === first.image, "the frame does not change by itself");
    assert.equal(await page.evaluate(() => window.__gaFrames) - raf, 0, "no animation loop runs at the capture step");
    const moving = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").map((a) => a.animationName ?? a.transitionProperty ?? "animation"));
    assert.deepEqual(moving, [], "no CSS animation runs at the capture step");
    notes.push(`still frame: ${first.colours} colours, unchanged for 1.5 s, no animation frame requested`);
    await use("[data-capture]");
    await page.locator(".gk-cap img").waitFor({ timeout: 60000 }); // drawn in short tasks (#96); Keep needs it

    // Keep: consent, then the piece page
    await page.locator("[data-keep-consent-purpose]").first().waitFor({ timeout: 15000 });
    for (const p of await page.locator("[data-keep-consent-purpose]").evaluateAll((els) => els.map((e) => e.getAttribute("data-keep-consent-purpose")))) await use(`[data-keep-consent-purpose="${p}"]`, "Space");
    await use("[data-keep-consent-age]", "Space");
    assert.equal(posts("/v1/pieces").length, 0, "nothing is kept before the Keep key press");
    await use("[data-keep-own]");
    await step("piece", "#ga-piece-heading", /Your piece/);
    assert.equal(posts("/v1/pieces").length, 1, "one Keep request");
    await use("#ga-piece-print");

    // Proof: print, placement, approval
    await step("print", "#ga-option-heading", /One print/);
    await use("#ga-option-next");
    await step("placement", "#ga-place-heading", /Place the artwork/);
    await use("#ga-place-next");
    await step("proof", "#ga-proof-heading", /Your proof is being rendered|Check the proof/);
    await page.locator("#ga-proof-ack:not([disabled])").waitFor({ timeout: 40000 });
    await use("#ga-proof-ack", "Space");
    await use("#ga-proof-approve");
    await step("approved", "#ga-proof-continue", /delivery/i); // the next control, with the approval announced
    await kb.press("Enter");

    // Checkout: details, price, payment
    await step("details", "#ga-co-details-h", /Where should the print go/);
    for (const [k, v] of Object.entries(SHIP)) {
      await kb.tabTo(`#ga-co-${k}`);
      await page.keyboard.type(v);
    }
    await kb.tabTo("#ga-co-country");
    await page.keyboard.type("Germany");
    assert.equal(await page.locator("#ga-co-country").inputValue(), "DE", "the country is chosen by typing");
    if (await page.locator("#ga-co-consent").isVisible()) await use("#ga-co-consent-box", "Space");
    await use("#ga-co-price");
    await step("price", "#ga-co-quote-h", /Check the order/);
    await use("#ga-co-continue");
    await step("leaving", "#ga-co-handoff-h", /You are leaving/);
    await use("#ga-co-go");

    // Return: waiting for the bank, then paid
    await step("return", "#ga-ret-notice", /confirming with the bank/i);
    await payment(orderId, "paid");
    await use("#ga-ret-actions button");
    await step("paid", "#ga-ret-notice", /Payment received/);
    await use('#ga-ret-actions a[href*="/orders/view/"]:not([href$="#receipt"])');
    await step("order", "#ga-ord-h", /./);
    await page.waitForFunction(() => /Paid|being made/.test(document.body.innerText), null, { timeout: 20000 });

    assert.equal(posts("/v1/orders").length, 1, "one order");
    assert.deepEqual(apiLog.filter((l) => / 5\d\d$/.test(l)), [], "no 5xx from the API");
    assert.deepEqual(errors, [], "no page errors");
    notes.push(`focus moved with every step: ${seen.join(", ")}`, "no pointer event used");
    status = "pass";
  } catch (e) {
    notes.push(`failed at: ${e.message.split("\n")[0].slice(0, 160)}`);
    throw e;
  } finally {
    await browser.close();
    record({ spec: SPEC, project: PROJECT, mode: "mock", status, ms: Date.now() - t0, notes });
  }
});
if (skip) record({ spec: SPEC, project: PROJECT, mode: "mock", status: "unavailable", ms: 0, notes: [skip] });
