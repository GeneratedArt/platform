/**
 * /checkout/ (REL-402 #57, REL-403 #59; client side, Session 05).
 * details → quote → handoff, against S07's server:
 *   GET  /v1/pieces/:id/proofs/:pid   the picture, words and proof beside the order
 *   GET  /v1/session                  verified email (POST /v1/orders takes it from there)
 *   GET  /v1/catalog                  shippable countries
 *   GET  /v1/consents, /v1/consents/texts, POST /v1/consents   print consent
 *   POST /v1/quotes, GET /v1/quotes/:id
 *   POST /v1/orders (Idempotency-Key), POST /v1/orders/:id/checkout
 *   GET /v1/orders/:id, POST /v1/orders/:id/cancel   an unpaid order that holds one of the prints
 * Every amount comes from the quote. The address lives in this tab only
 * (sessionStorage), so it survives a reload and an expired price; it is
 * never logged or put in a URL.
 */
import { consumerFetch, consumerJson, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { onStep, paintSteps } from "./lib/steps";
import { taxLine } from "./lib/tax";
import { stepHref } from "./proof/model";
import { sizeOf, type Cart } from "./cart/model";
import { KEPT_KEY } from "./orders/handover";
import {
  EMPTY_ADDRESS, FIELDS, checkoutFailure, countryName, deliverTo, errorSummary, formatPrice, isProofId, localErrors, normalise,
  orderKey, parseSavedCheckout, printsText, quoteView, savedKey,
  type Address, type CheckoutScreen, type Failure, type FieldError, type OrderRead, type Quote, type Saved,
} from "./checkout/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const root = $("ga-checkout")!;
const params = new URLSearchParams(location.search);
// ?cart=1 orders the cart (#89); "cart" then stands where the proof id does.
const fromCart = params.get("cart") === "1";
const proofId = fromCart ? "cart" : (params.get("proof") ?? "");
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const now = () => Math.floor(Date.now() / 1000);

let saved: Saved = { proof_id: proofId, account: "", address: null, quote_id: null, order_id: null, refill: null };
let quote: Quote | null = null;
let countries: string[] = [];
let consent: { needed: boolean; purpose: string; policy_version: string; text_hash: string } | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let busy = false;
let cart: Cart = { items: [] };
let retryFn: (() => void) | null = null;

function store() { try { sessionStorage.setItem(savedKey(proofId), JSON.stringify(saved)); } catch { /* private mode: the page still works */ } }
const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

function show(screen: CheckoutScreen, msg?: string) {
  root.dataset.screen = screen;
  for (const s of Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-screen]"))) s.hidden = s.dataset.screen !== screen;
  steps();
  const sec = root.querySelector<HTMLElement>(`:scope > [data-screen="${screen}"]`);
  if (msg !== undefined) sec?.querySelectorAll<HTMLElement>("[data-msg]").forEach((p) => { p.textContent = msg; });
  const h = sec?.querySelector<HTMLElement>("h1");
  if (h) focusHeading(h);
}

const PIECE = /^[0-9a-f-]{36}$/;
/** The piece of this proof: as the address names it, until its proof was not found there or the price says which it is. */
let named = PIECE.test(params.get("piece") ?? "") ? params.get("piece") : null;

/** The cart holds several pieces, so its first steps lead there; one print's lead to its own proof, or to the pieces while it is not known which. */
function steps() {
  const at = root.dataset.screen!, piece = item?.piece_id ?? quote?.piece_id ?? named;
  paintSteps(root, at === "earlier" ? "handoff" : at, (step) =>
    step === "details" || step === "quote" ? location.pathname + location.search : fromCart ? "/cart/" : piece ? stepHref(piece, step, proofId) : "/pieces/");
  for (const a of Array.from(root.querySelectorAll<HTMLAnchorElement>("[data-back-proof]"))) {
    a.href = !fromCart && piece ? stepHref(piece, "proof", proofId) : "/pieces/";
    if (a.id === "ga-co-to-proof") a.hidden = fromCart || !piece;
  }
}

// ── the print being ordered ──────────────────────────────────────────────
interface Variant { id: string; name: string; paper: string; price: { amount_minor: number; currency: string; varies_by_country?: true } }
let products: Array<{ name: string; variants: Variant[] }> = [];
interface ItemProof { version: number; state: string; variant: { id: string }; artwork: { description: string; preview_url: string } }
let item: { piece_id: string; proof: ItemProof } | null = null;
let picture: string | null = null;

/** Beside the order only: a print whose piece cannot be read is ordered just the same. */
async function loadItem(pieceId: string | null | undefined) {
  if (fromCart || item || !pieceId) return;
  try {
    const { proof } = await api<{ proof: ItemProof }>(`/v1/pieces/${encodeURIComponent(pieceId)}/proofs/${encodeURIComponent(proofId)}`);
    item = { piece_id: pieceId, proof };
    paintItem();
    picture = URL.createObjectURL(await (await consumerFetch(`${proof.artwork.preview_url}?size=small`)).blob());
    paintItem();
  } catch (e) { // the words that are there stay
    if (!item && e instanceof ApiError && e.status === 404 && named === pieceId) { named = null; steps(); }
  }
}

function paintItem() {
  if (!item) return;
  const { proof } = item;
  const product = products.find((p) => p.variants.some((v) => v.id === proof.variant.id));
  const v = product?.variants.find((x) => x.id === proof.variant.id);
  const words = (tag: string, text: string, cls = "") => { const e = document.createElement(tag); e.textContent = text; e.className = cls; return e; };
  const approved = proof.state === "approved";
  for (const box of Array.from(root.querySelectorAll<HTMLElement>("[data-co-item]"))) {
    box.textContent = "";
    if (picture) { const img = document.createElement("img"); img.src = picture; img.alt = ""; box.append(img); } // the words beside it describe it
    const text = document.createElement("div");
    const full = box.dataset.coItem !== "short"; // the list below it has the rest
    if (v) text.append(words("p", v.name.startsWith(product!.name) ? v.name : `${product!.name} · ${v.name}`, "ga-co-strong"));
    if (v && full) text.append(words("p", v.paper));
    if (approved && full) text.append(words("p", `Proof ${proof.version} · approved · printed from exactly that file`, "ga-co-help"));
    text.append(words("p", proof.artwork.description, "ga-co-help"));
    box.append(text);
    box.hidden = false;
  }
  if (v) {
    const price = `${formatPrice(v.price.amount_minor, v.price.currency)}${v.price.varies_by_country ? " · depends on the country" : ""}`;
    $("ga-co-sofar")!.replaceChildren(...[["Paper", v.paper], ["Proof", `Proof ${proof.version} · ${approved ? "approved" : "not approved yet"}`], ["Print", price], ["Shipping", "Worked out from your address"], ["Tax", taxLine("price")]]
      .flatMap(([k, x]) => [words("dt", k), words("dd", x)]));
  }
  steps();
}

function fail(f: Failure) {
  if (f.screen === "failed") retryFn = retryFn ?? (() => void start());
  if (f.screen === "details") return detailsProblem(f.message, f.unshippable);
  if (f.screen === "quote") return renderQuote(true, f.message);
  if (f.screen === "handoff") return handoffNote(f);
  show(f.screen, f.message);
}
function asFailure(e: unknown, extra: { order_id?: string; country?: string } = {}): Failure {
  if (!(e instanceof ApiError)) return checkoutFailure(500, "error");
  const oid = typeof e.detail?.order_id === "string" ? (e.detail.order_id as string) : undefined;
  return checkoutFailure(e.kind === "http" ? e.status : 0, e.kind === "http" ? e.code : e.kind, { ...extra, ...(oid ? { order_id: oid } : {}) });
}
const api = consumerJson;
const readCart = () => consumerJson<Cart>("/v1/cart");
async function putBack(lines: NonNullable<Quote["lines"]>) {
  for (const l of lines) await api(`/v1/cart/items/${l.proof_id}`, { method: "PUT", body: { quantity: l.quantity } });
}
/** The earlier order is, or is about to be, paid: its prints leave the cart again. */
async function takeOut(orderId: string) {
  if (saved.refill?.order_id !== orderId) return;
  await Promise.all(saved.refill.proof_ids.map((p) => api(`/v1/cart/items/${p}`, { method: "DELETE" }).catch(() => null))); // gone already, or left in: the buyer can remove it
}
/** "unquotable_item" names the print and the reason a single one would have had. */
function cartFailure(e: unknown, country?: string): Failure | null {
  if (!(e instanceof ApiError) || e.code !== "unquotable_item") return null;
  const f = checkoutFailure(409, String(e.detail?.reason ?? ""), { country });
  const i = cart.items.findIndex((x) => x.proof_id === e.detail?.proof_id);
  return { ...f, screen: "details", message: i < 0 ? f.message : `Print ${i + 1} · ${sizeOf(cart.items[i])}: ${f.message} You can remove it from the cart and order the others.` };
}

// ── details ──────────────────────────────────────────────────────────────
function buildFields(a: Address) {
  const box = $("ga-co-fields")!;
  box.textContent = "";
  for (const f of FIELDS) {
    const wrap = document.createElement("div");
    wrap.className = "ga-field";
    const id = `ga-co-${f.field}`;
    const label = document.createElement("label");
    label.className = "ga-label"; label.htmlFor = id;
    label.textContent = f.label + (f.optional ? " (optional)" : "");
    let input: HTMLInputElement | HTMLSelectElement;
    if (f.field === "country") {
      const sel = document.createElement("select");
      sel.append(new Option("Choose a country", ""));
      for (const c of countries) sel.append(new Option(countryName(c), c));
      sel.value = countries.includes(a.country) ? a.country : "";
      input = sel;
    } else {
      const inp = document.createElement("input");
      inp.type = "text"; inp.maxLength = f.max; inp.value = a[f.field];
      if (f.field === "postal_code") inp.inputMode = "text";
      input = inp;
    }
    input.id = id; input.name = f.field; input.className = "ga-input";
    input.autocomplete = f.autocomplete as AutoFill;
    if (!f.optional) input.required = true;
    const describe: string[] = [];
    if (f.help) { const h = document.createElement("p"); h.className = "ga-co-help"; h.id = `${id}-help`; h.textContent = f.help; describe.push(h.id); wrap.append(label, input, h); }
    else wrap.append(label, input);
    const err = document.createElement("p"); err.className = "ga-co-error"; err.id = `${id}-error`; err.hidden = true;
    wrap.append(err);
    if (f.field === "country") {
      const warn = document.createElement("div"); warn.className = "ga-notice ga-notice--warn"; warn.id = "ga-co-unshippable"; warn.tabIndex = -1; warn.hidden = true;
      wrap.append(warn);
    }
    if (describe.length) input.setAttribute("aria-describedby", describe.join(" "));
    box.append(wrap);
  }
}

function readForm(): Address {
  const a = { ...EMPTY_ADDRESS };
  for (const f of FIELDS) a[f.field] = ($<HTMLInputElement>(`ga-co-${f.field}`)?.value ?? "");
  return normalise(a);
}

function clearErrors() {
  $("ga-co-summary")!.hidden = true;
  $("ga-co-problem")!.hidden = true;
  $("ga-co-unshippable")!.hidden = true;
  for (const f of FIELDS) {
    const input = $(`ga-co-${f.field}`)!, err = $(`ga-co-${f.field}-error`)!;
    input.removeAttribute("aria-invalid"); err.hidden = true; err.textContent = "";
    input.setAttribute("aria-describedby", (input.getAttribute("aria-describedby") ?? "").split(" ").filter((x) => x && !x.endsWith("-error")).join(" "));
  }
}

function showFieldErrors(errors: FieldError[]) {
  const items = errorSummary(errors);
  const list = $("ga-co-summary-list")!;
  list.textContent = "";
  for (const it of items) {
    const field = it.field === "ship_to" ? "name" : it.field;
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#ga-co-${field}`;
    a.textContent = `${it.label}: ${it.message}`;
    a.addEventListener("click", (ev) => { ev.preventDefault(); $(`ga-co-${field}`)?.focus(); });
    li.append(a); list.append(li);
    const input = $(`ga-co-${field}`), err = $(`ga-co-${field}-error`);
    if (input && err) {
      err.textContent = it.message; err.hidden = false; err.setAttribute("role", "alert");
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), err.id].filter(Boolean).join(" "));
    }
  }
  const sum = $("ga-co-summary")!;
  $("ga-co-summary-lead")!.textContent = items.length === 1 ? "There is 1 problem with the address:" : `There are ${items.length} problems with the address:`;
  sum.hidden = false;
  sum.focus();
}

function detailsProblem(message: string, unshippable = false) {
  if (root.dataset.screen !== "details") show("details");
  if (unshippable) {
    const w = $("ga-co-unshippable")!;
    w.textContent = ""; const lab = document.createElement("span"); lab.className = "ga-label"; lab.textContent = "Not delivered"; const p = document.createElement("p"); p.textContent = message;
    w.append(lab, p); w.hidden = false;
    $("ga-co-country")!.setAttribute("aria-invalid", "true");
    w.focus();
    return;
  }
  const box = $("ga-co-problem")!;
  box.querySelector("[data-msg]")!.textContent = message;
  box.hidden = false; box.focus();
}

async function loadConsent() {
  try {
    const [texts, mine] = await Promise.all([
      consumerJson<{ policy_version: string; texts: Array<{ purpose: string; body: string; text_hash: string }> }>("/v1/consents/texts?locale=en"),
      consumerJson<{ consents: Array<{ purpose: string; state: string; policy_version: string }> }>("/v1/consents"),
    ]);
    const t = texts.texts.find((x) => x.purpose === "print_and_send_to_printer");
    if (!t) { consent = null; return; }
    // Live as the server reads it: the latest event for the purpose is "given".
    // A policy that requires re-consent shows as 403 consent_required on the order.
    const live = mine.consents.some((c) => c.purpose === t.purpose && c.state === "given");
    consent = { needed: !live, purpose: t.purpose, policy_version: texts.policy_version, text_hash: t.text_hash };
    $("ga-co-consent-body")!.textContent = t.body;
    $("ga-co-consent")!.hidden = live;
  } catch { consent = null; $("ga-co-consent")!.hidden = true; }
}

async function submitDetails(ev: Event) {
  ev.preventDefault();
  if (busy) return;
  clearErrors();
  const a = readForm();
  saved.address = a;
  // The saved price is for the address it was made with. Until there is a new one, a reload starts from
  // the address. With an order made from it, a reload leads to that order, which names its own address.
  if (!saved.order_id) saved.quote_id = null;
  store();
  const errs = localErrors(a);
  if (errs.length) return showFieldErrors(errs);
  if (consent?.needed && !$<HTMLInputElement>("ga-co-consent-box")!.checked) {
    detailsProblem("Tick the box to agree that the print partner may receive the image file, the print size, your name and your delivery address. We cannot make the print without it.");
    $("ga-co-consent-box")!.focus();
    return;
  }
  await requestQuote(a, false);
}

async function requestQuote(a: Address, renewing: boolean) {
  busy = true;
  const btn = renewing ? $("ga-co-renew")! : $("ga-co-price")!;
  btn.setAttribute("aria-busy", "true");
  announce(renewing ? "Getting a new price." : "Getting the full price.");
  try {
    if (consent?.needed) {
      await consumerJson("/v1/consents", { method: "POST", body: { purpose: consent.purpose, policy_version: consent.policy_version, text_hash: consent.text_hash, age_18: true, locale: "en" } });
      consent.needed = false;
    }
    // Our own order emptied the cart: a new address prices the same prints again.
    if (fromCart && saved.order_id && quote?.lines && !(await readCart()).items.length) {
      saved.refill = { order_id: saved.order_id, proof_ids: quote.lines.map((l) => l.proof_id) }; store();
      await putBack(quote.lines);
    }
    const body = fromCart ? { items: (cart = await readCart()).items.map((i) => ({ proof_id: i.proof_id, quantity: i.quantity })), ship_to: a } : { proof_id: proofId, ship_to: a };
    if (!cart.items.length && fromCart) return location.replace("/cart/");
    const r = await consumerJson<{ quote: Quote }>("/v1/quotes", { method: "POST", body });
    quote = r.quote; saved.quote_id = quote.id; saved.order_id = null; store();
    void loadItem(quote.piece_id);
    renderQuote(false, undefined, renewing);
  } catch (e) {
    if (e instanceof ApiError && e.kind === "http" && e.status === 422 && e.code === "invalid_address") {
      // The server's own field list (quotes/address.ts).
      const fields = Array.isArray(e.detail?.fields) ? (e.detail!.fields as FieldError[]) : [];
      return showFieldErrors(fields.length ? fields : [{ field: "ship_to", code: "invalid_format" }]);
    }
    fail(cartFailure(e, a.country) ?? asFailure(e, { country: a.country }));
  } finally {
    busy = false; btn.removeAttribute("aria-busy");
  }
}
// ── quote ────────────────────────────────────────────────────────────────
function newDestination(): string {
  const a = saved.address;
  return a ? [a.name, a.line1, a.line2, `${a.postal_code} ${a.city}`.trim(), a.region, countryName(a.country)].filter(Boolean).join(", ") : countryName(quote!.ship_to.country);
}
function renderQuote(forceExpired: boolean, message?: string, renewed = false) {
  if (!quote) return show("details");
  if (expiryTimer) clearTimeout(expiryTimer);
  const v = quoteView(quote, now(), tz);
  const expired = forceExpired || v.expired;
  const rows = $("ga-co-rows")!;
  rows.textContent = "";
  for (const r of v.rows) {
    const tr = document.createElement("tr"); const th = document.createElement("th"); th.scope = "row"; th.textContent = r.label; const td = document.createElement("td"); td.textContent = r.value;
    tr.append(th, td); rows.append(tr);
  }
  $("ga-co-total")!.textContent = v.total;
  $("ga-co-total-side")!.textContent = v.total;
  $("ga-co-delivery")!.textContent = v.delivery;
  $("ga-co-valid")!.textContent = v.validUntil;
  $("ga-co-to")!.textContent = newDestination();
  const exp = $("ga-co-expired")!, renewedBox = $("ga-co-renewed")!;
  exp.hidden = !expired;
  if (expired) exp.querySelector("[data-msg]")!.textContent = message ?? "This price has expired";
  renewedBox.hidden = !(renewed && !expired);
  const cont = $("ga-co-continue")!, renew = $<HTMLButtonElement>("ga-co-renew")!;
  cont.setAttribute("aria-disabled", String(expired));
  $("ga-co-continue-reason")!.textContent = expired ? "Get a new price first: this one is no longer valid." : "";
  renew.hidden = !expired;
  const was = root.dataset.screen;
  if (was !== "quote") show("quote");
  if (expired) exp.focus();
  else if (renewed) { renewedBox.focus(); announce("New price made."); }
  if (!expired) expiryTimer = setTimeout(() => renderQuote(true), Math.max(0, (quote.expires_at - now()) * 1000));
}

function continueToHandoff() {
  if (!quote) return;
  if ($("ga-co-continue")!.getAttribute("aria-disabled") === "true") { $("ga-co-renew")!.focus(); return; }
  if (quote.expires_at <= now()) return renderQuote(true);
  const total = formatPrice(quote.total.amount_minor, quote.currency);
  $("ga-co-amount")!.textContent = total;
  $("ga-co-h-amount")!.textContent = total;
  $("ga-co-h-valid")!.textContent = `until ${quoteView(quote, now(), tz).validUntil}`;
  $("ga-co-handoff-note")!.hidden = true;
  $("ga-co-dup")!.hidden = true;
  show("handoff");
}

// ── handoff ──────────────────────────────────────────────────────────────
interface OrderReply { order: { id: string; public_number: string; status: string; total_minor: number; currency: string }; checkout: { url: string; expires_at: number } | null }
let duplicateConfirmed = false;

function handoffNote(f: Failure) {
  if (root.dataset.screen !== "handoff") show("handoff");
  if (f.orderId && f.retry) { saved.order_id = f.orderId; store(); } // our order, whose page did not open
  const box = $("ga-co-handoff-note")!;
  box.querySelector("[data-msg]")!.textContent = f.message;
  box.hidden = false;
  $("ga-co-dup")!.hidden = !f.duplicate;
  box.focus();
}

function leave(url: string) {
  // Only the provider's https page; never a URL from anywhere but the API.
  let u: URL;
  try { u = new URL(url); } catch { return fail(checkoutFailure(502, "payment_provider_unavailable")); }
  if (u.protocol !== "https:") return fail(checkoutFailure(502, "payment_provider_unavailable"));
  announce("Opening the payment page.");
  location.assign(u.href);
}

/** `done` says what has already happened, in front of whatever comes next. */
async function goToPayment(done = "") {
  if (busy || !quote) return;
  const dupBox = $<HTMLInputElement>("ga-co-dup-box")!;
  if (!$("ga-co-dup")!.hidden) {
    if (!dupBox.checked) { dupBox.focus(); return; }
    duplicateConfirmed = true;
  }
  busy = true;
  const go = $(root.dataset.screen === "earlier" ? "ga-co-replace" : "ga-co-go")!;
  go.setAttribute("aria-busy", "true");
  try {
    // This price is already an order made in this tab: reopen its page.
    if (saved.order_id && !duplicateConfirmed) {
      const r = await api<{ checkout: { url: string } }>(`/v1/orders/${saved.order_id}/checkout`, { method: "POST" });
      return leave(r.checkout.url);
    }
    const key = orderKey(sessionStorage, duplicateConfirmed ? `${quote.id}.dup` : quote.id, randomKey);
    const r = await api<OrderReply>("/v1/orders", { method: "POST", headers: { "Idempotency-Key": key }, body: duplicateConfirmed ? { quote_id: quote.id, confirm_duplicate: true } : { quote_id: quote.id } });
    saved.order_id = r.order.id; store();
    $("ga-co-h-number")!.textContent = r.order.public_number;
    if (done) show("handoff"); // what a Back finds: the choice is made
    if (r.checkout?.url) return leave(r.checkout.url);
    // No open session (already paid or no longer payable): the return page reads the state.
    location.assign(`/checkout/return/?o=${encodeURIComponent(r.order.id)}`);
  } catch (e) {
    let f = asFailure(e);
    if (e instanceof ApiError && e.code === "open_order_exists") {
      try { return await showEarlier(String(e.detail?.order_id), done && `${done}Another unpaid order has one of these prints.`); } catch { /* the words of `f` */ }
    }
    f = { ...f, message: done + f.message };
    if (e instanceof ApiError && e.code === "already_paid" && saved.order_id) return location.assign(`/checkout/return/?o=${encodeURIComponent(saved.order_id)}`);
    if (e instanceof ApiError && e.code === "consent_required") {
      // Withdrawn or out of date since the details step: ask again there.
      if (consent) consent.needed = true;
      $("ga-co-consent")!.hidden = false;
      $<HTMLInputElement>("ga-co-consent-box")!.checked = false;
      show("details");
      return detailsProblem(f.message);
    }
    fail(f);
  } finally {
    busy = false; go.removeAttribute("aria-busy");
  }
}

// ── an unpaid order already holds one of the prints ──────────────────────
let earlier: OrderRead | null = null;

function earlierNote(message: string) {
  const box = $("ga-co-earlier-note")!;
  box.querySelector("p")!.textContent = message;
  box.hidden = !message;
  if (message) box.focus();
}

async function showEarlier(id: string, note: string) {
  const { order: o } = await api<{ order: OrderRead }>(`/v1/orders/${id}`);
  if (o.status !== "awaiting_payment") throw new Error("order_changed");
  earlier = o;
  $("ga-co-earlier-why")!.textContent = `It has ${fromCart ? "a print from your cart" : "this print"}, and we keep one unpaid order for each print. Choose which one to go on with.`;
  $("ga-co-old-number")!.textContent = o.public_number;
  $("ga-co-old-prints")!.textContent = printsText(o.items.map((i) => ({ size: i.size_label, qty: i.qty })));
  $("ga-co-old-total")!.textContent = formatPrice(o.total_minor, o.currency);
  $("ga-co-old-to")!.textContent = deliverTo(o);
  $("ga-co-new-prints")!.textContent = printsText((quote!.cart_hash && quote!.lines ? quote!.lines : [{ variant: quote!.variant, quantity: 1 }]).map((l) => ({ size: l.variant.size_label, qty: l.quantity })));
  $("ga-co-new-total")!.textContent = formatPrice(quote!.total.amount_minor, quote!.currency);
  $("ga-co-new-to")!.textContent = newDestination();
  $("ga-co-pay-old")!.hidden = !o.can_resume;
  show("earlier");
  earlierNote(note);
}

/** Runs one of the two choices; a refusal stays on this screen, with both still open. */
async function onEarlier(buttonId: string, run: (id: string) => Promise<void>, refused: (e: ApiError) => string | null) {
  if (busy || !earlier) return;
  const btn = $(buttonId)!, id = earlier.id;
  busy = true; btn.setAttribute("aria-busy", "true");
  try { await run(id); } catch (e) {
    const f = asFailure(e);
    const words = e instanceof ApiError && e.kind === "http" ? refused(e) : null;
    if (words === null && e instanceof ApiError && (e.code === "already_paid" || e.code === "payment_pending")) { await takeOut(id); location.assign(`/checkout/return/?o=${encodeURIComponent(id)}`); }
    else if (words !== null || f.retry) earlierNote(words ?? f.message);
    else fail(f);
  } finally { busy = false; btn.removeAttribute("aria-busy"); }
}

const payEarlier = () => onEarlier("ga-co-pay-old",
  async (id) => {
    const r = await api<{ checkout: { url: string } }>(`/v1/orders/${id}/checkout`, { method: "POST" });
    await takeOut(id);
    leave(r.checkout.url);
  },
  (e) => (e.code === "not_payable" ? "That order can no longer be paid. Cancel it to use the new details." : null));

async function replaceEarlier() {
  if (busy || !quote || !earlier) return;
  if (quote.expires_at <= now()) return renderQuote(true); // nothing is cancelled for a price that is gone
  let cancelled = false;
  await onEarlier("ga-co-replace", async (id) => {
    await api(`/v1/orders/${id}/cancel`, { method: "POST", headers: { "Idempotency-Key": randomKey() }, body: { unpaid_only: true } });
    cancelled = true;
    // Back from its payment page: the prints of this price had left the cart.
    if (saved.refill?.order_id === id && quote!.lines) await putBack(quote!.lines).catch(() => null);
  }, (e) => {
    if (e.code === "already_paid" || e.code === "payment_pending") {
      try { sessionStorage.setItem(KEPT_KEY, earlier!.id); } catch { /* the return page still shows that order */ }
      return null;
    }
    return e.status === 401 ? null : "We could not cancel the earlier order just now. Nothing was changed. Try again in a moment, or pay the earlier order.";
  });
  if (cancelled) await goToPayment(`Order ${earlier.public_number} is cancelled. `);
}

// ── start and re-entry ───────────────────────────────────────────────────
async function start() {
  retryFn = null;
  if (!fromCart && !isProofId(proofId)) return show("notfound");
  if (fromCart) {
    $("ga-co-back-cart")!.hidden = false;
    $("ga-co-dup")!.querySelector("span")!.textContent = "Yes, I want another copy of a print I already paid for.";
  }
  let session: { account: { id: string; kind: string }; has_email: boolean; email?: string };
  try { session = await consumerJson("/v1/session"); } catch (e) { return fail(asFailure(e)); }
  if (session.account.kind !== "member" || !session.has_email || !session.email) return show("email");
  $("ga-co-email")!.textContent = session.email;
  saved = { ...saved, account: session.account.id };
  try { saved = parseSavedCheckout(sessionStorage.getItem(savedKey(proofId)), proofId, session.account.id); } catch { /* no storage */ }
  store(); // another account's address is gone from this tab

  try {
    const cat = await consumerJson<{ shippable_countries: string[]; products?: typeof products }>("/v1/catalog");
    products = cat.products ?? [];
    countries = [...cat.shippable_countries].sort((x, y) => countryName(x).localeCompare(countryName(y)));
  } catch (e) { return fail(asFailure(e)); }
  buildFields(saved.address ?? EMPTY_ADDRESS);
  await loadConsent();
  void loadItem(named);

  // Re-entry: an order made in this tab goes to its return page; an open quote to the summary.
  if (saved.quote_id) {
    try {
      quote = (await consumerJson<{ quote: Quote }>(`/v1/quotes/${saved.quote_id}`)).quote;
      if ((fromCart ? !!quote.cart_hash : quote.proof_id === proofId) && quote.state !== "superseded") {
        const made = quote.state === "redeemed" ? saved.order_id : null;
        // Cancelled since, in another tab: this tab starts over with the address it has.
        const o = made ? await api<{ order: OrderRead }>(`/v1/orders/${made}`).catch(() => null) : null;
        if (made && o?.order.status !== "cancelled") return location.replace(`/checkout/return/?o=${encodeURIComponent(made)}`);
        if (!made) void loadItem(quote.piece_id);
        if (!made) return renderQuote(quote.state !== "open");
      }
    } catch { /* fall back to the details */ }
    quote = null; saved.quote_id = null; saved.order_id = null; store();
  }
  if (fromCart) {
    try { cart = await readCart(); } catch (e) { return fail(asFailure(e)); }
    if (!cart.items.length) return location.replace("/cart/");
    $("ga-co-sofar")!.querySelector("dd")!.textContent = `${cart.items.reduce((n, i) => n + i.quantity, 0)} from your cart, approved`;
  }
  show("details");
}

$("ga-co-form")!.addEventListener("submit", submitDetails);
$("ga-co-change")!.addEventListener("click", () => { buildFields(saved.address ?? EMPTY_ADDRESS); show("details"); });
$("ga-co-renew")!.addEventListener("click", () => { if (saved.address) void requestQuote(saved.address, true); else show("details"); });
$("ga-co-continue")!.addEventListener("click", continueToHandoff);
$("ga-co-go")!.addEventListener("click", () => void goToPayment());
$("ga-co-replace")!.addEventListener("click", () => void replaceEarlier());
$("ga-co-pay-old")!.addEventListener("click", () => void payEarlier());
$("ga-co-earlier-back")!.addEventListener("click", () => { if (quote) renderQuote(false); });
$("ga-co-stay")!.addEventListener("click", () => { if (quote) renderQuote(false); });
root.querySelector<HTMLButtonElement>("[data-retry]")!.addEventListener("click", () => { const f = retryFn; retryFn = null; void (f ? f() : start()); });
onStep(root, (step) => {
  if (step !== "details" && step !== "quote") return false;
  if (!busy) $(step === "details" ? "ga-co-change" : "ga-co-stay")!.click();
  return true;
});
// Back to the proof and forward again keeps what was typed. Not beside a price: that one is for the address it was made with.
addEventListener("pagehide", () => { if (root.dataset.screen === "details" && !saved.quote_id && $("ga-co-name")) { saved.address = readForm(); store(); } });
void start();
