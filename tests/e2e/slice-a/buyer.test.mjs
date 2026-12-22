// Slice A buyer journey through the real checkout UI (REL-608a #69, with
// S05's #197 pages and S07's #198 contracts).
//
// The built _site (/make/, /pieces/proof/, /checkout/, /checkout/return/,
// /orders/view/) runs in all six projects against the local Worker from
// workers/api/scripts/slice_a_local.sh (fake payment client, mock supplier,
// mock master renderer, test hooks). Per project, on its own synthetic account:
//   /make/: import the synthetic sentinel file -> its window -> render -> capture
//   -> Keep: POST /v1/pieces with the recipe of that window and the captured
//      frame (an API step: /make/ has no Keep control yet, REL-306 #52)
//   -> /pieces/proof/: print option -> placement -> the mock master -> proof
//      ready -> acknowledge -> approve -> "Continue to delivery"
//   -> /checkout/ details -> price -> handoff -> the fake hosted page (pay.example.test)
//   -> return with the session complete but unpaid, delivered 3x: the page
//      says "confirming with the bank" and polls
//   -> the paid event, delivered 3x -> "Check now" -> paid
//   -> reload (the order id is kept in the tab, not the address bar)
//   -> /orders/view/ shows the order;
// then from the server's side: one checkout session, one receipt, the
// order paid exactly once. Pages see the Worker's real answers; the session
// cookie is attached by the test's proxy (route.fetch), so no engine-specific
// cookie rule decides the outcome. Nothing leaves for a host outside
// tests/e2e/third-party-hosts.json, and no sentinel of the imported file
// leaves for any host but the API's Keep request (its recipe is numbers only).
// The seeded proofs remain for the focused recovery cases in commerce.test.mjs.
//
//   SLICE_A_STATE=<dir from slice_a_local.sh, seeded with >= 17 accounts>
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
const FIRST_BROWSER_ACCOUNT = 11; // accounts 0-10 belong to commerce.test.mjs
const SPEC = "slice-a/buyer (#197 UI, local Worker)";
const THIRD_PARTY = (() => {
  const p = join(ROOT, "tests/e2e/third-party-hosts.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")).third_party : ["fonts.googleapis.com"];
})();
const FIXTURE = join(ROOT, "workers/api/test/fixtures/leak/sentinel_import.csv");
// "ui" (default): the visible Keep on /make/ (S03's mount + #232); "api": the
// recorded stand-in, POST /v1/pieces from the test, for trees without the mount.
const KEEP_MODE = process.env.SLICE_A_KEEP === "api" ? "api" : "ui";
const CAPTURE_WAIT_MS = Number(process.env.SLICE_A_CAPTURE_WAIT_MS || 60000);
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

// The recipe of the imported window, as /make/ derives it (client/make.ts
// normalise(): 2nd-98th percentile scaling, <= 600 points), in Keep's q16 form.
export function recipeQ16(csv) {
  const v = csv.trim().split("\n").slice(1).map((l) => Number(l.split(",")[1])).filter(Number.isFinite);
  const step = Math.max(1, Math.ceil(v.length / 600));
  const ds = [];
  for (let i = 0; i < v.length; i += step) { const seg = v.slice(i, i + step); ds.push(seg.reduce((a, b) => a + b, 0) / seg.length); }
  const sorted = [...ds].sort((a, b) => a - b), lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  return ds.map((x) => Math.round(Math.max(0, Math.min(1, (x - lo) / (hi - lo))) * 65535));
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
  const skip = why ?? engineUnavailable(p.engine) ?? (acct ? null : `seed has no account ${FIRST_BROWSER_ACCOUNT + i} (slice_a_local.sh STATE 17)`);
  test(`${SPEC} · ${p.name}`, { skip: skip ?? false, timeout: 180000 }, async () => {
    const t0 = Date.now();
    const notes = [];
    const offsite = [];
    const browser = await launchEngine(p.engine);
    let status = "fail";
    const apiLog = [];
    const apiBodies = []; // what the pages sent to the API (the file must not be in it)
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
          let code = "";
          if (res.status >= 400) { try { code = ` ${JSON.parse(body.toString()).error ?? ""}`; } catch {} }
          // A refused Keep names the bands and versions it sent (no recipe, no preview).
          if (res.status >= 400 && url.pathname === "/v1/pieces" && req.method() === "POST") {
            try {
              const k = JSON.parse(req.postData() ?? "{}");
              code += ` [engine=${k.engine_version} style=${k.style_id} t=${k.capture_t_ms} n=${k.recipe?.points_q16?.length} prov=${JSON.stringify(k.provenance)}]`;
            } catch {}
          }
          apiLog.push(`${req.method()} ${url.pathname} ${res.status}${code}`);
          apiBodies.push(`${req.method()} ${req.url()}\n${req.postData() ?? ""}`);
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
          const u = await hook("payment/complete", { order_id: orderId, outcome: "unpaid", deliver: { times: 3 } });
          assert.equal(u.status, 200, `unpaid: ${u.text}`);
          assert.equal(u.json.delivered, 3, `unpaid delivered 3x: ${u.json.statuses}`);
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

      let pieceId = null;
      let keepBody = null; // the API stand-in's body (SLICE_A_KEEP=api) for the sentinel scan
      if (KEEP_MODE === "ui") {
        // /make/ through S03's mount: the import panel and window picker, a render,
        // a capture, then the visible "Keep this piece" (#52: #232's keep.ts, mounted
        // by keep-step.ts). Without the mount this fails; it never falls back.
        const flow = await import("../lib/make-flow.mjs").catch(() => null);
        assert.ok(flow?.importOwn, "S03's /make/ mount is not on this tree (tests/e2e/lib/make-flow.mjs, #201); SLICE_A_KEEP=api runs the recorded API stand-in");
        // Consent through the page: the account starts with the Keep purposes withdrawn
        // (the seed gives them for the API cases), so the Keep prompt must ask.
        const auth = { origin: ALLOWED_ORIGIN, cookie: acct.cookie };
        const listed = await (await fetch(`${API}/v1/consents`, { headers: auth })).json();
        for (const c of listed.consents ?? []) {
          if (c.state === "given" && ["make_artwork", "keep_recipe"].includes(c.purpose)) {
            const w = await fetch(`${API}/v1/consents/${encodeURIComponent(c.id)}/withdraw`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" });
            assert.equal(w.status, 200, `withdraw ${c.purpose} before the run: ${w.status} ${await w.text()}`);
          }
        }
        await page.goto(`${origin}/make/`);
        await flow.importOwn(page, FIXTURE);
        // The window the picker selected, recorded before anything is captured.
        const win = await page.evaluate(() => {
          const r = document.querySelector('[data-picker-host] input[type="radio"]:checked');
          return r ? { value: r.value, label: (r.closest("label")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80) } : null;
        });
        assert.ok(win?.value, "a window is selected in the picker before capture");
        notes.push(`window: ${win.value}${win.label ? ` (${win.label})` : ""}`);
        await page.locator('[data-next="3"]:visible').click();
        await page.locator("[data-capture]:not([disabled])").waitFor({ timeout: CAPTURE_WAIT_MS });
        // The import reached the maker canvas: it exists and drew more than one colour.
        const probe = () => page.evaluate(() => {
          const c = document.querySelector("[data-gen]");
          if (!c) return null;
          const o = document.createElement("canvas");
          o.width = 32; o.height = 32;
          const g = o.getContext("2d");
          g.drawImage(c, 0, 0, 32, 32);
          const d = g.getImageData(0, 0, 32, 32).data;
          const colours = new Set();
          for (let i = 0; i < d.length; i += 4) colours.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
          return { w: c.width, h: c.height, colours: colours.size };
        });
        // The first frame may still be drawing when capture enables: poll, at most 15 s.
        let canvas = await probe();
        for (let t = Date.now(); (!canvas || canvas.colours <= 1) && Date.now() - t < 15000; ) {
          await page.waitForTimeout(250);
          canvas = await probe();
        }
        assert.ok(canvas && canvas.w > 0 && canvas.h > 0, "the maker canvas exists");
        assert.ok(canvas.colours > 1, `the canvas rendered the imported window (${canvas.colours} colour(s))`);
        notes.push(`canvas: ${canvas.w}x${canvas.h}, ${canvas.colours} colours at 32x32`);
        await page.locator("[data-capture]").click();
        const keepBtn = page.locator("[data-keep-own]");
        await keepBtn.waitFor({ state: "attached", timeout: 10000 }).catch(() => assert.fail("no Keep control on /make/ ([data-keep-own], #52 via #201 + #232)"));
        const keepText = () => page.evaluate(() => (document.querySelector("[data-keep-step]")?.textContent ?? "(no keep step)").replace(/\s+/g, " ").trim().slice(0, 300));
        assert.ok(await keepBtn.isVisible(), "Keep is visible");
        if (p.hasTouch) await keepBtn.scrollIntoViewIfNeeded();
        // The prompt shows the server's texts unticked; tick them and the age statement.
        const purposes = page.locator("[data-keep-consent-purpose]");
        await purposes.first().waitFor({ timeout: 15000 }).catch(async () => assert.fail(`no consent prompt at Keep (keep_recipe withdrawn): ${await keepText()}`));
        const shown = await purposes.evaluateAll((els) => els.map((e) => `${e.getAttribute("data-keep-consent-purpose")}:${e.checked ? "ticked" : "unticked"}`));
        assert.ok(shown.some((x) => x.startsWith("keep_recipe:")), `keep_recipe offered (${shown})`);
        assert.ok(shown.every((x) => x.endsWith(":unticked")), `boxes start unticked (${shown})`);
        // Declined (purposes left unticked, only the age statement): Keep stays disabled
        // and nothing is saved, even when the disabled control is pressed.
        await page.locator("[data-keep-consent-age]").check();
        assert.ok(await keepBtn.isDisabled(), "Keep is disabled while the consent boxes are unticked");
        await keepBtn.click({ force: true, timeout: 2000 }).catch(() => undefined);
        await page.waitForTimeout(500);
        assert.equal(apiLog.filter((l) => l.startsWith("POST /v1/pieces ")).length, 0, "no Keep request while consent is declined");
        for (const cb of await purposes.all()) await cb.check();
        await page.locator("[data-keep-own]:not([disabled])").waitFor({ timeout: 20000 }).catch(async () => assert.fail(`Keep stays disabled: ${await keepText()}`));
        assert.equal(apiLog.filter((l) => l.startsWith("POST /v1/pieces ")).length, 0, "no Keep request before the Keep click");
        const answered = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/v1/pieces", { timeout: 30000 });
        await keepBtn.click();
        const kr = await answered;
        if (kr.status() >= 300) assert.fail(`Keep refused: ${apiLog.filter((l) => l.startsWith("POST /v1/pieces ")).pop() ?? kr.status()}`);
        await page.waitForURL((u) => u.pathname === "/pieces/view/", { timeout: 30000 });
        pieceId = new URL(page.url()).searchParams.get("id");
        assert.ok(pieceId, "the piece page names the kept piece");
        // The saved piece: the piece page renders it, and the server has it.
        const print = page.locator(`#ga-piece-print[href="/pieces/proof/?id=${encodeURIComponent(pieceId)}"]`);
        await print.waitFor({ timeout: 20000 });
        // The visible save: the piece page says Kept (#232 sets ga_just_kept on success).
        const banner = await page.locator("#ga-piece-kept").isVisible();
        assert.ok(banner, "the piece page shows Kept after the Keep click");
        const consentPosts = apiLog.filter((l) => /^POST \/v1\/consents [0-9]/.test(l));
        assert.ok(consentPosts.length >= 1 && consentPosts.every((l) => / 20[01]$/.test(l)), `consent given from the page (${consentPosts})`);
        assert.ok(apiLog.findIndex((l) => l.startsWith("POST /v1/consents ")) < apiLog.findIndex((l) => l.startsWith("POST /v1/pieces ")), "consent before Keep");
        const got = await fetch(`${API}/v1/pieces/${encodeURIComponent(pieceId)}`, { headers: { origin: ALLOWED_ORIGIN, cookie: acct.cookie } });
        assert.equal(got.status, 200, "GET /v1/pieces/:id after Keep");
        const posts = apiLog.filter((l) => l.startsWith("POST /v1/pieces ")).length;
        assert.equal(posts, 1, `one Keep request from the page (${apiLog.filter((l) => l.includes("/v1/pieces")).join(", ")})`);
        notes.push(`make: import panel -> window -> capture -> consent (${shown.map((x) => x.split(":")[0]).join("+")}, ${consentPosts.length} POST) -> Keep click (UI) -> /pieces/view/ "Kept" shown`);
        if (p.viewport.width <= 390) {
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.ok(over <= 1, `piece page overflows by ${over}px at ${p.viewport.width}`);
        }
        await print.click();
        await page.waitForURL((u) => u.pathname === "/pieces/proof/", { timeout: 20000 });
      } else {
        // /make/: the synthetic file, its window, a render and a capture.
        // With S03's shell (#201) on the tree its import panel is used; before it, the old one.
        const flow = await import("../lib/make-flow.mjs").catch(() => null);
        // Draft saves (PUT /v1/drafts/current, best effort) in flight: this mode leaves /make/
        // straight after the capture, and a save cancelled by that navigation is reported by
        // WebKit as an uncaught "access control checks" error. Count them to let them settle.
        const drafts = { open: 0, done: [] };
        const isDraft = (r) => r.url().endsWith("/v1/drafts/current") && r.method() !== "OPTIONS";
        page.on("request", (r) => { if (isDraft(r)) drafts.open++; });
        const settle = (how) => (r) => { if (isDraft(r)) { drafts.open--; drafts.done.push(`${r.method()} ${how}`); } };
        page.on("requestfinished", settle("ok"));
        page.on("requestfailed", settle("failed"));
        await page.goto(`${origin}/make/`);
        if (flow?.importOwn) {
          await flow.importOwn(page, FIXTURE);
        } else {
          await page.locator('[data-entry="file"]').click();
          await page.setInputFiles("[data-file]", FIXTURE);
          await page.locator("[data-file-result]").getByText(/your data stays in this browser/i).waitFor({ timeout: 15000 });
          await page.locator('[data-win="file"][aria-selected="true"]:visible').first().waitFor({ timeout: 10000 });
          await page.locator('[data-next="2"]:visible').click();
        }
        await page.locator('[data-next="3"]:visible').click();
        await page.locator("[data-capture]:not([disabled])").waitFor({ timeout: CAPTURE_WAIT_MS });
        await page.locator("[data-capture]").click();
        const frame = await page.evaluate(() => {
          const c = document.querySelector("[data-gen]");
          const k = Math.min(1, 1200 / Math.max(c.width, c.height));
          const o = document.createElement("canvas");
          o.width = Math.max(1, Math.round(c.width * k)); o.height = Math.max(1, Math.round(c.height * k));
          o.getContext("2d").drawImage(c, 0, 0, o.width, o.height);
          return { png: o.toDataURL("image/png").split(",")[1], width: o.width, height: o.height };
        });
        // The capture saves the draft in place (#241 saveInPlace): wait until no save is open
        // (and stays so for 1 s), at most 15 s.
        for (let quiet = 0, t = Date.now(); quiet < 10 && Date.now() - t < 15000; ) {
          await page.waitForTimeout(100);
          quiet = drafts.open > 0 ? 0 : quiet + 1;
        }
        assert.equal(drafts.open, 0, `draft saves still open after 15 s: ${drafts.done.join(", ")}`);
        notes.push(`make: imported file -> window -> capture ${frame.width}x${frame.height}; draft saves settled (${drafts.done.join(", ") || "none"})`);

        // Keep: the real route, from the test (the recorded stand-in for the Keep click).
        keepBody = {
          schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 1000,
          recipe: { points_q16: recipeQ16(readFileSync(FIXTURE, "utf8")) },
          provenance: { source_class: "import", signal_kind: "other", duration_band: "15–60 min", coverage_band: "full" },
          preview: { png_base64: frame.png, width: frame.width, height: frame.height },
        };
        const idem = crypto.randomUUID();
        const keep = async () => {
          const r = await fetch(`${API}/v1/pieces`, { method: "POST", headers: { origin: ALLOWED_ORIGIN, cookie: acct.cookie, "content-type": "application/json", "idempotency-key": idem }, body: JSON.stringify(keepBody) });
          return { status: r.status, json: await r.json().catch(() => null) };
        };
        const kept = await keep();
        assert.equal(kept.status, 201, `keep: ${JSON.stringify(kept.json)}`);
          pieceId = kept.json.piece.id;
        const again = await keep();
        assert.equal(again.status, 200, "Keep replayed with the same Idempotency-Key returns the piece");
        assert.equal(again.json.piece.id, pieceId);
        notes.push("keep: POST /v1/pieces 201, replay 200 (API stand-in, SLICE_A_KEEP=api)");
        await page.goto(`${origin}/pieces/proof/?id=${encodeURIComponent(pieceId)}`);
      }
      // The touch projects really are touch: a touchscreen tap reaches the page
      // as a touchstart (its default and the click it would make are blocked, so
      // nothing moves). Chromium's mobile emulation also reports touch points and
      // a coarse pointer. Playwright's WebKit on Linux reports maxTouchPoints 0
      // even with hasTouch, so there the tap is the evidence. The 1440 projects
      // see no touch points.
      const touch = await page.evaluate(() => ({ points: navigator.maxTouchPoints, coarse: matchMedia("(pointer: coarse)").matches, width: innerWidth }));
      let taps = null;
      if (p.hasTouch) {
        await page.evaluate(() => {
          const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
          const start = (e) => { window.__gaTouch.n++; stop(e); };
          window.__gaTouch = { n: 0, off: () => {
            removeEventListener("touchstart", start, { capture: true });
            removeEventListener("touchend", stop, { capture: true });
            removeEventListener("click", stop, { capture: true });
          } };
          addEventListener("touchstart", start, { capture: true, passive: false });
          addEventListener("touchend", stop, { capture: true, passive: false });
          addEventListener("click", stop, { capture: true });
        });
        const url = page.url();
        await page.touchscreen.tap(Math.floor(p.viewport.width / 2), Math.floor(p.viewport.height - 4));
        taps = await page.evaluate(() => { const n = window.__gaTouch.n; window.__gaTouch.off(); delete window.__gaTouch; return n; });
        assert.equal(taps, 1, `a touchscreen tap reaches the page as one touchstart on ${p.name}`);
        assert.equal(page.url(), url, "the probe tap changed nothing");
        if (p.engine === "chromium") {
          assert.ok(touch.points > 0, `maxTouchPoints ${touch.points} for ${p.name}`);
          assert.ok(touch.coarse, "coarse pointer under mobile emulation");
        }
      } else {
        assert.equal(touch.points, 0, `maxTouchPoints ${touch.points} for ${p.name}`);
      }
      assert.equal(touch.width, p.viewport.width, "the page is laid out at the project width");
      notes.push(`touch: tap events ${taps ?? "n/a"}, ${touch.points} point(s), coarse ${touch.coarse}, width ${touch.width}`);
      // /pieces/proof/: option -> placement -> proof (mock master) -> approve.
      await page.locator('#ga-proof > [data-screen="option"]:not([hidden])').waitFor({ timeout: 20000 });
      await page.locator("#ga-option-next").click();
      await page.locator('#ga-proof > [data-screen="placement"]:not([hidden])').waitFor({ timeout: 10000 });
      await page.locator("#ga-place-next").click();
      await page.locator('#ga-proof > [data-screen="proof"]:not([hidden])').waitFor({ timeout: 20000 });
      const ack = page.locator("#ga-proof-ack");
      for (let i = 0; i < 30 && !(await ack.isEnabled().catch(() => false)); i++) {
        if (await page.locator("#ga-proof-check").isVisible().catch(() => false)) await page.locator("#ga-proof-check").click().catch(() => {});
        await page.waitForTimeout(1000);
      }
      // The generated proof is on the sheet (a loaded image) before it is approved.
      await page.waitForFunction(() => { const i = document.querySelector("#ga-proof-art img"); return !!i && i.complete && i.naturalWidth > 0; }, null, { timeout: 30000 })
        .catch(async () => assert.fail(`no rendered proof image before approval: ${await page.locator("#ga-proof-art").innerHTML().catch(() => "?")}`.slice(0, 300)));
      const proofImg = await page.locator("#ga-proof-art img").evaluate((i) => `${i.naturalWidth}x${i.naturalHeight}`);
      notes.push(`proof image ${proofImg} rendered before approval`);
      await ack.check();
      await page.locator("#ga-proof-approve").click();
      const cont = page.locator('#ga-proof-continue[aria-disabled="false"]');
      await cont.waitFor({ timeout: 20000 });
      const href = await cont.getAttribute("href");
      assert.match(href ?? "", /^\/checkout\/\?proof=/, `continue link: ${href}`);
      notes.push("proof: option -> placement -> mock master -> approved -> Continue to delivery");
      if (p.viewport.width <= 390) {
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 1, `proof page overflows by ${over}px at ${p.viewport.width}`);
      }

      // 04 details
      await cont.click();
      await page.waitForURL((u) => u.pathname === "/checkout/", { timeout: 20000 });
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
      const paid = await hook("payment/complete", { order_id: orderId, outcome: "paid", deliver: { times: 3 } });
      assert.equal(paid.status, 200, `paid: ${paid.text}`);
      assert.equal(paid.json.delivered, 3, `paid delivered 3x: ${paid.json.statuses}`);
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
      const hits = scan([
        { name: `buyer-${p.name} offsite`, kind: "http_out", content: JSON.stringify(offsite) },
        { name: `buyer-${p.name} page->API`, kind: "http_out", content: apiBodies.join("\n") },
        ...(keepBody ? [{ name: `buyer-${p.name} keep body`, kind: "http_out", content: JSON.stringify({ ...keepBody, preview: undefined }) }] : []),
      ], { includeReserved: true });
      assert.deepEqual(hits, []);
      // No 5xx from the API anywhere in the journey: import, Keep, proof, pending
      // return, the repeated return-page polls and checkout (#216/#217 rate-limit TTL).
      const fiveXX = apiLog.filter((l) => /^\S+ \S+ 5\d\d/.test(l));
      assert.deepEqual(fiveXX, [], "no 5xx from the API");
      notes.push(`api: ${apiLog.length} calls, 0 5xx`);
      assert.deepEqual(errors, [], "no page errors");
      status = "pass";
    } catch (e) {
      notes.push(`failed at: ${e.message.split("\n")[0].slice(0, 160)}`, `api: ${apiLog.slice(-8).join(", ")}`);
      throw e;
    } finally {
      await browser.close();
      record({ spec: SPEC, project: p.name, mode: "mock", status, ms: Date.now() - t0, notes: [`keep: ${KEEP_MODE === "ui" ? "visible Keep click" : "API stand-in"}`, ...notes] });
    }
  });
  if (skip) record({ spec: SPEC, project: p.name, mode: "mock", status: "unavailable", ms: 0, notes: [skip] });
}
