// The library, the piece page and deleting a piece on the built site (Release 3 boards 03 to 06):
// what tells cards apart, the page after Keep, everything beside the picture, orders of a piece,
// the tick before deleting, what is said afterwards, and a heading with the focus in every state.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { launch, mockApi, openPage, serveSite, PROD_HOST } from "./lib/harness.mjs";

const axe = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const ID = "0b7c3f2e-6a1d-4c8e-9f00-1234567890ab", ID2 = "1b7c3f2e-6a1d-4c8e-9f00-1234567890ab", VIEW = `/pieces/view/?id=${ID}`;
const NUMBER = "9e".repeat(32), AT = 1_798_000_000, KEPT = "Kept 2026-12-23, 04:26 UTC";
const ok = (json) => ({ status: 200, json }), no = (status, error) => ({ status, json: { error } });
const PNG = { status: 200, contentType: "image/png", bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") };
const PROV = { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" };
const summary = (id = ID, o = {}) => ({ id, is_sample: false, orderable: true, style_id: "flow", engine_version: "1.0.0", provenance: PROV, kept_at: AT, preview_url: "/v1/preview.png", ...o });
const piece = (o = {}) => ok({ piece: { ...summary(), kept_number: NUMBER, capture_t_ms: 12000, on_delete: { unpaid_checkout: false, kept: null, kept_until: null }, orders: [], ...o } });
const order = (n, status_label, paid) => ({ id: "ord_" + `${n}b`.repeat(16), public_number: `GA-EXAMPLE-000${n}`, status_label, paid });
const PAID = { on_delete: { unpaid_checkout: false, kept: ["snapshot", "ordered_master"], kept_until: null }, orders: [order(1, "In production", true)] };
const OPEN = ok({ version: "x", currency: "CHF", proofs: true, products: [{ id: "p", slug: "giclee", name: "Print", variants: [{ id: "v", sku: "x", name: "Print", available: true, sheet_mm: { w: 300, h: 400 }, price: { amount_minor: 1, currency: "CHF" } }] }] });
const list = (...pieces) => ok({ pieces, next_cursor: null });
const GET = `GET /v1/pieces/${ID}`, DELETE = `DELETE /v1/pieces/${ID}`;

/** `linked`: the site built with the `orders` flag on. `routes` may be changed while the page is open. */
async function open(path, routes = {}, { width = 1440, height = 900, linked = false, kept = false, stored = {} } = {}) {
  const live = { "GET /v1/session": ok({ account: { id: "a", kind: "member" }, session: {}, has_email: true }), "GET /v1/pieces": list(), "GET /v1/catalog": OPEN, "/v1/preview.png": PNG, ...routes };
  const origin = `http://${PROD_HOST}:${site.port}`;
  const o = await openPage(browser, { siteOrigin: origin, viewport: { width, height }, reducedMotion: "reduce", bypassCSP: true, api: (u, m) => mockApi(live)(u, m) });
  if (linked) await o.context.addInitScript(() => document.addEventListener("readystatechange", () => document.querySelector("main")?.setAttribute("data-flag-orders", "true"))); // before the deferred scripts
  await o.context.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => { for (const id of ["ga-status", "ga-alert"]) { const t = document.getElementById(id)?.textContent; if (t && window.__said.at(-1) !== t) window.__said.push(t); } }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  if (kept) await o.context.addInitScript((id) => { if (!sessionStorage.getItem("seen")) { sessionStorage.setItem("seen", "1"); sessionStorage.setItem("ga_just_kept", id); } }, ID);
  await o.context.addInitScript((s) => { for (const [k, v] of Object.entries(s)) sessionStorage.setItem(k, v); }, stored);
  await o.page.goto(origin + path);
  return { ...o, live };
}
const shown = (page, state) => page.waitForSelector(`main [data-state="${state}"]:not([hidden])`);
const focused = (page) => page.evaluate(() => document.activeElement?.textContent?.trim());
/** Open the delete panel; the box can be ticked once the orders are read. */
const askDelete = async (page) => { await page.click("#ga-piece-delete"); await page.waitForSelector("#ga-delete-ack:enabled"); };
const flat = (s) => s.replace(/\s+/g, " ").trim();
const text = async (page, sel) => flat(await page.locator(sel).innerText());
/** No sideways scroll, nothing pressable under 44 px, and no axe finding in <main>. */
async function sound(page, what) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${what}: no sideways scroll`);
  const small = await page.$$eval("main :is(.ga-btn, button, .ga-delete-ack, .ga-piece-back a, li > a[href^='/orders/'])", (e) => e.filter((x) => x.checkVisibility() && x.getBoundingClientRect().height < 44).map((x) => x.textContent));
  assert.deepEqual(small, [], `${what}: targets`);
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ path: axe });
  const bad = await page.evaluate(async () => (await window.axe.run("main")).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`));
  assert.deepEqual(bad, [], what);
}

test("library: two pieces of one style differ in what is shown and in their link names; the kept number is on no card", async () => {
  for (const width of [1440, 390, 320]) {
    const { page, context } = await open("/pieces/", { "GET /v1/pieces": list(summary(), summary(ID2, { kept_at: AT - 60, provenance: { ...PROV, source_class: "connect", signal_kind: "sleep_stage" } })) }, { width });
    await page.waitForSelector('#ga-pieces-grid a[href^="/pieces/proof/"]');
    const cards = await page.$$eval("#ga-pieces-grid li", (li) => li.map((x) => [...x.querySelectorAll(".ga-piece-fact")].map((f) => f.textContent)));
    assert.deepEqual(cards, [["Imported file · Heart rate", "7–8 h", KEPT], ["Connected service · Sleep stages", "7–8 h", "Kept 2026-12-23, 04:25 UTC"]]);
    const names = await page.$$eval("#ga-pieces-grid a", (a) => a.map((x) => x.getAttribute("aria-label")));
    assert.equal(new Set(names).size, 4, "each link has a name of its own");
    assert.match(names[0], /^Imported file · Heart rate\. 7–8 h\. Kept .* Open$/);
    assert.match(names[1], /^Make a print: Imported file · Heart rate/);
    await sound(page, `library at ${width}`);
    await context.close();
  }
});

test("library: Make a print is on a card only while a print can be made, and never on an example; Open always is", async () => {
  for (const [what, catalog, want] of [["open", OPEN, 1], ["proofs off", { ...OPEN, json: { ...OPEN.json, proofs: false } }, 0], ["nothing on sale", no(503, "catalog_unconfigured"), 0], ["not known", no(429, "rate_limited"), 1]]) {
    const { page, context } = await open("/pieces/", { "GET /v1/pieces": list(summary(), summary(ID2, { is_sample: true, orderable: false })), "GET /v1/catalog": catalog });
    await page.waitForSelector("#ga-pieces-grid li:nth-child(2)");
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#ga-pieces-grid li:first-child a[href^="/pieces/proof/"]').count(), want, what);
    assert.equal(await page.locator('#ga-pieces-grid li:nth-child(2) a[href^="/pieces/proof/"]').count(), 0, what);
    assert.equal(await page.locator("#ga-pieces-grid a.ga-piece-link").count(), 2);
    await context.close();
  }
});

test("just after Keep the page says so, with the way to the library; on a reload it is the ordinary page", async () => {
  for (const width of [1440, 390, 320]) {
    const { page, context } = await open(VIEW, { [GET]: piece() }, { width, kept: true });
    await shown(page, "piece");
    assert.equal(await focused(page), "Your piece is kept.");
    await page.waitForFunction(() => window.__said.includes("Kept. Your piece is saved."));
    assert.match(await text(page, "#ga-piece-kept"), /^It is stored in your account under its own number/);
    assert.equal(await page.isVisible('#ga-piece-all[href="/pieces/"]'), true);
    assert.equal(await page.textContent("#ga-piece-number"), NUMBER);
    if (width === 1440) assert.ok(await page.$eval("#ga-piece-print", (e) => e.getBoundingClientRect().bottom) <= 900, "Make a print is in the first screen");
    assert.match(await text(page, ".ga-piece-number + .ga-piece-note"), /never in a link, a file name, a receipt or an email/);
    await sound(page, `kept at ${width}`);
    await page.reload();
    await shown(page, "piece");
    assert.equal(await focused(page), "Your piece");
    assert.equal(await page.isVisible("#ga-piece-kept"), false);
    assert.equal(await page.isVisible("#ga-piece-all"), false);
    assert.equal(await page.isVisible(".ga-piece-back a"), true);
    await context.close();
  }
});

test("on a desktop everything is beside the picture and Make a print is in the first screen; on a phone the order is the same in one column", async () => {
  const boxes = (page) => page.evaluate(() => Object.fromEntries(["ga-piece-art", "ga-piece-number", "ga-piece-provenance", "ga-piece-stored", "ga-piece-prints", "ga-piece-print", "ga-piece-delete"].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [id, { left: r.left, right: r.right, top: r.top + scrollY, bottom: r.bottom + scrollY }]; })));
  for (const width of [1440, 900]) {
    const { page, context } = await open(VIEW, { [GET]: piece() }, { width });
    await shown(page, "piece");
    const b = await boxes(page), art = b["ga-piece-art"];
    for (const [id, r] of Object.entries(b)) if (id !== "ga-piece-art") assert.ok(r.left > art.right, `${id} is beside the picture at ${width}`);
    if (width === 1440) assert.ok(b["ga-piece-print"].bottom <= 900, `Make a print ends at ${b["ga-piece-print"].bottom}`);
    await context.close();
  }
  for (const width of [390, 320]) {
    const { page, context } = await open(VIEW, { [GET]: piece() }, { width });
    await shown(page, "piece");
    const tops = Object.values(await boxes(page)).map((r) => r.top);
    assert.deepEqual(tops, [...tops].sort((a, b) => a - b), `one column at ${width}`);
    await sound(page, `piece at ${width}`);
    await context.close();
  }
});

test("Stored and Prints: consent and when it was kept; no order, several orders, links only with the orders pages open, nothing when the server does not say", async () => {
  const many = [order(3, "Awaiting payment", false), order(2, "Shipped", true), order(1, "Cancelled", false)];
  for (const [what, o, linked, want] of [
    ["no order", {}, true, /^PRINTS No print has been ordered from this piece\.$/i],
    ["several", { orders: many }, true, /^PRINTS Order GA-EXAMPLE-0003 · Awaiting payment Order GA-EXAMPLE-0002 · Shipped Order GA-EXAMPLE-0001 · Cancelled$/i],
    ["orders pages closed", { orders: many }, false, /Order GA-EXAMPLE-0002 · Shipped/],
    ["an older server", { orders: undefined }, true, null],
  ]) {
    const { page, context } = await open(VIEW, { [GET]: piece(o) }, { linked, width: 390 });
    await shown(page, "piece");
    if (want) assert.match(await text(page, "#ga-piece-prints"), want, what);
    else assert.equal(await page.isVisible("#ga-piece-prints"), false, what);
    assert.deepEqual(await page.$$eval("#ga-piece-orders a", (a) => a.map((x) => x.getAttribute("href"))), linked ? (o.orders ?? []).map((x) => `/orders/view/?o=${x.id}`) : [], what);
    assert.match(await text(page, "#ga-piece-stored"), /encrypted.*2026-12-23, 04:26 UTC.*agreement/);
    assert.match(await text(page, "#ga-piece-provenance + p"), /^No dates or measured values are stored\. We note only when you kept it\.$/);
    assert.match(await text(page, "#ga-piece-stored + p"), /receipt .* Account, Privacy\. Withdrawing the agreement there deletes every piece you have kept\./);
    await sound(page, what);
    await context.close();
  }
});

test("Delete piece is off until the box is ticked, again after Keep the piece, and follows the box after a refusal", async () => {
  const { page, context, log } = await open(VIEW, { [GET]: piece(), [DELETE]: no(503, "payment_unavailable") });
  await shown(page, "piece");
  await page.focus("#ga-piece-delete"); await page.keyboard.press("Enter");
  assert.equal(await focused(page), "Delete this piece?");
  await page.waitForSelector("#ga-delete-ack:enabled");
  const stops = [];
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Tab"); stops.push(await page.evaluate(() => document.activeElement.id || document.activeElement.textContent)); }
  assert.deepEqual(stops, ["Account, Privacy", "ga-delete-ack", "ga-delete-cancel"], "the button that deletes is not a stop yet");
  assert.equal(await page.textContent("#ga-delete-cancel"), "Keep the piece");
  await page.focus("#ga-delete-ack"); await page.keyboard.press("Space");
  assert.equal(await page.isDisabled("#ga-delete-confirm"), false);
  await page.focus("#ga-delete-cancel"); await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement.id), "ga-piece-delete");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#ga-delete-ack:enabled");
  assert.equal(await page.isChecked("#ga-delete-ack"), false);
  assert.equal(await page.isDisabled("#ga-delete-confirm"), true);
  await page.check("#ga-delete-ack");
  await page.click("#ga-delete-confirm");
  await page.waitForFunction(() => /Something went wrong/.test(document.getElementById("ga-delete-status").textContent));
  assert.equal(await page.evaluate(() => document.activeElement.id), "ga-delete-confirm");
  await page.uncheck("#ga-delete-ack");
  assert.equal(await page.isDisabled("#ga-delete-confirm"), true, "still tied to the box after a failed attempt");
  assert.equal(log.filter((l) => l.method === "DELETE").length, 1);
  await context.close();
});

test("the delete panel opens in view with every part of what goes and stays, and names a paid order", async () => {
  for (const width of [1440, 390, 320]) {
    const { page, context } = await open(VIEW, { [GET]: piece(PAID) }, { width, linked: true });
    await shown(page, "piece");
    await askDelete(page);
    const top = await page.evaluate(() => document.getElementById("ga-delete-heading").getBoundingClientRect().top);
    assert.ok(top >= 60 && top < 200, `heading at ${top}, clear of the header, at ${width}`);
    const said = await text(page, "#ga-delete-consequences");
    for (const part of [/does not cancel or refund it/, /your name, your email and the delivery address/, /Order GA-EXAMPLE-0001 · In production/, /does not withdraw that agreement/, /not part of an order/, /your own device/]) assert.match(said, part);
    assert.equal(await page.getAttribute("#ga-delete-consequences li a", "href"), `/orders/view/?o=${PAID.orders[0].id}`);
    await sound(page, `delete at ${width}`);
    await context.close();
  }
});

test("after deleting: the library says so and what an order keeps, once, with the focus on it; one announcement holds both the deletion and the count", async () => {
  for (const [left, count, width] of [[[summary(ID2)], "Piece deleted. One piece loaded.", 1440], [[], "Piece deleted.", 320]]) {
    const { page, context } = await open(VIEW, { [GET]: piece(PAID), [DELETE]: ok({ deleted: true, kept: ["snapshot", "ordered_master"], kept_until: null }), "GET /v1/pieces": list(...left) }, { width, linked: true });
    await shown(page, "piece");
    await askDelete(page);
    await page.check("#ga-delete-ack");
    await Promise.all([page.waitForURL(/\/pieces\/$/), page.click("#ga-delete-confirm")]);
    await shown(page, left.length ? "list" : "empty");
    await page.waitForFunction((t) => document.getElementById("ga-status").textContent === t, count);
    assert.deepEqual(await page.evaluate(() => window.__said), [count]);
    assert.equal(await focused(page), "Piece deleted.");
    const said = await text(page, "#ga-pieces-deleted");
    assert.match(said, /did not cancel or refund its paid order.*your name, your email and the delivery address.*Order GA-EXAMPLE-0001 · In production/);
    assert.equal(await page.evaluate((id) => JSON.stringify(sessionStorage).includes(id), ID), false);
    if (!left.length) assert.doesNotMatch(await text(page, '[data-state="empty"]'), /yet/, "a piece was kept");
    await sound(page, `deleted at ${width}`);
    await page.reload();
    await shown(page, left.length ? "list" : "empty");
    assert.equal(await page.isVisible("#ga-pieces-deleted"), false, "said once");
    await context.close();
  }
});

test("a deletion is still said when the library then cannot be loaded, without 'Nothing was lost', and not again after Retry", async () => {
  const { page, context, live } = await open(VIEW, { [GET]: piece(), [DELETE]: { status: 204 }, "GET /v1/pieces": no(503, "x") });
  await shown(page, "piece");
  await askDelete(page);
  await page.check("#ga-delete-ack");
  await page.click("#ga-delete-confirm");
  await page.waitForURL(/\/pieces\/$/);
  await shown(page, "error");
  assert.equal(await page.isVisible("#ga-pieces-deleted"), true);
  await page.waitForFunction(() => document.getElementById("ga-alert").textContent === "Piece deleted. The list of your pieces could not be loaded. Try again.");
  assert.equal(await text(page, '[data-state="error"] [data-msg]'), "The list of your pieces could not be loaded. Try again.");
  live["GET /v1/pieces"] = list(summary(ID2));
  await page.click('[data-state="error"] [data-retry]');
  await page.waitForFunction(() => document.getElementById("ga-status").textContent === "One piece loaded.");
  await context.close();
});

test("a deletion left by an older page, or an unreadable one, still shows the notice and the library", async () => {
  for (const left of ["1", "null", "{", '{"orders":[null]}']) {
    const { page, context } = await open("/pieces/", { "GET /v1/pieces": list(summary()) }, { width: 390, stored: { ga_deleted: left } });
    await shown(page, "list");
    assert.equal(await focused(page), "Piece deleted.");
    assert.doesNotMatch(await text(page, "#ga-pieces-deleted ul"), /order/i, left);
    await context.close();
  }
});

test("after deleting a piece with several orders, each one is named with what became of it", async () => {
  const orders = [order(3, "Awaiting payment", false), order(2, "Shipped", true), order(1, "In production", true)];
  for (const width of [1440, 390, 320]) {
    const { page, context } = await open(VIEW, { [GET]: piece({ ...PAID, on_delete: { ...PAID.on_delete, unpaid_checkout: true }, orders }), [DELETE]: ok({ deleted: true, kept: ["snapshot"], kept_until: null }), "GET /v1/pieces": list(summary(ID2)) }, { width, linked: true });
    await shown(page, "piece");
    await sound(page, `three orders at ${width}`);
    await askDelete(page);
    await sound(page, `delete with three orders at ${width}`);
    await page.check("#ga-delete-ack");
    await page.click("#ga-delete-confirm");
    await page.waitForURL(/\/pieces\/$/);
    await shown(page, "list");
    assert.match(await text(page, "#ga-pieces-deleted"), /did not cancel or refund its 2 paid orders.*0003 · Checkout closed, not charged Order GA-EXAMPLE-0002 · Shipped Order GA-EXAMPLE-0001 · In production/);
    await sound(page, `deleted with three orders at ${width}`);
    await context.close();
  }
});

/** Hold the reads of the piece from now on until `release`. */
async function holdReads(context) {
  let release;
  const held = new Promise((r) => (release = r));
  await context.route(`**/v1/pieces/${ID}`, async (r) => { if (r.request().method() === "GET") await held; return r.fallback(); });
  return release;
}
const panel = (page) => text(page, "#ga-delete-consequences");

test("the delete panel reads the orders again: one placed in another tab is said before anything can be ticked, also under Prints", async () => {
  const { page, context, live } = await open(VIEW, { [GET]: piece() });
  await shown(page, "piece");
  live[GET] = piece(PAID);
  const release = await holdReads(context);
  await page.click("#ga-piece-delete");
  assert.match(await panel(page), /^ORDERS FOR THIS PIECE Checking the orders for this piece…/i);
  assert.equal(await page.isDisabled("#ga-delete-ack"), true);
  release();
  await page.waitForSelector("#ga-delete-ack:enabled");
  assert.match(await panel(page), /has a paid order.*Order GA-EXAMPLE-0001 · In production/);
  assert.match(await text(page, "#ga-piece-prints"), /Order GA-EXAMPLE-0001 · In production/);
  assert.equal(await focused(page), "Delete this piece?");
  await page.waitForFunction(() => window.__said.includes("Orders for this piece."));
  await context.close();
});

test("the delete panel when the orders cannot be read: it says so, nothing can be ticked, and Check again reads them", async () => {
  for (const width of [1440, 320]) {
    const { page, context, live } = await open(VIEW, { [GET]: piece() }, { width });
    await shown(page, "piece");
    live[GET] = no(503, "x");
    await page.click("#ga-piece-delete");
    const again = page.getByRole("button", { name: "Check again" });
    await again.waitFor();
    assert.match(await panel(page), /^ORDERS FOR THIS PIECE The orders for this piece could not be checked, so it cannot be deleted now\./i);
    assert.doesNotMatch(await panel(page), /No order uses/i);
    assert.equal(await page.isDisabled("#ga-delete-ack"), true);
    await page.waitForFunction(() => /could not be checked/.test(document.getElementById("ga-alert").textContent));
    await sound(page, `orders not read at ${width}`);
    live[GET] = piece();
    await again.focus(); await page.keyboard.press("Enter");
    await page.waitForSelector("#ga-delete-ack:enabled");
    assert.match(await panel(page), /^No order uses this piece/i);
    assert.equal(await focused(page), "Delete this piece?");
    await context.close();
  }
});

test("a read that ends after Keep the piece changes nothing in a panel opened since", async () => {
  const { page, context } = await open(VIEW, { [GET]: piece() });
  await shown(page, "piece");
  const release = await holdReads(context);
  await page.click("#ga-piece-delete");
  await page.click("#ga-delete-cancel");
  release();
  await page.waitForTimeout(300);
  assert.equal(await page.isDisabled("#ga-delete-ack"), true);
  await askDelete(page);
  await context.close();
});

test("refused because the order was just paid: a second Enter sends nothing, the old text goes at once, and the box waits for the new one", async () => {
  const unpaid = { on_delete: { unpaid_checkout: true, kept: null, kept_until: null }, orders: [order(1, "Awaiting payment", false)] };
  for (const fails of [false, true]) {
    const { page, context, live, log } = await open(VIEW, { [GET]: piece(unpaid), [DELETE]: no(409, "payment_in_progress") });
    await shown(page, "piece");
    await askDelete(page);
    assert.match(await panel(page), /checkout you started for this piece is closed/);
    await page.check("#ga-delete-ack");
    live[GET] = fails ? no(503, "x") : piece(PAID);
    const release = await holdReads(context);
    await page.focus("#ga-delete-confirm"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement.id === "ga-delete-status");
    assert.equal(await page.isChecked("#ga-delete-ack"), false);
    assert.equal(await page.isDisabled("#ga-delete-ack"), true);
    assert.equal(await page.isDisabled("#ga-delete-confirm"), true);
    assert.doesNotMatch(await panel(page), /You are not charged/);
    await page.keyboard.press("Enter");
    release();
    if (fails) {
      await page.waitForFunction(() => document.activeElement.textContent === "Check again");
      assert.match(await panel(page), /could not be checked/);
      assert.equal(await page.isDisabled("#ga-delete-ack"), true);
    } else {
      await page.waitForFunction(() => document.activeElement.id === "ga-delete-ack");
      assert.match(await panel(page), /has a paid order/);
      assert.match(await text(page, "#ga-piece-prints"), /· In production$/);
    }
    assert.equal(log.filter((l) => l.method === "DELETE").length, 1);
    await context.close();
  }
});

test("library: a slow answer about printing moves no card; the place of Make a print is kept and cannot be reached before", async () => {
  const { page, context } = await open("/pieces/", {}, { width: 390 });
  let release;
  const held = new Promise((r) => (release = r));
  await context.route("**/v1/catalog", async (r) => { await held; return r.fallback(); });
  await context.route("**/v1/pieces", (r) => r.fulfill({ status: 200, headers: { "access-control-allow-origin": `http://${PROD_HOST}:${site.port}`, "access-control-allow-credentials": "true" }, json: list(summary(), summary(ID2)).json }));
  await page.reload();
  await page.waitForSelector("#ga-pieces-grid li:nth-child(2)");
  const tops = () => page.$$eval("#ga-pieces-grid li", (li) => li.map((x) => x.getBoundingClientRect().top + scrollY));
  const was = await tops(), print = page.locator('#ga-pieces-grid a[href^="/pieces/proof/"]').first();
  assert.equal(await print.isVisible(), false);
  release();
  await print.waitFor({ state: "visible" });
  assert.deepEqual(await tops(), was);
  await context.close();
});

test("piece page: signed out, offline, error, not found and a broken address each have one h1 with the focus; sign-in comes back to this piece", async () => {
  for (const [what, path, answer, state, h1] of [
    ["signed out", VIEW, no(401, "unauthenticated"), "signin", "Sign in to see this piece"],
    ["error", VIEW, no(503, "storage_unavailable"), "error", "This piece could not be loaded"],
    ["not found", VIEW, no(404, "not_found"), "notfound", "Not found"],
    ["broken address", "/pieces/view/?id=x", piece(), "notfound", "Not found"],
  ]) for (const width of [1440, 320]) {
    const { page, context } = await open(path, { [GET]: answer }, { width });
    await shown(page, state);
    assert.deepEqual(await page.$$eval("main h1", (h) => h.filter((x) => x.checkVisibility()).map((x) => x.textContent)), [h1], what);
    assert.equal(await focused(page), h1, what);
    if (state === "signin") assert.equal(await page.getAttribute('[data-state="signin"] a', "href"), `/account/?next=${encodeURIComponent(VIEW)}`);
    await sound(page, `${what} at ${width}`);
    await context.close();
  }
});

test("piece page: loading has a heading; offline, Retry keeps the focus on a heading until the piece is there", async () => {
  const { page, context, live } = await open("/pieces/", {});
  let hold = true, offline = true;
  await context.route(`**/v1/pieces/${ID}`, async (r) => { if (offline) return r.abort("internetdisconnected"); while (hold) await new Promise((ok) => setTimeout(ok, 50)); return r.fallback(); });
  live[GET] = piece();
  await page.goto(`http://${PROD_HOST}:${site.port}${VIEW}`);
  await shown(page, "offline");
  assert.equal(await focused(page), "This piece could not be loaded");
  offline = false;
  await page.click('[data-state="offline"] [data-retry]');
  await shown(page, "loading");
  assert.equal(await focused(page), "Loading your piece…");
  hold = false;
  await shown(page, "piece");
  assert.equal(await focused(page), "Your piece");
  await context.close();
});

test("signed out while deleting: nothing is deleted and sign-in comes back to this piece", async () => {
  const { page, context } = await open(VIEW, { [GET]: piece(), [DELETE]: no(401, "unauthenticated") });
  await shown(page, "piece");
  await askDelete(page);
  await page.check("#ga-delete-ack");
  await page.click("#ga-delete-confirm");
  await shown(page, "signin");
  assert.equal(await focused(page), "Sign in to see this piece");
  assert.equal(await page.getAttribute('[data-state="signin"] a', "href"), `/account/?next=${encodeURIComponent(VIEW)}`);
  await context.close();
});
