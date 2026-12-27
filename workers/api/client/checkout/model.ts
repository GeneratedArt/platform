/**
 * Pure state for /checkout/ (REL-402 #57, REL-403 #59) and the order pages
 * (/checkout/return/, /orders/view/: REL-403 #59, REL-405 #65, REL-504 #68,
 * REL-410 #61). No DOM, no fetch: every amount, state and date shown comes
 * from the server response passed in. Design: HANDOFF.md B4 screens 4–8 and
 * B5 screen 3; copy is verbatim where the board gives it.
 */
import { formatPrice } from "../proof/model";
import { taxLine } from "../lib/tax";

export { formatPrice };

// ── ids ──────────────────────────────────────────────────────────────────
const PROOF_ID = /^[A-Za-z0-9_-]{1,64}$/;
const QUOTE_ID = /^qt_[0-9a-f]{32}$/;
const ORDER_ID = /^ord_[0-9a-f]{32}$/;
const LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const isProofId = (s: unknown): s is string => typeof s === "string" && PROOF_ID.test(s);
export const isQuoteId = (s: unknown): s is string => typeof s === "string" && QUOTE_ID.test(s);
export const isOrderId = (s: unknown): s is string => typeof s === "string" && ORDER_ID.test(s);

/** The status-link token from `#t=…`, or null. Nothing else in the fragment is read. */
export function fragmentToken(hash: string): string | null {
  const m = /^#t=([A-Za-z0-9_-]+)$/.exec(hash);
  return m && LINK_TOKEN.test(m[1]) ? m[1] : null;
}

// ── address form ─────────────────────────────────────────────────────────
export type AddressField = "name" | "line1" | "line2" | "postal_code" | "city" | "region" | "country";
export interface Address { name: string; line1: string; line2: string; postal_code: string; city: string; region: string; country: string }
export const EMPTY_ADDRESS: Address = { name: "", line1: "", line2: "", postal_code: "", city: "", region: "", country: "" };

export const FIELDS: ReadonlyArray<{ field: AddressField; label: string; help: string; optional?: boolean; max: number; autocomplete: string }> = [
  { field: "name", label: "Full name", help: "As it should appear on the parcel.", max: 70, autocomplete: "name" },
  { field: "line1", label: "Street and number", help: "", max: 100, autocomplete: "address-line1" },
  { field: "line2", label: "Apartment, floor or c/o", help: "", optional: true, max: 100, autocomplete: "address-line2" },
  { field: "postal_code", label: "Postal code", help: "", max: 16, autocomplete: "postal-code" },
  { field: "city", label: "Town or city", help: "", max: 60, autocomplete: "address-level2" },
  { field: "region", label: "Region", help: "State, province or county, where your address has one.", optional: true, max: 60, autocomplete: "address-level1" },
  { field: "country", label: "Country", help: "We deliver only to the countries listed.", max: 2, autocomplete: "country" },
];
export const labelOf = (f: string) => FIELDS.find((x) => x.field === f)?.label ?? "Address";

export interface FieldError { field: AddressField | "ship_to"; code: string }

/** Copy for one field problem: the server's codes (quotes/address.ts) and the local checks. */
export function fieldMessage(e: FieldError): string {
  const label = labelOf(e.field);
  switch (e.code) {
    case "required": return `Enter your ${label.toLowerCase()}.`;
    case "too_long": return `${label} is too long.`;
    case "invalid_characters": return `${label} contains characters we cannot print on a label.`;
    case "invalid_format": return e.field === "postal_code" ? "This postal code does not match the country." : `Check the ${label.toLowerCase()}.`;
    case "not_a_string": return `Enter your ${label.toLowerCase()}.`;
    default: return `Check the ${label.toLowerCase()}.`;
  }
}

/** Trim and NFC-normalise, as the server does; never invents a value. */
export function normalise(a: Address): Address {
  const o = { ...EMPTY_ADDRESS };
  for (const f of FIELDS) o[f.field] = (a[f.field] ?? "").normalize("NFC").trim();
  o.country = o.country.toUpperCase();
  return o;
}

/**
 * Checks the page can make before the first request: required and length.
 * The server is the authority (postal patterns, required regions); its 422
 * `fields[]` arrives through the same summary.
 */
export function localErrors(a: Address, regionRequired = false): FieldError[] {
  const out: FieldError[] = [];
  for (const f of FIELDS) {
    const v = a[f.field];
    const optional = f.optional && !(f.field === "region" && regionRequired);
    if (!v && !optional) out.push({ field: f.field, code: "required" });
    else if (v.length > f.max) out.push({ field: f.field, code: "too_long" });
    else if (/[\u0000-\u001f\u007f]/.test(v)) out.push({ field: f.field, code: "invalid_characters" });
  }
  return out;
}

/** Ordered as the form is, one entry per field. */
export function errorSummary(errors: FieldError[]): Array<{ field: AddressField | "ship_to"; label: string; message: string }> {
  const order = (f: string) => { const i = FIELDS.findIndex((x) => x.field === f); return i < 0 ? 99 : i; };
  const seen = new Set<string>();
  return [...errors].sort((a, b) => order(a.field) - order(b.field))
    .filter((e) => (seen.has(e.field) ? false : (seen.add(e.field), true)))
    .map((e) => ({ field: e.field, label: labelOf(e.field), message: fieldMessage(e) }));
}

export function countryName(code: string, locale = "en"): string {
  try { return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code; } catch { return code; }
}

// ── quote ────────────────────────────────────────────────────────────────
export interface Quote {
  id: string; state: "open" | "redeemed" | "expired" | "superseded"; proof_id: string; piece_id?: string;
  variant: { id: string; size_label: string | null }; currency: string;
  /** Every print of the order (#89); one for an order of a single print. */
  lines?: Array<{ proof_id: string; variant: { id: string; size_label: string | null }; quantity: number; unit_minor: number }>;
  /** Only on a quote made from the cart. */
  cart_hash?: string;
  item: { amount_minor: number };
  shipping: { amount_minor: number; method: string; tracked: boolean; delivery_days: { min: number | null; max: number | null } };
  total: { amount_minor: number; tax_included: boolean };
  ship_to: { country: string; region: string | null; postal_code_masked: string | null };
  terms_version: string; created_at: number; expires_at: number;
}

/** "14:32 CET (UTC+01:00)": a time always carries its zone and offset (B4 Accessibility). */
export function clockWithZone(epochS: number, timeZone?: string, locale = "en-GB"): string {
  const d = new Date(epochS * 1000);
  const parts = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone, timeZoneName: "short" }).formatToParts(d);
  const hm = parts.filter((p) => p.type === "hour" || p.type === "minute").map((p) => p.value).join(":");
  const zone = parts.find((p) => p.type === "timeZoneName")?.value ?? "UTC";
  const local = new Date(d.toLocaleString("en-US", { timeZone }));
  const utc = new Date(d.toLocaleString("en-US", { timeZone: "UTC" }));
  const off = Math.round((local.getTime() - utc.getTime()) / 60000);
  const sign = off < 0 ? "−" : "+";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0"), mm = String(Math.abs(off) % 60).padStart(2, "0");
  return `${hm} ${zone} (UTC${sign}${hh}:${mm})`;
}

export function dateWithZone(epochS: number, timeZone?: string, locale = "en-GB"): string {
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone }).format(new Date(epochS * 1000));
  return `${day}, ${clockWithZone(epochS, timeZone, locale)}`;
}

export interface QuoteView {
  expired: boolean;
  rows: Array<{ label: string; value: string }>;
  total: string;
  delivery: string;
  validUntil: string;
}

/** Everything the summary shows, from the quote alone; `now` decides expiry with the server's state. */
export function quoteView(q: Quote, now: number, timeZone?: string): QuoteView {
  const money = (n: number) => formatPrice(n, q.currency);
  const d = q.shipping.delivery_days;
  const delivery = d.min !== null && d.max !== null ? (d.min === d.max ? `${d.min} working days after it ships` : `${d.min} to ${d.max} working days after it ships`) : "Shown when the order ships";
  return {
    expired: q.state !== "open" || q.expires_at <= now,
    rows: [
      ...(q.cart_hash && q.lines ? q.lines : [{ variant: q.variant, quantity: 1, unit_minor: q.item.amount_minor }]).map((l, i, all) => ({
        label: `Print${all.length > 1 ? ` ${i + 1}` : ""}${l.variant.size_label ? ` · ${l.variant.size_label}` : ""}${l.quantity > 1 ? ` × ${l.quantity}` : ""}`,
        value: money(l.unit_minor * l.quantity),
      })),
      { label: `Shipping · ${q.shipping.tracked ? "tracked" : "untracked"}`, value: money(q.shipping.amount_minor) },
      { label: "Tax", value: taxLine("total") },
    ],
    total: money(q.total.amount_minor),
    delivery,
    validUntil: clockWithZone(q.expires_at, timeZone),
  };
}

/** "3 prints · 30 × 40 cm, 45 × 60 cm": an order or a price in one line. */
export function printsText(items: Array<{ size: string | null; qty: number }>): string {
  const n = items.reduce((s, i) => s + i.qty, 0);
  return [`${n} ${n === 1 ? "print" : "prints"}`, [...new Set(items.map((i) => i.size).filter(Boolean))].join(", ")].filter(Boolean).join(" · ");
}

// ── idempotency and re-entry ─────────────────────────────────────────────
export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

/** One `Idempotency-Key` per quote (#59): a double click or reload reuses it. */
export function orderKey(store: KV, quoteId: string, random: () => string): string {
  const k = `ga.checkout.key.${quoteId}`;
  const have = store.getItem(k);
  if (have && /^[A-Za-z0-9_-]{16,64}$/.test(have)) return have;
  const v = random();
  store.setItem(k, v);
  return v;
}

/** What survives a reload or an expired price in this tab: never amounts. */
export interface Saved { proof_id: string; /** Whose it is: another account in the same tab starts empty. */ account: string; address: Address | null; quote_id: string | null; order_id: string | null; refill: Refill | null }
/** The prints put back in the cart to price order `order_id` again: they leave it if that order is paid after all. */
export interface Refill { order_id: string; proof_ids: string[] }
export const savedKey = (proofId: string) => `ga.checkout.${proofId}`;
export function parseSavedCheckout(raw: string | null, proofId: string, account: string): Saved {
  const empty: Saved = { proof_id: proofId, account, address: null, quote_id: null, order_id: null, refill: null };
  if (!raw) return empty;
  try {
    const o = JSON.parse(raw);
    if (!o || o.proof_id !== proofId || o.account !== account) return empty;
    const address = o.address && typeof o.address === "object"
      ? normalise(Object.fromEntries(FIELDS.map((f) => [f.field, typeof o.address[f.field] === "string" ? o.address[f.field] : ""])) as unknown as Address)
      : null;
    const refill = isOrderId(o.refill?.order_id) && Array.isArray(o.refill.proof_ids) ? { order_id: o.refill.order_id, proof_ids: o.refill.proof_ids.filter(isProofId) } : null;
    return { proof_id: proofId, account, address, refill, quote_id: isQuoteId(o.quote_id) ? o.quote_id : null, order_id: isOrderId(o.order_id) ? o.order_id : null };
  } catch { return empty; }
}

// ── API failures on /checkout/ ───────────────────────────────────────────
export type CheckoutScreen = "details" | "quote" | "earlier" | "handoff" | "closed" | "sample" | "notfound" | "signin" | "email" | "proof" | "failed";
export interface Failure { screen: CheckoutScreen; message: string; retry?: boolean; quoteExpired?: boolean; unshippable?: boolean; orderId?: string; duplicate?: boolean }

/** One place that turns a quote or order failure into the step and sentence the page shows. */
export function checkoutFailure(status: number, code: string, extra: { order_id?: string; country?: string } = {}): Failure {
  if (status === 0 && code === "offline") return { screen: "failed", retry: true, message: "You are offline. Nothing was lost. Try again when you are back online." };
  if (status === 0) return { screen: "failed", retry: true, message: "The server took too long to answer. Nothing was charged. Try again." };
  if (status === 401) return { screen: "signin", message: "Sign in again to continue. Your address stays on this page." };
  if (code === "email_verification_required") return { screen: "email", message: "Confirm your email address first: the receipt and the order updates go there." };
  if (code === "consent_required") return { screen: "details", message: "Tick the box to agree that the print partner may receive what it needs to make and send the print." };
  if (/sample_not_(printable|orderable)/.test(code)) return { screen: "sample", message: "Examples can be viewed and kept, but not printed." };
  if (code === "proof_not_approved" || code === "master_unavailable") return { screen: "proof", message: code === "master_unavailable" ? "The print file for this proof is not ready. Go back to the proof." : "This proof is not approved yet. Go back to the proof and approve it." };
  if (status === 404 || code === "proof_not_found") return { screen: "notfound", message: "We could not find this proof in your pieces." };
  if (code === "unshippable_country") return { screen: "details", unshippable: true, message: `We do not deliver to ${extra.country ? countryName(extra.country) : "this country"} yet.` };
  if (code === "variant_unavailable") return { screen: "details", message: "Our print partner cannot make this size for this address at the moment. We do not take an order we cannot send to print." };
  if (code === "no_shipping_rate") return { screen: "details", message: "We cannot price delivery to this address yet, so we cannot take the order. Nothing was charged." };
  if (code === "quote_expired") return { screen: "quote", quoteExpired: true, message: "This price has expired" };
  if (code === "quote_already_used") return { screen: "quote", quoteExpired: true, message: "This price was already used for an order. Get a new price to order again." };
  if (code === "cart_changed") return { screen: "quote", quoteExpired: true, message: "Your cart has changed since this price was made. Get a new price." };
  // The page shows that order beside the new price; these words are for when it cannot be read.
  if (code === "open_order_exists") return { screen: "handoff", message: "You already have an unpaid order with this print. We could not read it just now. Nothing was changed. Try again." };
  if (code === "paid_order_exists") return { screen: "handoff", orderId: extra.order_id, duplicate: true, message: "You have already paid for a print of this proof. Order a second copy only if you mean to." };
  if (code === "payment_provider_unavailable") return { screen: "handoff", orderId: extra.order_id, retry: true, message: "The payment page could not be opened. Your order is saved and nothing was charged. Try again." };
  if (code === "already_paid") return { screen: "handoff", orderId: extra.order_id, message: "This order is already paid." };
  if (code === "not_payable") return { screen: "quote", quoteExpired: true, message: "That order can no longer be paid. Get a new price to order again." };
  if (code === "checkout_closed") return { screen: "closed", message: "Ordering is not open yet." };
  if (status === 429) return { screen: "failed", retry: true, message: "Too many requests. Wait a minute, then try again." };
  return { screen: "failed", retry: true, message: "Something went wrong on our side. Nothing was charged. Try again." };
}

// ── order read (GET /v1/orders/:id) ──────────────────────────────────────
export type DisplayState = "paid" | "pending" | "declined" | "expired" | "abandoned" | "checking" | null;
export interface TimelineEntry { key: string; state: "done" | "current" | "upcoming" | "problem"; at: number | null; label: string; detail?: string | null }
export interface OrderRead {
  id: string; public_number: string; status: string; display_state: DisplayState;
  total_minor: number; currency: string; created_at: number;
  items: Array<{ title: string; size_label: string | null; qty: number; unit_minor: number; paper?: string | null; refund?: "pending" | "done" }>;
  shipping_minor: number; destination_masked: { country: string; postal_code: string } | null;
  attempt: { state: string; expires_at: number | null } | null; can_resume: boolean;
  /** Owner only: until when an unpaid order can be paid; the piece of an order of one print, while it is kept. */
  pay_until?: number | null; piece_id?: string | null;
  /** `second_payment`: the order was paid more than once, and this returns the extra payment. The order goes on. */
  refunds?: Array<{ amount_minor: number; state: "pending" | "done" | "failed"; created_at: number; second_payment?: boolean }>;
  /** What a failed refund leaves owed. 0: nothing. null: open, and the server does not know how much. */
  owed_minor?: number | null;
  /** A failed refund is in the queue our team works through. */
  refund_with_team?: boolean;
  /** The latest print is a free reprint. `reported`: the owner reported a problem before it. */
  reprint?: { reported: boolean } | null;
  /** Whether the print partner was given the file, the name and the address. */
  partner_has?: "nothing" | "sent" | "unknown";
  under_review?: boolean;
  timeline?: TimelineEntry[];
  shipments?: Array<{ carrier: string; tracking_url: string | null; tracking_number?: string | null; shipped_at: number }>;
  delivery?: { estimate: { from: number; to: number } | null; delivered_at: number | null; basis: "carrier" | "supplier" | "estimate" | null } | null;
  /** #200: the latest #67 address revision; name and postal_code are null unless the owner reads. */
  destination?: { name: string | null; city: string | null; postal_code: string | null; country: string } | null;
  /** The whole address, for the owner while can_fix_address. */
  fix_address?: Partial<Address> | null;
  /** #198: every flag is false for a grant or status-link reader. */
  actions?: { can_cancel?: boolean; cancel_until?: number | null; can_fix_address?: boolean; can_report?: boolean };
  attention?: { reason: "address" | "supplier_hold" | "asset" | "master_unavailable" | "other"; cause?: "refused" | "mismatch" | null; deadline_at: number | null } | null;
  cancellation?: { state: string; refusal_reason: string | null } | null;
  /** #68: words for every reader; the picture only for the owner of a kept piece. */
  artwork?: { description: string; preview_url: string | null } | null;
}

/** #66: why a cancellation was refused, in words. Never "failed": the order simply goes on. */
const REFUSED: Record<string, string> = {
  in_production: "Your print is already being made, so the order can no longer be cancelled.",
  shipped: "Your print has already been sent, so the order can no longer be cancelled.",
  delivered: "Your print has already been delivered, so the order can no longer be cancelled.",
  supplier_refused: "Our print partner had already started, so the order can no longer be cancelled.",
  dispute_open: "Your bank has an open question about this payment. The order cannot be cancelled here until that is settled.",
  already_cancelled_or_refunded: "This order is already cancelled or refunded.",
};
export const refusalText = (reason: string | null | undefined): string => REFUSED[reason ?? ""] ?? "The order can no longer be cancelled.";

export function cancelFailure(status: number, code: string): string {
  if (code === "not_paid") return "This order is not paid, so there is nothing to cancel.";
  if (status === 401 || status === 403) return "Sign in with the email you ordered with to cancel this order.";
  if (status === 404) return "We could not find this order. Sign in with the email you ordered with.";
  if (status === 429) return "Too many tries. Wait a few minutes, then try again.";
  return "We could not cancel just now. The order is unchanged. Try again.";
}

/** Until when an unpaid order can be paid: the server's time, not that of the payment page. */
const payUntil = (o: OrderRead, tz?: string) => (o.can_resume && o.pay_until ? ` You can pay until ${dateWithZone(o.pay_until, tz)}. After that the order closes by itself.` : "");
/** The bank has the payment, or we cannot read it just now: nothing to pay again or to cancel. */
export const paymentWaits = (o: OrderRead) => o.display_state === "pending" || o.display_state === "checking";

export type CancelOutcome = "cancelled" | "already_paid" | "payment_pending" | "failed";
/** What to say when an unpaid order was not cancelled; "" when it was. */
export const unpaidCancelText = (r: CancelOutcome): string => ({
  cancelled: "",
  already_paid: "The order was not cancelled: it had already been paid. ",
  payment_pending: "The order was not cancelled: the bank already has a payment for it. ",
  failed: "We could not cancel just now. The order is unchanged. Try again. ",
})[r];

export type Action = "receipt" | "track" | "check" | "retry" | "newpage" | "resume" | "cancel" | "piece" | "again";
export interface ReturnView { tone: "ok" | "info" | "warn" | "error"; heading: string; body: string; actions: Action[]; poll: boolean }

/** /checkout/return/: one result from `display_state`, never from the address the page was opened with. */
export function returnView(o: OrderRead, tz?: string): ReturnView {
  switch (o.display_state) {
    case "paid": return { tone: "ok", heading: "Payment received. Your print is ordered.", body: "A receipt is on its way to your email. Production starts 30 to 60 minutes after payment; until then you can cancel from the order page.", actions: ["receipt", "track"], poll: false };
    case "pending": return { tone: "info", heading: "We are confirming with the bank. You do not need to pay again.", body: "This page checks again on its own. It can take a few minutes.", actions: ["check"], poll: true };
    case "checking": return { tone: "info", heading: "We are checking your payment.", body: "Your order is saved. Wait for the result before you pay again. This page checks again on its own.", actions: ["check"], poll: true };
    case "declined": return { tone: "error", heading: "The payment did not go through.", body: "Nothing was charged. Try again with the same or another card; there is only ever one open payment page for this order." + payUntil(o, tz), actions: o.can_resume ? ["retry"] : ["track"], poll: false };
    case "expired": return { tone: "warn", heading: "The payment page timed out.", body: "Nothing was charged. Your order is saved; a new payment page opens for the same order." + payUntil(o, tz), actions: o.can_resume ? ["newpage"] : ["track"], poll: false };
    case "abandoned": return { tone: "warn", heading: "Your order is saved. It is not paid yet.", body: "Nothing was charged. Resume when you are ready; the same payment page opens again while it is valid." + payUntil(o, tz), actions: o.can_resume ? ["resume", "cancel"] : ["track"], poll: false };
    default:
      if (o.status === "cancelled") return { tone: "info", heading: "This order is cancelled. Nothing was charged.", body: `Its payment page is closed.${o.piece_id ? " Your piece and its approved proof are kept, so you can order the print again." : ""}`, actions: o.piece_id ? ["piece", "again"] : ["track"], poll: false };
      return { tone: "info", heading: o.status === "paid_unfulfillable" ? "Payment received. We need to look at this order." : "This order can no longer be paid here.", body: "Open the order page for its current state.", actions: ["track"], poll: false };
  }
}

const STATUS_WORDS: Record<string, string> = {
  awaiting_payment: "Waiting for payment",
  paid: "Paid. Production starts shortly.",
  in_production: "Your print is being made.",
  shipped: "Your print is on its way.",
  delivered: "Delivered.",
  paid_unfulfillable: "Paid. We need to look at this order.",
  cancelled: "Cancelled.",
  refunded: "Refunded in full.",
  disputed: "Under review.",
  // the rest of src/orders/state.ts (#58), in the words of S07's status_label
  in_hold: "Paid. Production starts shortly.",
  submitting: "Your print is being made.",
  needs_attention: "Needs attention.",
  cancel_requested: "Cancellation requested.",
  refund_pending: "Refund pending.",
  refund_failed: "Refund failed.",
};
export const statusWords = (s: string) => STATUS_WORDS[s] ?? "In progress";

const PILL: Record<string, string> = { paid: "Paid", in_hold: "Paid", submitting: "In production", in_production: "In production", shipped: "Shipped", paid_unfulfillable: "Paid" };
/** The status in a word or two, beside the order number: the heading has the sentence. */
export function statusPill(o: OrderRead): string {
  if (reprinting(o)) return "Reprint";
  if (o.status === "delivered" && o.delivery?.basis === "estimate") return "Estimated delivered";
  return PILL[o.status] ?? statusWords(o.status).replace(/\.$/, "");
}

const RANK = ["placed", "paid", "production", "shipped", "delivered"];
const STATUS_STEP: Record<string, number> = { awaiting_payment: 0, paid: 1, in_hold: 1, submitting: 2, in_production: 2, shipped: 3, delivered: 4 };

/**
 * The server timeline (#68) when the read carries one. Until it does, a
 * status-in-words list from `status` alone: no invented dates; only the
 * order's own `created_at` is shown, on "Placed".
 */
export function timelineOf(o: OrderRead): TimelineEntry[] {
  if (Array.isArray(o.timeline) && o.timeline.length) return o.timeline;
  const step = STATUS_STEP[o.status];
  if (step === undefined) {
    return [
      { key: "placed", state: "done", at: o.created_at, label: "Placed" },
      { key: o.status === "cancelled" ? "cancelled" : o.status === "refunded" ? "refund" : "issue", state: "problem", at: null, label: statusWords(o.status) },
    ];
  }
  const labels = ["Placed", "Paid", "In production", "Shipped", "Delivered"];
  return RANK.map((key, i) => ({
    key, label: labels[i], at: i === 0 ? o.created_at : null,
    state: i < step ? "done" : i === step ? (i === 4 ? "done" : "current") : "upcoming",
  }));
}

export const STEP_WORDS: Record<TimelineEntry["state"], string> = { done: "Done", current: "Now", upcoming: "Next", problem: "Needs attention" };

/** `heading` is the page's own heading; `label` and `body` are the notice under it. */
export interface Notice { tone: "ok" | "info" | "warn" | "error"; label: string; heading: string; body: string }

/** Only the owner's read carries the recipient's name. */
export const readByOwner = (o: OrderRead) => o.destination?.name != null;
const BEFORE_SHIPPING = ["paid", "in_hold", "submitting", "in_production"];
const ENDED = ["cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"];
/** A free reprint that has not left yet. */
export const reprinting = (o: OrderRead) => !!o.reprint && BEFORE_SHIPPING.includes(o.status);
/** Ordered again only once this order is over, and while its piece is kept. */
export const canOrderAgain = (o: OrderRead) => !!o.piece_id && ["cancelled", "refund_pending", "refunded"].includes(o.status);
/** What goes back of the order's own payment, or, with `extra`, of a payment on top of it. */
const sum = (o: OrderRead, state: string, extra = false) => (o.refunds ?? []).filter((r) => r.state === state && !!r.second_payment === extra).reduce((n, r) => n + r.amount_minor, 0);
/** A failed refund that is still open: a failed row stays after the money went back another way. */
export const refundOpen = (o: OrderRead) => (o.refunds ?? []).some((r) => r.state === "failed") && o.owed_minor !== 0;

const HEARD = "Contact support if the money has not reached you.";

/** What the server knows of an ended order: nothing went to print, the piece is still there. */
function afterwards(o: OrderRead): string {
  if (!ENDED.includes(o.status)) return "";
  return (o.partner_has === "nothing" ? " Nothing was printed, and no file, name or address was sent to our print partner." : "")
    + (canOrderAgain(o) ? " Your piece is still kept, and you can order a print of it again." : "");
}

/** The heading and the one state notice on /orders/view/. A part that goes back is a sentence in it: the order goes on. */
export function orderNotice(o: OrderRead, tz?: string): Notice {
  const n = stateNotice(o, tz);
  if (refundOpen(o)) return n;
  const part = (m: number) => `${formatPrice(m, o.currency)} of what you paid`;
  const pending = allBack(o) ? 0 : sum(o, "pending"), done = allBack(o) ? 0 : sum(o, "done");
  return { ...n, body: [n.body, pending && `${part(pending)} is being returned to the card you paid with. ${BANKS}`, done && `${part(done)} was returned to the card you paid with.`, paidTwice(o)].filter(Boolean).join(" ") };
}
/** An extra payment goes back in full, whatever happens to the order. */
function paidTwice(o: OrderRead): string {
  const money = (m: number) => `The extra ${formatPrice(m, o.currency)}`;
  const pending = sum(o, "pending", true), done = sum(o, "done", true);
  return !pending && !done ? "" : ["This order was paid more than once.", pending && `${money(pending)} is being returned to the card it was paid with. ${BANKS}`, done && `${money(done)} was returned to the card it was paid with.`, "This changes nothing about your order."].filter(Boolean).join(" ");
}
const BANKS = "Banks usually take 5 to 10 working days to show it.";
/** The order is over, or all of it goes back. */
const allBack = (o: OrderRead) => ENDED.includes(o.status) || sum(o, "pending") + sum(o, "done") >= o.total_minor;

/** Refunds and review first, then the status. */
function stateNotice(o: OrderRead, tz?: string): Notice {
  if (refundOpen(o)) {
    // Only the extra payment did not go back: the order itself is as it was.
    const extra = o.refunds!.every((r) => r.state !== "failed" || r.second_payment);
    return o.owed_minor
      ? { tone: "error", label: `Refund failed · we still owe you ${formatPrice(o.owed_minor, o.currency)}`, heading: "The refund did not go through.", body: `${extra ? "This order was paid more than once, and our payment provider could not return the extra money to the card it was paid with." : "Our payment provider could not return the money to the card you paid with."} This is ours to fix. You do not need to pay again or order again. ${o.refund_with_team ? "A person on our team now handles this refund and will send it another way." : HEARD}` }
      : { tone: "error", label: "Refund failed", heading: "The refund did not go through.", body: `This is ours to fix. You do not need to pay again or order again. ${o.refund_with_team ? "A person on our team now handles this refund." : HEARD}` };
  }
  if (sum(o, "pending") && allBack(o)) return { tone: "info", label: "Refund pending", heading: "Your refund is on its way.", body: `${formatPrice(sum(o, "pending"), o.currency)} is being returned to the card you paid with. ${BANKS}${afterwards(o)}` };
  if (o.under_review) return { tone: "warn", label: "Under review", heading: "This order is under review.", body: "Your bank has asked about this payment. Nothing is needed from you on this page; we write to you if anything changes." };
  const att = attentionNotice(o, tz);
  if (att) return att;
  const done = sum(o, "done");
  if (done && allBack(o)) {
    const all = done >= o.total_minor;
    return { tone: "ok", label: all ? "Refund complete" : "Part refunded", heading: all ? "Refunded in full." : "Partly refunded.", body: `${formatPrice(done, o.currency)} was returned to the card you paid with.${afterwards(o)}` };
  }
  if (reprinting(o)) return { tone: "info", label: "Reprint · no charge", heading: "A reprint is being made.", body: `${o.reprint!.reported ? "You reported a problem with this order. " : ""}We are printing ${o.items.length > 1 ? "from this order" : "this one"} again for you, at no cost to you.` };
  switch (o.status) {
    case "awaiting_payment":
      if (paymentWaits(o)) return { tone: "info", label: "Payment", heading: returnView(o).heading, body: "Your order is saved. Wait for the result before you pay again. It can take a few minutes; “Refresh status” checks again." };
      return { tone: "warn", label: "Not paid yet", heading: "Your order is saved. It is not paid yet.", body: "Nothing was charged." + payUntil(o, tz) };
    case "cancelled":
      // Closed before any payment: nothing to return, so nothing is said about money going back.
      if (o.display_state !== "paid") { const v = returnView(o); return { tone: "info", label: "Cancelled", heading: v.heading, body: v.body }; }
      return { tone: "info", label: "Cancelled", heading: "This order is cancelled.", body: afterwards(o).trim() };
    case "paid": case "in_hold":
      if (o.actions?.can_cancel) return { tone: "info", label: "You can still cancel", heading: "Paid. Production starts shortly.", body: "We hold every order for a short time before it goes to our print partner, so that you can still cancel." };
      return { tone: "info", label: "Before production", heading: "Paid. Production starts shortly.", body: readByOwner(o) ? "Production is the next step. This page shows when it starts." : "Until production starts, the person who placed the order can sign in and cancel it for a full refund." };
    case "submitting": case "in_production": {
      const at = o.timeline?.find((t) => t.key === "production")?.at;
      return { tone: "info", label: "Production has started", heading: "Your print is being made.", body: `${at ? `The order went to our print partner on ${dateWithZone(at, tz)}.` : "The order has gone to our print partner."} From that moment it can no longer be cancelled on this page. The carrier link is emailed when the parcel leaves.` };
    }
    case "shipped": {
      const n = o.shipments?.map((s) => s.tracking_number).filter(Boolean).join(", ");
      return { tone: "info", label: "With the carrier", heading: "Your print is on its way.", body: [o.reprint && "This is the reprint, at no cost to you.", n && `Tracking number ${n}.`, o.shipments?.some((s) => safeTrackingUrl(s.tracking_url)) && "The tracking page is the carrier's, not ours.", deliveryText(o, tz)].filter(Boolean).join(" ") };
    }
    case "delivered": {
      const guess = o.delivery?.basis === "estimate";
      return { tone: guess ? "info" : "ok", label: guess ? "Estimated delivered" : "Delivered", heading: guess ? "Your print should have arrived." : "Delivered.", body: deliveryText(o, tz) ?? "" };
    }
    default: return { tone: "info", label: "Status", heading: statusWords(o.status), body: ((o.status === "paid_unfulfillable" ? "We could not start your print. A refund follows." : "") + afterwards(o)).trim() };
  }
}

/** Why the order can no longer be cancelled here, from its status alone: `can_cancel` is false for other reasons too. */
export function cancelGone(o: OrderRead): string | null {
  if (o.reprint) return null;
  return o.status === "submitting" ? "The order is already with our print partner, so it can no longer be cancelled." : o.status === "in_production" || o.status === "shipped" ? REFUSED[o.status] : null;
}

/** What went back, is on its way back or is still owed, for the order panel and the receipt. */
export function refundRows(o: OrderRead): string[] {
  const money = (m: number) => formatPrice(m, o.currency);
  return [
    sum(o, "done") ? `${money(sum(o, "done"))} · returned` : "",
    sum(o, "pending") ? `${money(sum(o, "pending"))} · on its way` : "",
    sum(o, "done", true) ? `${money(sum(o, "done", true))} · extra payment, returned` : "",
    sum(o, "pending", true) ? `${money(sum(o, "pending", true))} · extra payment, on its way` : "",
    refundOpen(o) ? (o.owed_minor ? `${money(o.owed_minor)} · failed, still owed to you` : "Did not go through") : "",
  ].filter(Boolean);
}

const PARTNER_GETS = "the image file, the print size, your name and delivery address, and nothing else.";
/** What the print partner has, from the server's record of what was sent. */
export function partnerText(o: OrderRead): string {
  switch (o.partner_has) {
    case "nothing": return ENDED.includes(o.status) ? "No file, name or address was sent to it." : `Not sent yet. When production starts, it receives ${PARTNER_GETS}`;
    case "sent": return `T${PARTNER_GETS.slice(1)}`;
    case "unknown": return `We had begun to send this order when it was stopped. It may have ${PARTNER_GETS}`;
    default: return `It receives ${PARTNER_GETS}`;
  }
}

/** A carrier link is a link only when it is https (#68); otherwise text. */
export function safeTrackingUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try { const x = new URL(u); return x.protocol === "https:" ? x.href : null; } catch { return null; }
}

/** "E. P. · Example Town" style masking is server-side; this only words what the read gives. */
export function destinationText(d: OrderRead["destination_masked"]): string {
  if (!d) return "Hidden";
  return [d.postal_code, countryName(d.country)].filter(Boolean).join(" · ");
}

const ADDRESS_CAUSE: Record<string, string> = {
  refused: "Our print partner could not use the address on this order. Correct it below and we send the order again.",
  mismatch: "A different address was typed on the payment page, so we have not sent the order to our print partner yet. Check the address below, correct it if it is wrong, and save it.",
  "": "We could not use the address on this order as it is. Check it below, and we send the order once it is saved.",
};
/** #67 attention: only `address` asks the buyer for anything, and only the owner sees the form. */
export function attentionNotice(o: OrderRead, tz?: string): Notice | null {
  const a = o.attention;
  if (!a) return null;
  const by = a.deadline_at ? ` We decide by ${dateWithZone(a.deadline_at, tz)}; if it cannot be printed, you get ${(o.items?.length ?? 1) > 1 ? "your money back for it" : "a full refund"}.` : "";
  if (a.reason === "address") {
    return o.actions?.can_fix_address
      ? { tone: "warn", label: "Action needed", heading: "Please check your delivery address.", body: `${ADDRESS_CAUSE[a.cause ?? ""]}${by}` }
      : { tone: "warn", label: "Action needed", heading: "We need a corrected delivery address.", body: `The person who placed the order can correct it after signing in.${by}` };
  }
  return { tone: "info", label: "Paused", heading: "We are looking into this order.", body: `Nothing is needed from you.${by}` };
}

/** Delivery evidence (#68): what the delivery line rests on, said plainly. */
export function deliveryText(o: OrderRead, tz?: string): string | null {
  const d = o.delivery;
  if (!d) return null;
  if (d.delivered_at) {
    const when = dateWithZone(d.delivered_at, tz);
    if (d.basis === "carrier") return `Delivered ${when}. Confirmed by the carrier's tracking.`;
    if (d.basis === "supplier") return `Delivered ${when}, as reported by our print partner.`;
    return `Estimated delivered ${when}. There is no carrier scan for this; it is based on the usual delivery time. If it has not arrived, report it below.`;
  }
  if (d.estimate) return `Expected between ${dateWithZone(d.estimate.from, tz)} and ${dateWithZone(d.estimate.to, tz)}. An estimate, not a promise.`;
  return null;
}

/** Where the order goes, from the #200 destination when present, else the masked one. */
export function deliverTo(o: OrderRead): string {
  const d = o.destination;
  if (d) return [d.name, [d.postal_code, d.city].filter(Boolean).join(" "), countryName(d.country)].filter(Boolean).join(", ");
  return destinationText(o.destination_masked);
}

// ── report a problem (#68, POST /v1/orders/:id/issues) ───────────────────
export type IssueType = "damage" | "not_received" | "address" | "other";
export const ISSUE_TYPES: ReadonlyArray<{ type: IssueType; label: string; help: string }> = [
  { type: "damage", label: "It arrived damaged", help: "Say what is damaged. Keep the print and the packaging until we reply." },
  { type: "not_received", label: "It has not arrived", help: "Tell us when you last checked the tracking, if you have it." },
  { type: "address", label: "The delivery address is wrong", help: "Say what needs to change. Do not include card details." },
  { type: "other", label: "Something else", help: "Tell us what happened." },
];
export const ISSUE_MAX = 1000;
export function issueLocalError(type: string, description: string): string | null {
  if (!ISSUE_TYPES.some((t) => t.type === type)) return "Choose what went wrong.";
  const n = description.trim().length;
  if (n === 0) return "Describe the problem in a sentence or two.";
  if (n > ISSUE_MAX) return `Keep it to ${ISSUE_MAX} characters. It is ${n} now.`;
  return null;
}
export function issueFailure(status: number, code: string): string {
  if (code === "issue_limit") return "This order already has three open reports. We reply to those first; you can add more once one is closed.";
  if (code === "order_not_paid") return "A problem can be reported once the order is paid.";
  if (status === 429 || code === "rate_limited") return "You have sent several reports today. Try again tomorrow, or reply to our email.";
  if (code === "invalid_request") return "We could not read the report. Check it and send it again.";
  if (status === 404) return "We could not find this order.";
  return "The report was not sent. Try again.";
}
export const ISSUE_WORDS: Record<string, string> = { damage: "Arrived damaged", not_received: "Not arrived", address: "Delivery address", other: "Something else" };

// ── address fix (#67, POST /v1/orders/:id/address) ───────────────────────
export function addressFixFailure(status: number, code: string): string {
  if (code === "country_change_not_allowed") return "The country cannot change on a paid order. If it must, report a problem and we refund the order.";
  if (code === "invalid_address") return "Check the highlighted fields.";
  if (code === "no_action_needed" || code === "invalid_state") return "This order no longer needs an address change. Refresh the status.";
  if (status === 429 || code === "rate_limited") return "Too many tries. Report a problem and we fix the address with you.";
  return "The address was not saved. Try again.";
}
