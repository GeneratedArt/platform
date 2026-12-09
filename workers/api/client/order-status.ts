/**
 * /checkout/return/ (REL-403 #59) and /orders/view/ (REL-405 #65, REL-504
 * #68, REL-410 #61), client side (Session 05). One bundle, two pages:
 *   GET  /v1/orders/:id[?refresh=1]       state, amounts, refunds, review
 *   POST /v1/orders/:id/checkout          a new or the same payment page
 *   POST /v1/orders/link/exchange {token} status link → one-order session
 *   DELETE /v1/orders/link/session        end that session
 *   GET  /v1/orders/:id/receipt[?format=text]
 * Nothing on these pages is read from the URL but the order id; the result
 * is always the server's.
 */
import { consumerFetch, consumerJson, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import {
  STEP_WORDS, dateWithZone, destinationText, formatPrice, fragmentToken, isOrderId, orderNotice, returnView, safeTrackingUrl, statusWords, timelineOf,
  type Action, type OrderRead,
} from "./checkout/model";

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

  async function load(focus: boolean) {
    let o: OrderRead;
    try { o = (await consumerJson<{ order: OrderRead }>(`/v1/orders/${id}?refresh=1`)).order; } catch (e) { return fail(e); }
    const v = returnView(o);
    $("ga-ret-h")!.textContent = o.display_state === "paid" ? "Thank you." : "Back from payment";
    tone($("ga-ret-notice")!, $("ga-ret-tone")!, v.tone);
    $("ga-ret-heading")!.textContent = v.heading;
    $("ga-ret-body")!.textContent = v.body;
    $("ga-ret-number")!.textContent = o.public_number;
    $("ga-ret-item")!.textContent = itemText(o);
    $("ga-ret-total")!.textContent = formatPrice(o.total_minor, o.currency);
    $("ga-ret-to")!.textContent = destinationText(o.destination_masked);
    const box = $("ga-ret-actions")!;
    box.textContent = "";
    for (const a of v.actions) box.append(actionControl(a, id, fail, () => void load(true)));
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
    } else pollNote.textContent = v.poll ? "Still waiting for the bank. Use “Check now”, or come back later: the order page will show it." : "";
  }

  function actionControl(a: Action, orderId: string, onError: (e: unknown) => void, reload: () => void): HTMLElement {
    const link = (text: string, href: string, primary = false) => { const el = document.createElement("a"); el.className = `ga-btn${primary ? " ga-btn--ink" : ""}`; el.href = href; el.textContent = text; return el; };
    const button = (text: string, fn: () => void, primary = true) => { const el = document.createElement("button"); el.type = "button"; el.className = `ga-btn${primary ? " ga-btn--ink" : ""}`; el.textContent = text; el.addEventListener("click", fn); return el; };
    const view = `/orders/view/?o=${encodeURIComponent(orderId)}`;
    switch (a) {
      case "receipt": return link("View the receipt", `${view}#receipt`, true);
      case "track": return link("Track this order", view);
      case "check": return button("Check now", () => { polls = 0; reload(); });
      case "retry": return button("Try again", () => void openPaymentPage(orderId, onError));
      case "newpage": return button("Open a new payment page", () => void openPaymentPage(orderId, onError));
      case "resume": return button("Resume payment", () => void openPaymentPage(orderId, onError));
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
  let orderId: string | null = null;
  if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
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
  } else {
    const q = new URLSearchParams(location.search).get("o");
    orderId = isOrderId(q) ? q : null;
  }
  if (!orderId) { views(root, "notfound"); h.textContent = "Which order?"; return focusHeading(h); }
  const id = orderId;
  $("ga-ord-band")!.hidden = store.get(VIA_KEY(id)) !== "link";
  let lastStatus: string | null = null;

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.kind === "http" && (e.status === 404 || e.status === 401)) {
      views(root, "notfound"); h.textContent = "We could not open this order."; $("ga-ord-band")!.hidden = true; return focusHeading(h);
    }
    $("ga-ord-error")!.textContent = e instanceof ApiError && e.kind === "offline" ? "You are offline. Try again when you are back online." : "We could not read the order just now. Try again.";
    views(root, "failed");
    $("ga-ord-retry")!.focus();
  };

  async function load(initial: boolean) {
    let o: OrderRead;
    try { o = (await consumerJson<{ order: OrderRead }>(`/v1/orders/${id}`)).order; } catch (e) { return fail(e); }
    h.textContent = `Order ${o.public_number}`;
    $("ga-ord-pill")!.textContent = statusWords(o.status).replace(/\.$/, "");
    $("ga-ord-number")!.textContent = o.public_number;
    $("ga-ord-checked")!.textContent = `Checked ${dateWithZone(nowS(), tz)}`;
    const n = orderNotice(o);
    tone($("ga-ord-notice")!, $("ga-ord-tone")!, n.tone);
    $("ga-ord-notice-h")!.textContent = n.heading;
    $("ga-ord-notice-b")!.textContent = n.body;
    const pay = $<HTMLAnchorElement>("ga-ord-pay")!;
    pay.hidden = !o.can_resume;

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
      if (url) {
        const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noreferrer noopener";
        a.textContent = `Track the parcel with ${s.carrier} (opens in a new tab)`;
        p.append(a);
      } else p.textContent = `${s.carrier}${s.tracking_number ? ` · tracking number ${s.tracking_number}` : ""}`;
      ship.append(p);
    }
    if (o.delivery?.basis === "estimate" && o.delivery.estimate) {
      const p = document.createElement("p"); p.className = "ga-co-help";
      p.textContent = `Estimated delivery ${dateWithZone(o.delivery.estimate.from, tz)} to ${dateWithZone(o.delivery.estimate.to, tz)}. An estimate, not a promise.`;
      ship.append(p);
    }

    // order panel
    const dl = $("ga-ord-panel")!;
    dl.textContent = "";
    const money = (m: number) => formatPrice(m, o.currency);
    for (const [k, v] of [
      ["Item", itemText(o)],
      ["Print", money(o.items[0]?.unit_minor ?? 0)],
      ["Shipping · tracked", money(o.shipping_minor)],
      ["Tax", "Included"],
      ["Total", money(o.total_minor)],
      ["Deliver to", destinationText(o.destination_masked)],
      ["Placed", dateWithZone(o.created_at, tz)],
    ] as const) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.append(dt, dd); }

    views(root, "order");
    if (o.status !== "awaiting_payment") await loadReceipt();
    else $("ga-ord-receipt")!.hidden = true;
    if (initial) {
      if (wantReceipt && !$("ga-ord-receipt")!.hidden) $("ga-ord-rc-h")!.focus();
      else focusHeading(h);
    } else {
      const changed = lastStatus !== null && lastStatus !== `${o.status}:${n.heading}`;
      const msg = changed ? `Status updated: ${n.heading}` : "No change since the last check.";
      $("ga-ord-live")!.textContent = msg;
      announce(msg);
    }
    lastStatus = `${o.status}:${n.heading}`;
  }

  async function loadReceipt() {
    const sec = $("ga-ord-receipt")!;
    let r: Receipt;
    try { r = (await consumerJson<{ receipt: Receipt }>(`/v1/orders/${id}/receipt`)).receipt; } catch { sec.hidden = true; return; }
    const money = (m: number) => formatPrice(m, r.total.currency);
    const head = $("ga-ord-rc-head")!; head.textContent = "";
    const rows: Array<[string, string]> = [
      ["Order", r.order.number],
      ["Placed", dateWithZone(r.order.placed_at, tz)],
      ["Paid", dateWithZone(r.order.paid_at, tz)],
      ["Seller", [r.seller.name, r.seller.address, r.seller.tax_id ? `Tax id ${r.seller.tax_id}` : null].filter(Boolean).join(" · ") || "GeneratedArt (details at launch)"],
    ];
    if (r.cancel_until) rows.push(["Cancel until", dateWithZone(r.cancel_until, tz)]);
    for (const [k, v] of rows) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; head.append(dt, dd); }
    const tb = $("ga-ord-rc-rows")!; tb.textContent = "";
    const line = (k: string, v: string) => { const tr = document.createElement("tr"); const th = document.createElement("th"); th.scope = "row"; th.textContent = k; const td = document.createElement("td"); td.textContent = v; tr.append(th, td); tb.append(tr); };
    for (const it of r.items) line([it.name, it.size_label].filter(Boolean).join(" · ") + (it.quantity > 1 ? ` × ${it.quantity}` : ""), money(it.amount_minor));
    line(`Shipping · ${r.shipping.method}`, money(r.shipping.amount_minor));
    line("Tax", r.tax.amount_minor !== null ? `${money(r.tax.amount_minor)} included` : "Included in the amounts above");
    $("ga-ord-rc-total")!.textContent = money(r.total.amount_minor);
    const to = $("ga-ord-rc-to")!; to.textContent = "";
    for (const [k, v] of [["Deliver to", [r.ship_to.name, `${r.ship_to.postal_code} ${r.ship_to.city}`.trim(), r.ship_to.country].filter(Boolean).join(", ")], ["Print partner receives", r.printer_receives.join(", ")]] as const) {
      const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; to.append(dt, dd);
    }
    sec.hidden = false;
  }

  $("ga-ord-refresh")!.addEventListener("click", () => void load(false));
  $("ga-ord-retry")!.addEventListener("click", () => void load(true));
  $("ga-ord-print")!.addEventListener("click", () => window.print());
  $("ga-ord-pay")!.addEventListener("click", (ev) => { ev.preventDefault(); void openPaymentPage(id, fail); });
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

const ret = $("ga-return"), ord = $("ga-order");
if (ret) void returnPage(ret);
else if (ord) void orderPage(ord);
