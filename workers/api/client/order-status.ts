/**
 * /checkout/return/ (REL-403 #59), /orders/ (list, REL-504 #68) and
 * /orders/view/ (REL-405 #65, REL-504 #68, REL-410 #61), client side
 * (Session 05). One bundle, three pages:
 *   GET  /v1/orders                       the buyer's own orders (orders/list.ts)
 *   POST /v1/orders/:id/cancel            #66 cancel dialog (orders/cancel.ts)
 *   GET  /v1/orders/:id[?refresh=1]       state, amounts, refunds, review
 *   POST /v1/orders/:id/checkout          a new or the same payment page
 *   POST /v1/orders/link/exchange {token} status link → one-order session
 *   DELETE /v1/orders/link/session        end that session
 *   GET  /v1/orders/:id/receipt[?format=text]
 *   POST /v1/orders/:id/address           #67 correction (owner, attention)
 *   GET|POST /v1/orders/:id/issues        #68 report a problem
 *   GET|PATCH /v1/orders/:id/certificate  #86 certificate number and public title
 * Nothing on these pages is read from the URL but the order id; the result
 * is always the server's.
 */
import { consumerFetch, consumerJson, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { taxLine } from "./lib/tax";
import {
  EMPTY_ADDRESS, FIELDS, ISSUE_MAX, ISSUE_TYPES, ISSUE_WORDS, STEP_WORDS, addressFixFailure, canOrderAgain, countryName, dateWithZone, deliverTo, deliveryText,
  errorSummary, formatPrice, fragmentToken, isOrderId, issueFailure, issueLocalError, localErrors, normalise, orderNotice, partnerText, paymentWaits, readByOwner, refundOpen, refundRows, returnView,
  safeTrackingUrl, statusPill, timelineOf, unpaidCancelText,
  type Action, type Address, type CancelOutcome, type FieldError, type OrderRead,
} from "./checkout/model";
import { proofHref, viewHref } from "./pieces/model";
import { cancelSection, cancelUnpaid } from "./orders/cancel";
import { KEPT_KEY, LOOKUP_KEY } from "./orders/handover";
import { ordersPage } from "./orders/list";
import { TITLE_HELP, TITLE_WARNING, UNTITLED, titleError, titleFailure } from "./verify/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const nowS = () => Math.floor(Date.now() / 1000);
const RETURN_KEY = "ga.checkout.return";
const VIA_KEY = (id: string) => `ga.order.via.${id}`;
const TONE_LABEL = { ok: "Done", info: "Status", warn: "Needs you", error: "Problem" } as const;
const TONE_CLASS = { ok: "ga-notice--ok", info: "", warn: "ga-notice--warn", error: "ga-notice--err" } as const;

function views(root: HTMLElement, view: string) {
  root.dataset.view = view;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-view-only]"))) el.hidden = el.dataset.viewOnly !== view;
}
function tone(el: HTMLElement, label: HTMLElement, t: keyof typeof TONE_LABEL) {
  el.className = `ga-notice ${TONE_CLASS[t]}`.trim();
  label.textContent = TONE_LABEL[t];
}
const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k: string) => { try { sessionStorage.removeItem(k); } catch { /* private mode */ } },
};

function itemText(o: OrderRead) {
  const it = o.items[0];
  if (o.items.length > 1) return `${o.items.reduce((n, i) => n + i.qty, 0)} prints`;
  return it ? [it.title, it.size_label].filter(Boolean).join(" · ") : "Print";
}

/** Follows only an https payment URL that came from the API. */
async function openPaymentPage(orderId: string, onError: (e: unknown) => void) {
  try {
    const r = await consumerJson<{ checkout: { url: string } }>(`/v1/orders/${orderId}/checkout`, { method: "POST" });
    const u = new URL(r.checkout.url);
    if (u.protocol !== "https:") throw new ApiError("http", 502, "payment_provider_unavailable");
    announce("Opening the payment page.");
    location.assign(u.href);
  } catch (e) { onError(e); }
}

const trackText = (carrier: string | null) => `Track the parcel${carrier ? ` with ${carrier}` : ""} (opens in a new tab)`;

/** After a cancel that did not go through: the state the server gave as its reason wins over an older read of the payment. */
function afterCancel(o: OrderRead, r?: CancelOutcome): string {
  if (!r) return "";
  if (r === "payment_pending" && o.status === "awaiting_payment") o.display_state = "pending";
  return r === "failed" && o.status !== "awaiting_payment" ? "" : unpaidCancelText(r);
}

/**
 * The description, and the picture when the read gives one (owner, piece
 * kept). A picture that cannot be read leaves the words.
 */
function artworkPainter(prefix: string) {
  let artUrl: string | null = null;
  return async (a: OrderRead["artwork"]) => {
    const img = $<HTMLImageElement>(`${prefix}-img`)!;
    $(prefix)!.hidden = !a;
    if (!a) return;
    $(`${prefix}-text`)!.textContent = a.description;
    if (!a.preview_url) { img.hidden = true; img.removeAttribute("src"); artUrl = null; return; }
    if (a.preview_url === artUrl) return;
    artUrl = a.preview_url;
    try {
      const blob = await (await consumerFetch(a.preview_url)).blob();
      img.alt = a.description;
      const url = URL.createObjectURL(blob);
      img.onload = img.onerror = () => URL.revokeObjectURL(url);
      img.src = url; img.hidden = false;
    } catch { img.hidden = true; artUrl = null; }
  };
}

// ── /checkout/return/ ───────────────────────────────────────────────────
async function returnPage(root: HTMLElement) {
  const q = new URLSearchParams(location.search).get("o");
  let orderId = isOrderId(q) ? q : null;
  if (orderId) {
    store.set(RETURN_KEY, orderId);
    // The id stays in this tab for a reload; the address bar keeps no parameter.
    history.replaceState(history.state, "", location.pathname);
  } else {
    const kept = store.get(RETURN_KEY);
    orderId = isOrderId(kept) ? kept : null;
  }
  if (!orderId) { views(root, "notfound"); $("ga-ret-h")!.textContent = "We could not find this order."; return focusHeading($("ga-ret-h")!); }
  const id = orderId;

  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polls = 0;
  let last: string | null = null;
  const paintArtwork = artworkPainter("ga-ret-art");

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.kind === "http" && e.status === 404) {
      views(root, "notfound"); $("ga-ret-h")!.textContent = "We could not find this order."; return focusHeading($("ga-ret-h")!);
    }
    if (e instanceof ApiError && e.kind === "http" && (e.code === "already_paid" || e.code === "not_payable")) return void load(true);
    $("ga-ret-error")!.textContent = e instanceof ApiError && e.kind === "offline"
      ? "You are offline. Your order is saved. Try again when you are back online."
      : "We could not read the order just now. Your order is saved and nothing more was charged. Try again.";
    views(root, "failed");
    $("ga-ret-retry")!.focus();
  };

  async function load(focus: boolean, tried?: CancelOutcome) {
    let o: OrderRead;
    try { o = (await consumerJson<{ order: OrderRead }>(`/v1/orders/${id}?refresh=1`)).order; } catch (e) { return fail(e); }
    const notCancelled = afterCancel(o, tried);
    const v = returnView(o, tz);
    $("ga-ret-h")!.textContent = o.display_state === "paid" ? "Thank you." : "Back from payment";
    tone($("ga-ret-notice")!, $("ga-ret-tone")!, v.tone);
    $("ga-ret-heading")!.textContent = v.heading;
    const kept = store.get(KEPT_KEY) !== id ? "" : o.display_state === "paid" ? "You had already paid" : o.display_state === "pending" ? "The bank already has a payment" : "";
    $("ga-ret-body")!.textContent = notCancelled + (kept && `This is your earlier order. ${kept} for it, so it was not cancelled and no new order was made. `) + v.body;
    $("ga-ret-number")!.textContent = o.public_number;
    $("ga-ret-item")!.textContent = itemText(o);
    const paper = [...new Set(o.items.map((i) => i.paper).filter(Boolean))].join(", ");
    $("ga-ret-paper")!.textContent = paper;
    $("ga-ret-paper")!.hidden = $("ga-ret-paper-t")!.hidden = !paper;
    void paintArtwork(o.items.length === 1 ? o.artwork : null); // several pieces: no single picture stands for them
    $("ga-ret-total")!.textContent = formatPrice(o.total_minor, o.currency);
    $("ga-ret-to")!.textContent = deliverTo(o);
    const box = $("ga-ret-actions")!;
    box.textContent = "";
    for (const a of v.actions) box.append(actionControl(a, o, fail, (r) => void load(true, r)));
    views(root, "result");
    const key = `${o.display_state}:${o.status}`;
    if (focus || key !== last) {
      $("ga-ret-notice")!.focus();
      if (last !== null) announce(v.heading);
    }
    last = key;
    if (pollTimer) clearTimeout(pollTimer);
    const pollNote = $("ga-ret-poll")!;
    if (v.poll && polls < 24) {
      pollNote.textContent = "Checking again in a few seconds.";
      pollTimer = setTimeout(() => { polls++; void load(false); }, 6000); // the server reads the provider at most once per 5 s per order
    } else pollNote.textContent = v.poll ? (o.display_state === "checking" ? "We still cannot read the payment." : "Still waiting for the bank.") + " Use “Check now”, or come back later: the order page will show it." : "";
  }

  function actionControl(a: Action, o: OrderRead, onError: (e: unknown) => void, reload: (r?: CancelOutcome) => void): HTMLElement {
    const orderId = o.id;
    const link = (text: string, href: string, primary = false) => { const el = document.createElement("a"); el.className = `ga-btn${primary ? " ga-btn--accent" : ""}`; el.href = href; el.textContent = text; return el; };
    const button = (text: string, fn: () => void, primary = true) => { const el = document.createElement("button"); el.type = "button"; el.className = `ga-btn${primary ? " ga-btn--accent" : ""}`; el.textContent = text; el.addEventListener("click", fn); return el; };
    const view = `/orders/view/?o=${encodeURIComponent(orderId)}`;
    switch (a) {
      case "receipt": return link("View the receipt", `${view}#receipt`, true);
      case "track": return link("Track this order", view);
      case "check": return button("Check now", () => { polls = 0; reload(); }, false);
      case "retry": return button("Try again", () => void openPaymentPage(orderId, onError));
      case "newpage": return button("Open a new payment page", () => void openPaymentPage(orderId, onError));
      case "resume": return button("Resume payment", () => void openPaymentPage(orderId, onError));
      case "cancel": return button("Cancel this order", async () => {
        for (const b of Array.from($("ga-ret-actions")!.querySelectorAll("button"))) b.disabled = true;
        announce("Cancelling the order.");
        reload(await cancelUnpaid(orderId));
      }, false);
      case "piece": return link("Back to your piece", viewHref(o.piece_id!), true);
      case "again": return link("Start a new order", proofHref(o.piece_id!));
    }
  }

  $("ga-ret-retry")!.addEventListener("click", () => void load(true));
  await load(true);
}

// ── /orders/view/ ───────────────────────────────────────────────────────
interface Receipt {
  order: { id: string; number: string; placed_at: number; paid_at: number };
  seller: { name: string | null; address: string | null; tax_id: string | null };
  items: Array<{ name: string; size_label: string | null; quantity: number; amount_minor: number }>;
  shipping: { method: string; amount_minor: number };
  tax: { included: boolean; amount_minor: number | null };
  total: { amount_minor: number; currency: string };
  ship_to: { name: string; city: string; postal_code: string; country: string };
  printer_receives: string[];
  cancel_until: number | null;
}

async function orderPage(root: HTMLElement) {
  const h = $("ga-ord-h")!;
  // 1. A status link: take the token out of the address bar before anything else.
  const token = fragmentToken(location.hash);
  const wantReceipt = location.hash === "#receipt";
  const q = new URLSearchParams(location.search).get("o");
  let orderId: string | null = null;
  // A link or an address that names an order ends an earlier lookup, also when it does not open.
  if (q !== null || location.hash.startsWith("#t=")) store.del(LOOKUP_KEY);
  // #receipt stays: it is the receipt's own address, also after a reload.
  if (location.hash && !wantReceipt) history.replaceState(history.state, "", location.pathname + location.search);
  if (token) {
    try {
      const r = await consumerJson<{ order: { id: string } }>("/v1/orders/link/exchange", { method: "POST", body: { token } });
      orderId = r.order.id;
      store.set(VIA_KEY(orderId), "link");
      history.replaceState(history.state, "", `${location.pathname}?o=${encodeURIComponent(orderId)}`);
    } catch (e) {
      views(root, "notfound");
      h.textContent = e instanceof ApiError && e.status === 404 ? "This link no longer works." : "We could not open this link just now.";
      $("ga-ord-nf")!.textContent = e instanceof ApiError && e.status === 404
        ? "Order links stop working after a while, or when they are replaced. Sign in with the email you ordered with, or look the order up with its number."
        : "Try the link again in a moment. If it keeps failing, sign in or look the order up with its number.";
      return focusHeading(h);
    }
  } else orderId = isOrderId(q) ? q : null;
  // 2. The order a lookup code opened, kept in this tab for a reload.
  let lookedUp = false;
  if (!orderId) {
    const kept = store.get(LOOKUP_KEY);
    lookedUp = isOrderId(kept);
    if (lookedUp) orderId = kept;
  }
  if (!orderId) { views(root, "notfound"); h.textContent = "Which order?"; return focusHeading(h); }
  const id = orderId;
  $("ga-ord-band")!.hidden = !lookedUp && store.get(VIA_KEY(id)) !== "link";
  if (lookedUp) {
    $("ga-ord-band-text")!.textContent = "Opened with the code from your email. This page shows this one order only.";
    $("ga-ord-end")!.hidden = true; // it ends a link session, and there is none
  }
  let lastStatus: string | null = null;
  let headings = { order: "Your order", receipt: "Receipt" };
  /** With #receipt the page is the receipt alone. */
  const showReceipt = () => {
    const on = location.hash === "#receipt" && !$("ga-ord-receipt")!.hidden;
    root.toggleAttribute("data-receipt", on);
    h.textContent = on ? headings.receipt : headings.order;
  };
  const receiptUnread = () => root.hasAttribute("data-receipt") && $("ga-ord-receipt")!.hasAttribute("data-failed");
  addEventListener("hashchange", () => {
    if (root.dataset.view !== "order") return;
    const was = root.hasAttribute("data-receipt");
    showReceipt();
    // What the address names was not shown until now.
    if (was !== root.hasAttribute("data-receipt")) focusHeading($(location.hash.slice(1)) ?? h);
    if (receiptUnread()) announce(UNREAD, "alert");
  });

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.kind === "http" && (e.status === 404 || e.status === 401)) {
      store.del(LOOKUP_KEY);
      views(root, "notfound"); h.textContent = "We could not open this order."; $("ga-ord-band")!.hidden = true; return focusHeading(h);
    }
    $("ga-ord-error")!.textContent = e instanceof ApiError && e.kind === "offline" ? "You are offline. Try again when you are back online." : "We could not read the order just now. Try again.";
    views(root, "failed");
    $("ga-ord-retry")!.focus();
  };

  const showActions = () => {
    const p = $("ga-ord-actions")!;
    p.hidden = Array.from(p.children).every((x) => (x as HTMLElement).hidden);
    // The heading may say it all: no empty box under it.
    $("ga-ord-notice")!.hidden = p.hidden && !$("ga-ord-notice-b")!.textContent && $("ga-ord-cx-text")!.hidden;
  };
  const cancel = cancelSection(id, tz, store, () => load(false));
  const paintArtwork = artworkPainter("ga-ord-art");

  async function load(initial: boolean, tried?: CancelOutcome) {
    let o: OrderRead;
    // `refresh`: an unpaid order is asked about at the provider, so a payment the bank is confirming is not offered to be paid again or cancelled.
    try { o = (await consumerJson<{ order: OrderRead }>(`/v1/orders/${id}?refresh=1`)).order; } catch (e) { return fail(e); }
    // The owner who opened a mailed link reads as the owner: the band's "you see this through a link" is not true for them.
    if (readByOwner(o)) $("ga-ord-band")!.hidden = true;
    $("ga-ord-pill")!.textContent = statusPill(o);
    $("ga-ord-number")!.textContent = o.public_number;
    $("ga-ord-checked")!.textContent = `Checked ${dateWithZone(nowS(), tz)}`;
    const notCancelled = afterCancel(o, tried);
    const n = orderNotice(o, tz);
    headings = { order: n.heading, receipt: `Receipt for order ${o.public_number}` };
    showReceipt();
    tone($("ga-ord-notice")!, $("ga-ord-tone")!, n.tone);
    $("ga-ord-tone")!.textContent = n.label;
    $("ga-ord-notice-b")!.textContent = notCancelled + n.body;
    const pay = $<HTMLAnchorElement>("ga-ord-pay")!;
    pay.hidden = !o.can_resume || paymentWaits(o);
    $("ga-ord-unpaid-cancel")!.hidden = pay.hidden;
    const fixing = o.attention?.reason === "address" && !!o.actions?.can_fix_address;
    // On its way: following the (first) parcel is the page's main action.
    const parcel = o.status === "shipped" ? o.shipments?.find((s) => safeTrackingUrl(s.tracking_url)) : undefined;
    const track = $<HTMLAnchorElement>("ga-ord-track")!;
    track.hidden = !parcel;
    if (parcel) { track.href = safeTrackingUrl(parcel.tracking_url)!; track.textContent = trackText(parcel.carrier); }
    const again = $<HTMLAnchorElement>("ga-ord-again")!;
    again.hidden = !canOrderAgain(o);
    if (!again.hidden) again.href = proofHref(o.piece_id!);
    const contact = $<HTMLAnchorElement>("ga-ord-contact")!;
    contact.hidden = !refundOpen(o);
    contact.href = "/support/?o=" + encodeURIComponent(id);
    contact.classList.toggle("ga-btn--accent", !parcel && !fixing && pay.hidden);
    $("ga-ord-problem")!.hidden = o.status !== "delivered" || !o.actions?.can_report;
    $("ga-ord-toproblem")!.hidden = !o.actions?.can_report;
    $("ga-ord-tolist")!.hidden = !readByOwner(o);
    $("ga-ord-partner")!.textContent = $("ga-ord-rc-partner")!.textContent = partnerText(o);

    // timeline: an ordered list; the current step carries aria-current and a written status
    const ol = $("ga-ord-timeline")!;
    ol.textContent = "";
    const tl = timelineOf(o);
    for (const step of tl) {
      const li = document.createElement("li");
      if (step.state === "current") li.setAttribute("aria-current", "step");
      const title = document.createElement("span"); title.textContent = `${step.label} `;
      const st = document.createElement("span"); st.className = "ga-ord-step-state"; st.textContent = `· ${STEP_WORDS[step.state]}`;
      li.append(title, st);
      const detail = [step.at ? dateWithZone(step.at, tz) : "", step.detail ?? ""].filter(Boolean).join(" · ");
      if (detail) { const p = document.createElement("p"); p.className = "ga-ord-step-detail"; p.textContent = detail; li.append(p); }
      ol.append(li);
    }
    $("ga-ord-tl-note")!.textContent = o.timeline?.length ? "" : "Dates for each step appear here as they happen.";

    // shipments: a carrier link only when it is https
    const ship = $("ga-ord-ship")!;
    ship.textContent = "";
    for (const s of o.shipments ?? []) {
      const p = document.createElement("p");
      const url = safeTrackingUrl(s.tracking_url);
      if (url && s !== parcel) { // the first one is in the notice
        const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noreferrer noopener";
        a.textContent = trackText(s.carrier);
        p.append(a);
      } else p.textContent = [s.carrier, s.tracking_number && `tracking number ${s.tracking_number}`].filter(Boolean).join(" · ");
      ship.append(p);
    }
    const dv = deliveryText(o, tz);
    if (dv) { const p = document.createElement("p"); p.id = "ga-ord-delivery"; p.className = "ga-co-help"; p.textContent = dv; ship.append(p); }

    // order panel
    const dl = $("ga-ord-panel")!;
    dl.textContent = "";
    const money = (m: number) => formatPrice(m, o.currency);
    for (const [k, v] of [
      ["Item", itemText(o)],
      ...o.items.map((i, n) => [
        o.items.length > 1 ? `Print ${n + 1}` : "Print",
        (o.items.length > 1 ? `${i.size_label ?? ""} ` : "") + (i.qty > 1 ? `× ${i.qty} ` : "") + money(i.unit_minor * i.qty) + (i.refund ? (i.refund === "done" ? " · refunded" : " · refund under way") : ""),
      ]),
      ["Shipping · tracked", money(o.shipping_minor)],
      ["Tax", taxLine("total")],
      ["Total", money(o.total_minor)],
      ...refundRows(o).map((r) => ["Refund", r]),
      ["Deliver to", deliverTo(o)],
      ["Placed", dateWithZone(o.created_at, tz)],
    ]) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.append(dt, dd); }

    cancel.paint(o); // #66/#68
    void paintArtwork(o.artwork); // #68

    // #67: the correction form only for the owner of an order held for its address
    $("ga-ord-fix")!.hidden = !fixing;
    if (fixing && !fixBuilt) { buildFix({ country: o.destination?.country ?? "", ...o.fix_address }); fixBuilt = true; }
    $("ga-ord-fix-refund")!.hidden = !o.actions?.can_report;
    // #68: report a problem, with the reports already made
    const sec = $("ga-ord-report")!;
    sec.hidden = !o.actions?.can_report && !(o.timeline ?? []).some((t) => t.key === "issue" && t.label === "Problem reported");
    $<HTMLFormElement>("ga-ord-rp-form")!.hidden = !o.actions?.can_report;
    // #85: photos of damage and return questions go through /support/, which reads the same order
    $<HTMLAnchorElement>("ga-ord-support")!.href = "/support/?o=" + encodeURIComponent(id);
    if (!sec.hidden) await loadIssues();

    $("ga-ord-seecert")!.hidden = o.status !== "delivered" || !cert;
    showActions();
    const first = initial && wantReceipt; // the receipt alone, not the order page first
    if (!first) views(root, "order");
    certOwner = readByOwner(o); // a grant reader cannot set the title
    await loadCert(initial);
    $("ga-ord-seecert")!.hidden = o.status !== "delivered" || !cert;
    showActions();
    // Closed or not paid: there is no receipt.
    if (o.display_state === "paid" || o.status === "paid_unfulfillable") await loadReceipt(o);
    else $("ga-ord-receipt")!.hidden = true;
    $("ga-ord-toreceipt")!.hidden = $("ga-ord-receipt")!.hidden;
    showReceipt();
    if (first) views(root, "order");
    if (initial) {
      // The certificate and receipt were read after the order was shown: do not
      // take the focus from a reader who has already moved on.
      const at = document.activeElement;
      if (at && at !== document.body && root.contains(at)) { /* keep it */ }
      else focusHeading(h);
    } else {
      const changed = lastStatus !== null && lastStatus !== `${o.status}:${n.heading}`;
      const msg = changed ? `Status updated: ${n.heading}` : "No change since the last check.";
      $("ga-ord-live")!.textContent = msg;
      announce(msg);
    }
    if (receiptUnread()) announce(UNREAD, "alert");
    lastStatus = `${o.status}:${n.heading}`;
  }

  // ── #86 certificate: number, status and the public title ─────────────
  interface Cert { certificate_id: string; status: "valid" | "revoked"; public_title: string | null }
  let certBuilt = false;
  let certBusy = false;
  let cert: Cert | null = null;
  let certOwner = false;
  function certErr(msg: string | null, focus = false) {
    const box = $("ga-ord-cert-err")!;
    box.hidden = !msg;
    $("ga-ord-cert-msg")!.textContent = msg ?? "";
    if (msg && focus) box.focus();
  }
  function inputErr(msg: string | null) {
    const input = $<HTMLInputElement>("ga-ord-cert-input")!, p = $("ga-ord-cert-ierr")!;
    p.hidden = !msg; p.textContent = msg ?? "";
    if (msg) { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", "ga-ord-cert-ierr ga-ord-cert-warn ga-ord-cert-help"); }
    else { input.removeAttribute("aria-invalid"); input.setAttribute("aria-describedby", "ga-ord-cert-warn ga-ord-cert-help"); }
  }
  function paintCert(c: Cert, fillInput: boolean) {
    cert = c;
    $("ga-ord-cert")!.hidden = false;
    $("ga-ord-cert-id")!.textContent = c.certificate_id;
    $("ga-ord-cert-status")!.textContent = c.status === "valid" ? "Valid" : "Withdrawn";
    $("ga-ord-cert-title")!.textContent = c.public_title ?? `None: the certificate says “${UNTITLED}”`;
    const form = $<HTMLFormElement>("ga-ord-cert-form")!, ro = $("ga-ord-cert-ro")!;
    form.hidden = c.status !== "valid" || !certOwner;
    ro.hidden = !form.hidden;
    ro.textContent = c.status !== "valid"
      ? "This certificate was withdrawn, so its title can no longer change. Anyone who checks the number is told it is no longer valid."
      : "Only the person who placed the order can set or remove the title. Sign in with the email you ordered with.";
    $("ga-ord-cert-remove")!.hidden = !c.public_title;
    if (fillInput) $<HTMLInputElement>("ga-ord-cert-input")!.value = c.public_title ?? "";
  }
  async function loadCert(initial: boolean) {
    const sec = $("ga-ord-cert")!;
    const input = $<HTMLInputElement>("ga-ord-cert-input")!;
    // A refresh does not overwrite a title being typed.
    const editing = !initial && (document.activeElement === input || (cert !== null && input.value !== (cert.public_title ?? "")));
    let c: Cert;
    try { c = await consumerJson<Cert>(`/v1/orders/${id}/certificate`); } catch { if (!cert) sec.hidden = true; return; }
    if (!certBuilt) buildCert();
    paintCert(c, !editing);
  }
  async function saveTitle(title: string | null) {
    if (certBusy) return;
    certErr(null); inputErr(null);
    certBusy = true;
    const save = $<HTMLButtonElement>("ga-ord-cert-save")!, remove = $<HTMLButtonElement>("ga-ord-cert-remove")!;
    save.disabled = remove.disabled = true;
    try {
      const r = await consumerJson<{ certificate_id: string; public_title: string | null }>(`/v1/orders/${id}/certificate`, { method: "PATCH", body: { public_title: title } });
      paintCert({ ...(cert as Cert), public_title: r.public_title }, true);
      announce(r.public_title === null ? `Title removed. The certificate now says “${UNTITLED}”.` : `Title saved. Anyone with the certificate number now sees “${r.public_title}”.`);
      $<HTMLInputElement>("ga-ord-cert-input")!.focus();
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0, code = e instanceof ApiError ? e.code : "error";
      if (status === 409 && cert) paintCert({ ...cert, status: "revoked" }, false);
      if (status === 400) { inputErr(titleFailure(400, code)); $<HTMLInputElement>("ga-ord-cert-input")!.focus(); }
      else certErr(titleFailure(status, code), true);
    } finally {
      certBusy = false;
      save.disabled = remove.disabled = false;
    }
  }
  function buildCert() {
    certBuilt = true;
    $("ga-ord-cert-help")!.textContent = TITLE_HELP;
    $("ga-ord-cert-warn-t")!.textContent = TITLE_WARNING;
    $<HTMLFormElement>("ga-ord-cert-form")!.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $<HTMLInputElement>("ga-ord-cert-input")!;
      const msg = titleError(input.value);
      if (msg) { inputErr(msg); input.focus(); return; }
      void saveTitle(input.value.trim());
    });
    $("ga-ord-cert-remove")!.addEventListener("click", () => void saveTitle(null));
  }

  const UNREAD = $("ga-ord-rc-unread")!.textContent!;
  let retryReceipt: (() => Promise<void>) | null = null;
  /** A paid order has a receipt: one that could not be read says so and can be asked for again. */
  function receiptRead(ok: boolean) {
    $("ga-ord-receipt")!.hidden = false;
    $("ga-ord-receipt")!.toggleAttribute("data-failed", !ok);
    $("ga-ord-rc-failed")!.hidden = $("ga-ord-rc-retry")!.hidden = ok;
    $("ga-ord-rc-body")!.hidden = $("ga-ord-rc-text")!.hidden = $("ga-ord-print")!.hidden = !ok;
  }
  async function loadReceipt(o: OrderRead) {
    const sec = $("ga-ord-receipt")!;
    retryReceipt = () => loadReceipt(o);
    let r: Receipt;
    try { r = (await consumerJson<{ receipt: Receipt }>(`/v1/orders/${id}/receipt`)).receipt; } catch (e) {
      if (e instanceof ApiError && e.status === 409) sec.hidden = true; // no receipt for this order
      else receiptRead(false);
      return;
    }
    const money = (m: number) => formatPrice(m, r.total.currency);
    const head = $("ga-ord-rc-head")!; head.textContent = "";
    const rows: Array<[string, string]> = [
      ["Order", r.order.number],
      ["Placed", dateWithZone(r.order.placed_at, tz)],
      ["Paid", dateWithZone(r.order.paid_at, tz)],
      ["Status", $("ga-ord-pill")!.textContent!],
      ["Seller", [r.seller.name, r.seller.address, r.seller.tax_id ? `Tax id ${r.seller.tax_id}` : null].filter(Boolean).join(" · ") || "GeneratedArt (details at launch)"],
    ];
    if (r.cancel_until) rows.push(["Cancel until", dateWithZone(r.cancel_until, tz)]);
    for (const [k, v] of rows) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; head.append(dt, dd); }
    const tb = $("ga-ord-rc-rows")!; tb.textContent = "";
    const line = (k: string, v: string, to = tb) => { const tr = document.createElement("tr"); const th = document.createElement("th"); th.scope = "row"; th.textContent = k; const td = document.createElement("td"); td.textContent = v; tr.append(th, td); to.append(tr); };
    for (const it of r.items) line([it.name, it.size_label].filter(Boolean).join(" · ") + (it.quantity > 1 ? ` × ${it.quantity}` : ""), money(it.amount_minor));
    line(`Shipping · ${r.shipping.method}`, money(r.shipping.amount_minor));
    line("Tax", r.tax.amount_minor ? `${money(r.tax.amount_minor)}, inside the total` : r.tax.amount_minor === 0 ? "None charged" : taxLine("total"));
    $("ga-ord-rc-total")!.textContent = money(r.total.amount_minor);
    const foot = $("ga-ord-rc-foot")!;
    while (foot.children.length > 1) foot.lastElementChild!.remove();
    for (const t of refundRows(o)) line("Refund", t, foot);
    const to = $("ga-ord-rc-to")!; to.textContent = "";
    for (const [k, v] of [["Deliver to", [r.ship_to.name, [r.ship_to.postal_code, r.ship_to.city].filter(Boolean).join(" "), countryName(r.ship_to.country)].filter(Boolean).join(", ")]] as const) {
      const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; to.append(dt, dd);
    }
    receiptRead(true);
  }

  // ── #67 address correction ─────────────────────────────────────────────
  let fixBuilt = false;
  function buildFix(known: Partial<Address>) {
    const box = $("ga-ord-fix-fields")!;
    box.textContent = "";
    for (const f of FIELDS) {
      const id = `ga-ord-fix-${f.field}`;
      const wrap = document.createElement("div"); wrap.className = "ga-field";
      const label = document.createElement("label"); label.className = "ga-label"; label.htmlFor = id;
      label.textContent = f.label + (f.optional ? " (optional)" : "");
      const input = document.createElement("input");
      input.type = "text"; input.id = id; input.name = f.field; input.className = "ga-input"; input.maxLength = f.max;
      input.autocomplete = `shipping ${f.autocomplete}` as AutoFill;
      if (!f.optional) input.required = true;
      const describe: string[] = [];
      if (f.field === "country") { input.value = countryName(known.country!); input.dataset.code = known.country; input.readOnly = true; }
      else input.value = known[f.field] ?? "";
      if (f.help) { const hp = document.createElement("p"); hp.className = "ga-co-help"; hp.id = `${id}-help`; hp.textContent = f.field === "country" ? "The country cannot change on a paid order." : f.help; describe.push(hp.id); wrap.append(label, input, hp); }
      else wrap.append(label, input);
      const err = document.createElement("p"); err.className = "ga-co-error"; err.id = `${id}-error`; err.hidden = true; wrap.append(err);
      if (describe.length) input.setAttribute("aria-describedby", describe.join(" "));
      box.append(wrap);
    }
  }
  function fixErrors(errors: FieldError[], message: string) {
    const box = $("ga-ord-fix-summary")!, list = $("ga-ord-fix-list")!;
    list.textContent = "";
    for (const f of FIELDS) {
      const input = $(`ga-ord-fix-${f.field}`)!, err = $(`ga-ord-fix-${f.field}-error`)!;
      input.removeAttribute("aria-invalid"); err.hidden = true;
      input.setAttribute("aria-describedby", (input.getAttribute("aria-describedby") ?? "").split(" ").filter((x) => x && !x.endsWith("-error")).join(" "));
    }
    for (const it of errorSummary(errors)) {
      const field = it.field === "ship_to" ? "name" : it.field;
      const li = document.createElement("li"); const a = document.createElement("a");
      a.href = `#ga-ord-fix-${field}`; a.textContent = `${it.label}: ${it.message}`;
      a.addEventListener("click", (ev) => { ev.preventDefault(); $(`ga-ord-fix-${field}`)?.focus(); });
      li.append(a); list.append(li);
      const input = $(`ga-ord-fix-${field}`)!, err = $(`ga-ord-fix-${field}-error`)!;
      err.textContent = it.message; err.hidden = false;
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), err.id].filter(Boolean).join(" "));
    }
    $("ga-ord-fix-msg")!.textContent = message;
    box.hidden = false; box.focus();
  }
  // There is no refund to ask for by itself: it is a report, ready to be read and sent.
  $("ga-ord-fix-refund")!.addEventListener("click", () => {
    $<HTMLInputElement>("ga-ord-rp-address")!.checked = true;
    if (!text.value.trim()) { text.value = "I would like a refund instead of correcting the delivery address."; count(); }
    $("ga-ord-rp-refund")!.hidden = false;
    text.focus();
    announce("The report is filled in. Check it, then send it.");
  });
  $<HTMLFormElement>("ga-ord-fix-form")!.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const a: Address = { ...EMPTY_ADDRESS };
    for (const f of FIELDS) { const el = $<HTMLInputElement>(`ga-ord-fix-${f.field}`)!; a[f.field] = f.field === "country" ? (el.dataset.code ?? "") : el.value; }
    const addr = normalise(a);
    const local = localErrors(addr);
    if (local.length) return fixErrors(local, "Check the highlighted fields.");
    const btn = $<HTMLButtonElement>("ga-ord-fix-send")!;
    btn.disabled = true;
    const keyName = `ga.order.fix.key.${id}`;
    const key = store.get(keyName) ?? `fix-${crypto.randomUUID()}`;
    store.set(keyName, key);
    try {
      await consumerJson(`/v1/orders/${id}/address`, { method: "POST", body: addr, headers: { "Idempotency-Key": key } });
      store.del(keyName);
      $("ga-ord-fix-summary")!.hidden = true;
      fixBuilt = false;
      await load(false);
      // after the reload, so its own "Status updated" cannot replace this in the same frame
      announce("Address saved. We are sending the order again.");
      focusHeading($("ga-ord-notice")!);
    } catch (e) {
      const st = e instanceof ApiError ? e.status : 0, code = e instanceof ApiError ? e.code : "";
      // a refused address is a new attempt next time; a network failure replays the same key
      if (e instanceof ApiError && e.kind === "http") store.del(keyName);
      const fields = e instanceof ApiError && Array.isArray(e.detail?.fields) ? (e.detail!.fields as FieldError[]) : [];
      fixErrors(code === "invalid_address" ? (fields.length ? fields : [{ field: "ship_to", code: "invalid_format" }]) : [], addressFixFailure(st, code));
    } finally { btn.disabled = false; }
  });

  // ── #68 report a problem ───────────────────────────────────────────────
  const types = $("ga-ord-rp-types")!;
  for (const t of ISSUE_TYPES) {
    const wrap = document.createElement("div"); wrap.className = "ga-radio";
    const r = document.createElement("input"); r.type = "radio"; r.name = "ga-ord-rp-type"; r.value = t.type; r.id = `ga-ord-rp-${t.type}`;
    r.setAttribute("aria-describedby", `ga-ord-rp-${t.type}-help`);
    const l = document.createElement("label"); l.htmlFor = r.id; l.textContent = t.label;
    const hp = document.createElement("p"); hp.className = "ga-co-help"; hp.id = `ga-ord-rp-${t.type}-help`; hp.textContent = t.help;
    wrap.append(r, l, hp); types.append(wrap);
  }
  const text = $<HTMLTextAreaElement>("ga-ord-rp-text")!;
  const count = () => { $("ga-ord-rp-count")!.textContent = `${text.value.trim().length} of ${ISSUE_MAX} characters`; };
  text.addEventListener("input", count); count();
  async function loadIssues() {
    const ul = $("ga-ord-issues")!;
    let list: Array<{ id: string; type: string; state: string; created_at: number; closed_at: number | null; description?: string }>;
    try { list = (await consumerJson<{ issues: typeof list }>(`/v1/orders/${id}/issues`)).issues; } catch { return; }
    ul.textContent = "";
    for (const it of list) {
      const li = document.createElement("li");
      const head = document.createElement("p"); head.className = "ga-co-strong";
      head.textContent = `${ISSUE_WORDS[it.type] ?? "Report"} · ${it.state === "open" ? "Open, we reply by email" : "Closed"} · ${dateWithZone(it.created_at, tz)}`;
      li.append(head);
      if (it.description) { const d = document.createElement("p"); d.textContent = it.description; li.append(d); }
      ul.append(li);
    }
  }
  $<HTMLFormElement>("ga-ord-rp-form")!.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const err = $("ga-ord-rp-err")!;
    const type = (document.querySelector<HTMLInputElement>('input[name="ga-ord-rp-type"]:checked')?.value) ?? "";
    const description = text.value.trim();
    const local = issueLocalError(type, description);
    const fail = (m: string, focus: HTMLElement) => { $("ga-ord-rp-msg")!.textContent = m; err.hidden = false; err.focus(); if (focus !== err) focus.setAttribute("aria-invalid", "true"); };
    text.removeAttribute("aria-invalid");
    $("ga-ord-rp-done")!.hidden = true;
    if (local) return fail(local, type ? text : err);
    const btn = $<HTMLButtonElement>("ga-ord-rp-send")!;
    btn.disabled = true;
    // one key per report until it is answered, so a double press or a retry after a dropped reply sends one report
    const keyName = `ga.order.issue.key.${id}`;
    const key = store.get(keyName) ?? `iss-${crypto.randomUUID()}`;
    store.set(keyName, key);
    try {
      await consumerJson(`/v1/orders/${id}/issues`, { method: "POST", body: { type, description }, headers: { "Idempotency-Key": key } });
      store.del(keyName);
      err.hidden = true; text.value = ""; count(); $("ga-ord-rp-refund")!.hidden = true;
      for (const r of Array.from(document.querySelectorAll<HTMLInputElement>('input[name="ga-ord-rp-type"]'))) r.checked = false;
      announce("Report sent. We reply by email.");
      await load(false);
      $("ga-ord-rp-done")!.hidden = false;
      focusHeading($("ga-ord-rp-done-h"));
    } catch (e) {
      if (e instanceof ApiError && e.kind === "http") store.del(keyName);
      fail(e instanceof ApiError ? (e.kind === "offline" ? "You are offline. The report was not sent." : issueFailure(e.status, e.code)) : issueFailure(0, ""), err);
    } finally { btn.disabled = false; }
  });

  $("ga-ord-refresh")!.addEventListener("click", () => void load(false));
  $("ga-ord-retry")!.addEventListener("click", () => void load(true));
  let rcBusy = false; // not `disabled`: the button keeps the focus while it waits
  $("ga-ord-rc-retry")!.addEventListener("click", async () => {
    if (rcBusy) return;
    rcBusy = true;
    try { await retryReceipt?.(); } finally { rcBusy = false; }
    if (!$("ga-ord-rc-failed")!.hidden) return announce(UNREAD, "alert");
    focusHeading(root.hasAttribute("data-receipt") ? h : $("ga-ord-rc-h"));
    announce("The receipt is shown.");
  });
  $("ga-ord-print")!.addEventListener("click", () => window.print());
  $("ga-ord-pay")!.addEventListener("click", (ev) => { ev.preventDefault(); void openPaymentPage(id, fail); });
  $("ga-ord-unpaid-cancel")!.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    announce("Cancelling the order.");
    try { await load(false, await cancelUnpaid(id)); } finally { btn.disabled = false; }
    if (root.dataset.view === "order") $("ga-ord-notice")!.focus();
  });
  $("ga-ord-rc-text")!.addEventListener("click", async () => {
    try {
      const res = await consumerFetch(`/v1/orders/${id}/receipt?format=text`);
      const url = URL.createObjectURL(new Blob([await res.text()], { type: "text/plain" }));
      const a = document.createElement("a"); a.href = url; a.download = "receipt.txt"; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      announce("Receipt downloaded.");
    } catch { announce("The receipt could not be downloaded. Try again.", "alert"); }
  });
  $("ga-ord-end")!.addEventListener("click", async () => {
    try { await consumerFetch("/v1/orders/link/session", { method: "DELETE" }); } catch { /* the cookie expires on its own within the hour */ }
    store.del(VIA_KEY(id));
    $("ga-ord-band")!.hidden = true;
    views(root, "ended");
    h.textContent = "Session ended.";
    focusHeading(h);
  });
  await load(true);
}

const ret = $("ga-return"), ord = $("ga-order"), all = $("ga-orders");
if (ret) void returnPage(ret);
else if (all) void ordersPage(all);
else if (ord) void orderPage(ord);
