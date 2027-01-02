// Shared styles on the built site: one red (accent) button per step, the danger
// and disabled buttons, text fields, text links, small text buttons and three
// layout faults. Everything is measured in the page, not read from the CSS.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, mockApi, openPage, serveSite, settle, PROD_HOST } from "./lib/harness.mjs";
import { importOwn, openMake } from "./lib/make-flow.mjs";
import { CSV, capture, keepRoutes, ownKeep, toStep3 } from "./lib/keep-flow.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const WIDTHS = [1440, 390, 320];
const ACCENT = "rgb(170, 48, 41)", INK = "rgb(24, 25, 23)", ERR = "rgb(170, 48, 41)", MUTE = "rgb(81, 83, 79)", BAND = "rgb(239, 237, 229)", FOCUS = "rgb(23, 85, 200)", CLEAR = "rgba(0, 0, 0, 0)";
/** The built page. `script: false`: as delivered, so a state can be shown by its own `hidden` attribute. */
async function open(path, { script = true, width = 1440, routes } = {}) {
  const o = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}`, viewport: { width, height: 900 }, api: mockApi(routes) });
  if (!script) await o.context.route("**/assets/js/**", (r) => r.abort());
  await o.page.goto(`http://${PROD_HOST}:${site.port}${path}`);
  await settle(o.page, script ? 300 : 0);
  return o;
}
/** Labels of the visible red buttons. */
const reds = (page) => page.evaluate((accent) => [...document.querySelectorAll("#ga-content .ga-btn")]
  .filter((b) => b.checkVisibility() && getComputedStyle(b).backgroundColor === accent)
  .map((b) => b.textContent.trim().replace(/\s+/g, " ")), ACCENT);
const css = (page, sel, ...props) => page.locator(sel).first().evaluate((el, props) => Object.fromEntries(props.map((p) => [p, getComputedStyle(el)[p]])), props);

/** Contrast of an element's text with what is behind it, from the pixels' own colours and any opacity. */
const contrast = (page, sel) => page.locator(sel).first().evaluate((el) => {
  const rgb = (c) => { const m = c.match(/[\d.]+/g).map(Number); return m.length === 4 ? m : [...m, 1]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3]));
  const lum = (c) => c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const s = getComputedStyle(el), paper = rgb(getComputedStyle(document.body).backgroundColor);
  const fill = over(rgb(s.backgroundColor), paper), text = over(rgb(s.color), [...fill]);
  const [f, t] = [fill, text].map((c) => over([...c, Number(s.opacity)], paper));
  const [hi, lo] = [lum(f), lum(t)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
});

// ── Buttons ─────────────────────────────────────────────────────────────

/** Every state of the consumer pages, as `[page, attribute, state, the red button (null: none)]`. */
const STATES = [
  ["/pieces/", "data-state", { empty: "Make a piece", signin: "Sign in", list: null, notfound: null }],
  ["/pieces/view/", "data-state", { piece: "Make a print", signin: "Sign in", notfound: null }],
  ["/pieces/proof/", "data-screen", { option: "Place the artwork", placement: "Render the proof", sample: "Make a piece", signin: "Sign in", closed: null }],
  ["/checkout/", "data-screen", {
    signin: "Sign in with your email", email: "Confirm my email", sample: "Make a piece", notfound: "Your pieces", proof: "Back to the proof", failed: "Try again",
    details: "See the full price", quote: "Continue to payment", earlier: "Cancel it and use the new details", handoff: "Go to payment", closed: null,
  }],
  ["/checkout/return/", "data-view-only", { failed: "Try again", notfound: null }],
  ["/cart/", "data-screen", { cart: "Continue to delivery", empty: "Your pieces", signin: "Sign in with your email", closed: "Your pieces", failed: "Try again" }],
  ["/orders/", "data-view-only", { empty: "Make a piece", signin: "Sign in", failed: "Try again", list: null }],
  ["/orders/view/", "data-view-only", { order: null, notfound: "Sign in", failed: "Try again" }],
  ["/support/", "data-view-only", { form: "Send report", sent: null }],
];
test("each state of the pieces, proof, cart, checkout, order and support pages has its one red button, 44 px high at every width", async () => {
  for (const [path, attr, states] of STATES) for (const width of WIDTHS) {
    const { page, context } = await open(path, { script: false, width });
    for (const [state, want] of Object.entries(states)) {
      await page.evaluate(([attr, state]) => document.querySelectorAll(`main [${attr}]`).forEach((n) => { n.hidden = n.getAttribute(attr) !== state; }), [attr, state]);
      assert.deepEqual(await reds(page), want ? [want] : [], `${path} ${state} at ${width}`);
      if (want) assert.ok((await page.locator("#ga-content .ga-btn--accent:visible").first().boundingBox()).height >= 44, `${path} ${state}: target`);
    }
    await context.close();
  }
  const { page, context } = await open("/verify/", { script: false });
  assert.deepEqual(await reds(page), ["Check certificate"]);
  await context.close();
});

test("order page: only the state's own action is red: the address, resume payment or the parcel, and the cancel dialog before them; never the report", async () => {
  const { page, context } = await open("/orders/view/", { script: false });
  const show = (...ids) => page.evaluate((ids) => {
    document.querySelectorAll("main [data-view-only]").forEach((n) => { n.hidden = n.dataset.viewOnly !== "order"; });
    for (const id of ["ga-ord-fix", "ga-ord-report", "ga-ord-cert", "ga-ord-cert-form", "ga-ord-cancel", "ga-ord-pay"]) document.getElementById(id).hidden = !ids.includes(id);
  }, ids);
  await show("ga-ord-report", "ga-ord-cert", "ga-ord-cert-form");
  assert.deepEqual(await reds(page), [], "a report is not what a paid order asks for");
  await show("ga-ord-pay", "ga-ord-cancel");
  assert.deepEqual(await reds(page), ["Resume payment"]);
  await show("ga-ord-report", "ga-ord-cert", "ga-ord-cert-form", "ga-ord-fix", "ga-ord-cancel");
  assert.deepEqual(await reds(page), ["Save the address"]);
  await page.evaluate(() => { document.getElementById("ga-ord-pay").hidden = false; document.getElementById("ga-ord-cx-dlg").showModal(); });
  assert.deepEqual(await reds(page), ["Cancel the order"], "the open dialog has the only one");
  assert.ok(await contrast(page, "#ga-ord-pay") >= 4.5, "the one behind it stays readable");
  await context.close();
});

test("a shipped order: Track the parcel is the one red button, 44 px and inside the screen; once delivered it is a text link", async () => {
  const id = `ord_${"1b".repeat(16)}`, parcel = (n) => ({ carrier: `Carrier ${n}`, tracking_number: "EXAMPLE-TRACK", tracking_url: `https://carrier.example.test/${n}`, shipped_at: 1 });
  const order = (status) => ({ id, public_number: "GA-EXAMPLE-0001", status, display_state: "paid", total_minor: 1, currency: "CHF", created_at: 1, items: [{ title: "Print", size_label: null, qty: 1, unit_minor: 1 }], shipping_minor: 0, destination_masked: { country: "CH", postal_code: "80••" }, attempt: null, can_resume: false, actions: { can_report: true }, shipments: [parcel(1), parcel(2)] });
  for (const [status, want] of [["shipped", ["Track the parcel with Carrier 1 (opens in a new tab)"]], ["delivered", []]]) for (const width of WIDTHS) {
    const { page, context } = await open(`/orders/view/?o=${id}`, { width, routes: { [`GET /v1/orders/${id}`]: { status: 200, json: { order: order(status) } }, [`GET /v1/orders/${id}/issues`]: { status: 200, json: { issues: [] } } } });
    await page.waitForSelector("#ga-ord-ship a");
    assert.equal(await page.locator("#ga-ord-notice #ga-ord-track:visible").count(), want.length, "in the notice at the top");
    assert.deepEqual(await reds(page), want, `${status} at ${width}`);
    if (want.length) assert.ok((await page.locator("#ga-ord-track").boundingBox()).height >= 44);
    assert.equal((await css(page, "#ga-ord-ship p:last-of-type a", "textDecorationLine")).textDecorationLine, "underline");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${status} at ${width}`);
    await context.close();
  }
});

test("red button: white text stays at 4.5:1 or more on hover and focus; focus has the 3 px blue ring; disabled is a dashed band with mute text, as a button and as a link", async () => {
  const { page, context } = await open("/cart/", { script: false });
  await page.evaluate(() => document.querySelectorAll("main [data-screen]").forEach((n) => { n.hidden = n.dataset.screen !== "cart"; }));
  const go = page.locator("#ga-cart-go");
  assert.ok(await contrast(page, "#ga-cart-go") >= 4.5);
  await go.hover();
  await page.waitForTimeout(300);
  const hovered = await contrast(page, "#ga-cart-go");
  assert.ok(hovered >= 4.5, `hover is ${hovered.toFixed(2)}:1`);
  await page.keyboard.press("Tab");
  await go.focus();
  assert.deepEqual(await css(page, "#ga-cart-go", "outlineStyle", "outlineWidth", "outlineColor", "outlineOffset"), { outlineStyle: "solid", outlineWidth: "3px", outlineColor: FOCUS, outlineOffset: "3px" });
  await go.evaluate((n) => n.setAttribute("aria-disabled", "true"));
  const off = { backgroundColor: BAND, borderTopStyle: "dashed", color: MUTE, opacity: "1" };
  assert.deepEqual(await css(page, "#ga-cart-go", ...Object.keys(off)), off, "a link that is off is not red, also under the pointer");
  await context.close();

  const proof = await open("/pieces/proof/", { script: false });
  await proof.page.evaluate(() => document.querySelectorAll("main [data-screen]").forEach((n) => { n.hidden = n.dataset.screen !== "option"; }));
  for (const [name, value] of [["disabled", ""], ["aria-disabled", "true"]]) {
    await proof.page.evaluate(([n, v]) => { const b = document.getElementById("ga-option-next"); b.removeAttribute("disabled"); b.setAttribute(n, v); }, [name, value]);
    assert.deepEqual(await css(proof.page, "#ga-option-next", ...Object.keys(off)), off, name);
  }
  await proof.context.close();
});

test("Delete piece is in the error colour with readable text, and dashed when it is off", async () => {
  const { page, context } = await open("/pieces/view/", { script: false });
  await page.evaluate(() => { document.querySelectorAll("main [data-state]").forEach((n) => { n.hidden = n.dataset.state !== "piece"; }); document.getElementById("ga-delete-panel").hidden = false; document.getElementById("ga-delete-confirm").disabled = false; });
  assert.deepEqual(await css(page, "#ga-delete-confirm", "color", "borderTopColor", "backgroundColor"), { color: ERR, borderTopColor: ERR, backgroundColor: CLEAR });
  assert.ok(await contrast(page, "#ga-delete-confirm") >= 4.5);
  await page.evaluate(() => { document.getElementById("ga-delete-confirm").disabled = true; });
  assert.deepEqual(await css(page, "#ga-delete-confirm", "borderTopStyle", "color"), { borderTopStyle: "dashed", color: MUTE });
  await context.close();
});

test("/make/: one red button in every state of the import path, and back on step 1 with a window chosen", async () => {
  const { page, context } = await openMake(browser, site, { routes: { guest: true } });
  await page.click('button[data-path="import"]');
  assert.deepEqual(await reds(page), ["Choose a file"]);
  await page.setInputFiles("#gk-import-file", { name: "broken.csv", mimeType: "text/csv", buffer: Buffer.from("time,label\n2026-01-01T00:00:00Z,a\n") });
  await page.waitForSelector(".gk-import-alert .ga-btn");
  assert.deepEqual(await reds(page), ["Choose another file"], "beside an error, the error's own button");
  await page.setInputFiles("#gk-import-file", columns());
  await page.waitForSelector(".gk-columns");
  assert.deepEqual(await reds(page), ["Use this column"]);
  await page.click(".gk-columns button:not([type=submit])"); // Choose a different file
  await importOwn(page, CSV());
  assert.equal((await reds(page)).length, 1, "step 2");
  await page.click('[data-go="1"]');
  await page.waitForSelector('[data-step="1"]:not([hidden])');
  assert.equal(await page.isDisabled('[data-next="2"]'), false);
  assert.deepEqual(await reds(page), ["Make the artwork"], "the open picker's button; Continue is outlined");
  assert.ok(await contrast(page, '[data-next="2"]') >= 4.5, "the outlined one stays readable");
  await page.click("[data-change-window]");
  await page.waitForSelector(".gk-file-label");
  assert.deepEqual(await reds(page), ["Choose a file"], "Choose another file was pressed");
  await page.click("[data-adjust-window]");
  await page.waitForSelector("[data-picker-host] input:checked");
  assert.deepEqual(await reds(page), ["Make the artwork"], "Adjust this window opened the picker under it");
  await context.close();
});

test("/make/ step 3: Capture, then See it on things until the boxes are ticked, then Keep; after a failure, Keep it again", async () => {
  const { page, context } = await openMake(browser, site, { routes: keepRoutes({ pieces: { status: 503, json: { error: "unavailable" } } }) });
  await importOwn(page, CSV());
  await toStep3(page);
  assert.deepEqual(await reds(page), ["Capture this instant"]);
  await capture(page);
  await page.waitForSelector("[data-keep-consent-purpose]");
  assert.deepEqual(await reds(page), ["See it on things"]);
  await page.check('[data-keep-consent-purpose="keep_recipe"]');
  await page.check("[data-keep-consent-age]");
  assert.deepEqual(await reds(page), ["Keep this piece"]);
  assert.ok(await contrast(page, '[data-next="4"]') >= 4.5, "the outlined one stays readable");
  await ownKeep(page).click();
  await page.waitForSelector("#ga-keep-retry:not([hidden])");
  await page.waitForFunction(() => !document.querySelector("[data-keep-own]").disabled);
  assert.deepEqual(await reds(page), ["Keep it again"]);
  await context.close();
});

test("/make/ step 3, sign-in ended while keeping: Sign in comes first and is the one red button", async () => {
  const { page, context } = await openMake(browser, site, { routes: keepRoutes({ given: ["make_artwork", "keep_recipe"], pieces: { status: 401, json: { error: "unauthenticated" } } }) });
  await importOwn(page, CSV());
  await toStep3(page);
  await capture(page);
  await ownKeep(page).click();
  await page.waitForSelector("#ga-keep-signin:not([hidden])");
  await page.waitForFunction(() => !document.querySelector("[data-keep-own]").disabled);
  assert.deepEqual(await reds(page), ["Sign in"]);
  await context.close();
});

test("the header's own button is outlined, never red", async () => {
  const { page, context } = await open("/orders/", { script: false });
  assert.deepEqual(await css(page, ".ga-header [data-ga-account]", "backgroundColor", "borderTopColor"), { backgroundColor: CLEAR, borderTopColor: INK });
  await context.close();
});

// ── Fields ──────────────────────────────────────────────────────────────

test("text fields: ink border at rest, a 3 px ring on focus, also on an invalid field with its error border; disabled is dashed", async () => {
  for (const [path, attr, state, ids] of [
    ["/support/", "data-view-only", "form", ["ga-sp-description"]],
    ["/orders/view/", "data-view-only", "order", ["ga-ord-rp-text", "ga-ord-cert-input"]],
    ["/verify/", null, null, ["ga-vf-id"]],
  ]) {
    const { page, context } = await open(path, { script: false });
    if (attr) await page.evaluate(([attr, state]) => document.querySelectorAll(`main [${attr}]`).forEach((n) => { n.hidden = n.getAttribute(attr) !== state; }), [attr, state]);
    for (const id of ids) {
      await page.evaluate((id) => { for (let n = document.getElementById(id); n; n = n.parentElement) n.hidden = false; }, id);
      const sel = `#${id}`;
      assert.deepEqual(await css(page, sel, "borderTopColor", "borderTopStyle", "borderTopWidth", "outlineStyle"), { borderTopColor: INK, borderTopStyle: "solid", borderTopWidth: "1px", outlineStyle: "none" }, `${sel} at rest`);
      await page.click(sel);
      const ring = { outlineStyle: "solid", outlineWidth: "3px", outlineColor: FOCUS, outlineOffset: "0px" };
      assert.deepEqual(await css(page, sel, ...Object.keys(ring)), ring, `${sel} focused with the pointer`);
      await page.locator(sel).evaluate((n) => n.setAttribute("aria-invalid", "true"));
      assert.deepEqual(await css(page, sel, "borderTopColor", ...Object.keys(ring)), { borderTopColor: ERR, ...ring }, `${sel} invalid and focused`);
      await page.locator(sel).evaluate((n) => { n.removeAttribute("aria-invalid"); n.disabled = true; });
      assert.deepEqual(await css(page, sel, "borderTopStyle", "color"), { borderTopStyle: "dashed", color: MUTE }, `${sel} disabled`);
    }
    await context.close();
  }
});

test("sign-in and order lookup: every field is 44 px with an ink border; a refused email address keeps the error border and the ring; the search field is as clear", async () => {
  const guest = { "GET /v1/session": { status: 200, json: { account: { id: "a", kind: "guest" }, session: {}, has_email: false } } };
  const { page, context } = await open("/account/", { routes: guest, width: 320 });
  await page.waitForSelector("#ga-signin-email");
  assert.equal((await css(page, "#ga-signin-email", "borderTopColor")).borderTopColor, INK);
  assert.ok((await page.locator("#ga-signin-email").boundingBox()).height >= 44);
  await page.fill("#ga-signin-email", "no");
  await page.click("form .ga-btn--accent");
  await page.waitForSelector('#ga-signin-email[aria-invalid="true"]:focus');
  assert.deepEqual(await css(page, "#ga-signin-email", "borderTopColor", "outlineWidth", "outlineStyle"), { borderTopColor: ERR, outlineWidth: "3px", outlineStyle: "solid" });
  await context.close();
  const look = await open("/orders/lookup/");
  for (const id of ["#lookup-number", "#lookup-email"]) {
    assert.equal((await css(look.page, id, "borderTopColor")).borderTopColor, INK, id);
    assert.ok((await look.page.locator(id).boundingBox()).height >= 44, id);
  }
  await look.context.close();
  const search = await open("/search/");
  await search.page.click("#ga-search-input");
  assert.deepEqual(await css(search.page, "#ga-search-input", "borderTopColor", "outlineStyle", "outlineWidth"), { borderTopColor: INK, outlineStyle: "solid", outlineWidth: "3px" });
  await search.context.close();
});

test("sign-in, code and lookup: the ring of a focused field stays clear of the label above it", async () => {
  const gap = (page, id) => page.evaluate((id) => {
    const f = document.getElementById(id), s = getComputedStyle(f);
    f.focus();
    return f.getBoundingClientRect().top - parseFloat(getComputedStyle(f).outlineWidth) - parseFloat(s.outlineOffset) - document.querySelector(`label[for="${id}"]`).getBoundingClientRect().bottom;
  }, id);
  for (const width of [1440, 320]) {
    const a = await open("/account/", { width, routes: {
      "GET /v1/session": { status: 200, json: { account: { id: "a", kind: "guest" }, session: {}, has_email: false } },
      "POST /v1/auth/email/start": { status: 202, json: { challenge_id: "c", resend_after: 60 } },
    } });
    await a.page.waitForSelector("#ga-signin-email");
    assert.ok(await gap(a.page, "ga-signin-email") >= 1, `email at ${width}`);
    await a.page.fill("#ga-signin-email", "visitor@example.com");
    await a.page.click("form .ga-btn--accent");
    await a.page.waitForSelector("#ga-signin-code");
    assert.ok(await gap(a.page, "ga-signin-code") >= 1, `code at ${width}`);
    await a.context.close();
    const l = await open("/orders/lookup/", { width, routes: { "POST /v1/orders/lookup": { status: 202, json: { lookup_id: "l" } } } });
    for (const id of ["lookup-number", "lookup-email"]) assert.ok(await gap(l.page, id) >= 1, `${id} at ${width}`);
    await l.page.fill("#lookup-number", "GA-EXAMPLE-0001");
    await l.page.fill("#lookup-email", "visitor@example.com");
    await l.page.evaluate(() => { document.body.dataset.gaTurnstileMock = "1"; });
    await l.page.click("form .ga-btn--accent");
    await l.page.click("text=Enter the code");
    await l.page.waitForSelector("#lookup-code");
    assert.ok(await gap(l.page, "lookup-code") >= 1, `lookup code at ${width}`);
    await l.context.close();
  }
});

// ── Links ───────────────────────────────────────────────────────────────

test("text links in page content are underlined at rest; menus, footer, buttons, chips and cards are not", async () => {
  const line = (page, sel) => page.$$eval(sel, (as) => as.map((a) => [a.textContent.trim().slice(0, 40), getComputedStyle(a).textDecorationLine]));
  const every = (rows, want, what) => { assert.ok(rows.length, `${what}: none found`); assert.deepEqual(rows.filter(([, l]) => l !== want), [], what); };
  for (const [path, text, plain] of [
    ["/checkout/", "main p > a:not(.ga-btn), .ga-co-links a", "main .ga-btn"],
    ["/orders/view/", "main p > a:not(.ga-btn)", "main .ga-btn"],
    ["/orders/", "main p > a:not(.ga-btn)", "main .ga-btn"],
    ["/support/", "main p > a:not(.ga-btn)", "main .ga-btn"],
    ["/verify/", "main p > a", ".ga-nav a"],
    ["/pieces/view/", ".ga-piece-back a, .ga-piece-note a", "main .ga-btn"],
    ["/terms/", "main p > a", ".ga-footer a, .ga-nav a, .ga-drawer a"],
    ["/privacy/", "main p > a:not(.ga-btn)", "main .ga-btn"],
    ["/", "p.ga-meta > a:not([class])", ".gl-hudnav a, .gm-card, main .ga-btn, .gl-brand, .gl-chip, .ga-footer a"],
    ["/dashboard/", ".ga-notice p > a:not([class])", ".mk-rail a"],
    ["/moments/", ".ga-eyebrow a", ".gm-card"],
  ]) {
    const { page, context } = await open(path, { script: false });
    every(await line(page, text), "underline", `${path} text links`);
    every(await line(page, plain), "none", `${path} the rest`);
    await context.close();
  }
});

test("links written on the briefs and galleries pages have one line under them, not two", async () => {
  for (const [path, html] of [
    ["/briefs/", '<p class="ga-brief-meta">'], ["/briefs/show/", '<p class="ga-brief-meta">'], ["/briefs/show/", '<div class="ga-brief-body"><p>'], ["/briefs/show/", '<div class="ga-brief-body"><ul><li>'],
    ["/galleries/", '<p class="ga-gallery-meta">'], ["/galleries/show/", '<p class="ga-gallery-meta">'],
  ]) {
    const { page, context } = await open(path, { script: false });
    await page.evaluate((html) => { document.getElementById("ga-content").insertAdjacentHTML("beforeend", `${html}<a id="probe" href="#">@curator</a>`); }, html);
    assert.deepEqual(await css(page, "#probe", "textDecorationLine", "borderBottomWidth"), { textDecorationLine: "underline", borderBottomWidth: "0px" }, `${path} ${html}`);
    await context.close();
  }
});

// ── Small text buttons ──────────────────────────────────────────────────

test("'Use a different email address' is an underlined text button of 44 px, clear of the row above", async () => {
  const { page, context } = await open("/account/", { width: 320, routes: {
    "GET /v1/session": { status: 200, json: { account: { id: "a", kind: "guest" }, session: {}, has_email: false } },
    "POST /v1/auth/email/start": { status: 202, json: { challenge_id: "c", resend_after: 60 } },
  } });
  await page.fill("#ga-signin-email", "visitor@example.com");
  await page.click("form .ga-btn--accent");
  const b = page.locator("[data-change-email]");
  await b.waitFor();
  assert.ok((await b.boundingBox()).height >= 44);
  assert.deepEqual(await css(page, "[data-change-email]", "textDecorationLine", "borderTopWidth", "backgroundColor"), { textDecorationLine: "underline", borderTopWidth: "0px", backgroundColor: CLEAR });
  await page.mouse.move(0, 0); // a red button under the pointer is lighter
  assert.deepEqual(await reds(page), ["Verify"]);
  await context.close();
});

// ── Layout ──────────────────────────────────────────────────────────────

test("/make/ step 3: no label beside the artwork breaks inside a word, and the panel stays inside the screen", async () => {
  for (const width of WIDTHS) {
    const { page, context } = await open("/make/", { script: false, width });
    const bad = await page.evaluate(() => {
      document.querySelectorAll("main [data-step]").forEach((n) => { n.hidden = n.dataset.step !== "3"; });
      document.querySelector("[data-gen-seed]").textContent = "0x5EEDC0DE5EEDC0DE5EEDC0DE";
      const out = [];
      for (const label of document.querySelectorAll('[data-step="3"] .ga-kv > :nth-child(odd)')) {
        const text = label.firstChild;
        for (const m of text.data.matchAll(/\S+/g)) {
          const r = document.createRange();
          r.setStart(text, m.index); r.setEnd(text, m.index + m[0].length);
          if (r.getClientRects().length > 1) out.push(m[0]);
        }
      }
      if (document.documentElement.scrollWidth > innerWidth) out.push("sideways scroll");
      return out;
    });
    assert.deepEqual(bad, [], `at ${width}`);
    await context.close();
  }
});

test("/pieces/: an unfilled row shows nothing: no ground behind the cells, a rule around each, for 1, 2, 3 and 5 pieces", async () => {
  for (const width of WIDTHS) {
    const { page, context } = await open("/pieces/", { script: false, width });
    for (const n of [1, 2, 3, 5]) {
      const got = await page.evaluate((n) => {
        document.querySelectorAll("main [data-state]").forEach((s) => { s.hidden = s.dataset.state !== "list"; });
        const grid = document.getElementById("ga-pieces-grid");
        grid.innerHTML = Array.from({ length: n }, () => '<li class="ga-piece-cell"><a class="ga-piece-link" href="#"><span class="ga-piece-thumb"></span><p class="ga-piece-caption">A piece</p></a></li>').join("");
        const s = getComputedStyle(grid), cells = [...grid.children].map((c) => c.getBoundingClientRect());
        const same = cells.filter((c) => Math.abs(c.top - cells[0].top) < 1);
        return {
          ground: s.backgroundColor, frame: s.borderTopWidth,
          rules: [...grid.children].every((c) => ["Top", "Right", "Bottom", "Left"].every((e) => getComputedStyle(c)[`border${e}Width`] === "1px")),
          // neighbours share one rule: they overlap by its width
          shared: same.slice(1).every((c, i) => Math.abs(same[i].right - c.left - 1) < 0.1),
          side: document.documentElement.scrollWidth > innerWidth,
        };
      }, n);
      assert.deepEqual(got, { ground: CLEAR, frame: "0px", rules: true, shared: true, side: false }, `${n} at ${width}`);
    }
    await context.close();
  }
});

/** Two signal columns and one of text, so the chooser is shown. */
function columns() {
  const rows = ["time,cadence,power,note"];
  for (let i = 0; i < 60; i++) rows.push(`${new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()},${80 + (i % 9)},${200 + ((i * 7) % 31)},text${i}`);
  return { name: "columns.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) };
}
test("import column chooser: name above description, label above menu, and a gap between the two buttons", async () => {
  for (const width of WIDTHS) {
    const { page, context } = await openMake(browser, site, { routes: { guest: true }, viewport: { width, height: 900 } });
    await page.click('button[data-path="import"]');
    await page.setInputFiles("#gk-import-file", columns());
    await page.waitForSelector(".gk-columns");
    const got = await page.evaluate(() => {
      const box = (n) => n.getBoundingClientRect();
      const form = document.querySelector(".gk-columns"), [use, other] = [...form.querySelectorAll(":scope > .ga-btn")].map(box);
      return {
        names: [...form.querySelectorAll(".gk-col label")].every((l) => box(l.querySelector(".gk-col-desc")).top >= box(l.querySelector(".gk-col-name")).bottom),
        targets: [...form.querySelectorAll(".gk-col label")].every((l) => box(l).height >= 44),
        label: box(form.querySelector("select")).top - box(form.querySelector('label[for="gk-time-col"]')).bottom >= 4,
        fields: use.top - box(form.querySelector("fieldset")).bottom >= 8,
        buttons: other.top >= use.bottom ? other.top - use.bottom >= 8 : other.left - use.right >= 8,
        side: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.deepEqual(got, { names: true, targets: true, label: true, fields: true, buttons: true, side: false }, `at ${width}`);
    assert.equal((await css(page, "#gk-time-col", "borderTopColor")).borderTopColor, INK);
    await context.close();
  }
});
