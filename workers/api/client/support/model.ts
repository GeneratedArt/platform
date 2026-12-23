// /support/ (REL-507 #85), client side (Session 05): pure helpers, no DOM.
// Design board B5 `problem` (HANDOFF.md §5). Server contract: S07's #215,
// docs/release/commerce-contract.md "Support intake (#85)".

export type SupportReason = "damage" | "fault" | "wrong_item" | "not_received" | "return" | "refund_missing" | "other" | "question";
/** #215 categories. */
export type SupportCategory = "damaged" | "wrong_item" | "not_arrived" | "quality" | "return" | "order_question" | "privacy" | "other";

/** The order reasons, in the board's order and words, with returns (#56) before "Something else". */
export const ORDER_REASONS: ReadonlyArray<{ reason: SupportReason; label: string }> = [
  { reason: "damage", label: "It arrived damaged" },
  { reason: "fault", label: "The print has a fault" },
  { reason: "wrong_item", label: "It is not what I ordered" },
  { reason: "not_received", label: "It has not arrived" },
  { reason: "return", label: "I want to return it" },
  { reason: "refund_missing", label: "A refund has not reached me" },
  { reason: "other", label: "Something else" },
];
/** What each reason is sent as. A missing refund is a question about the order; a general question is "other". */
export const CATEGORY: Record<SupportReason, SupportCategory> = {
  damage: "damaged", fault: "quality", wrong_item: "wrong_item", not_received: "not_arrived",
  return: "return", refund_missing: "order_question", other: "other", question: "other",
};
export const reasonLabel = (r: string) => ORDER_REASONS.find((x) => x.reason === r)?.label ?? (r === "question" ? "A question" : "Something else");
/** Reasons where a photo helps; the page says so beside the photo field. */
export const PHOTO_HELPS = new Set<SupportReason>(["damage", "fault", "wrong_item"]);

export const DESCRIPTION_MAX = 2000;
export const PHOTO_MAX = 4;
export const PHOTO_BYTES_MAX = 10 * 1024 * 1024;
/** #215 refuses an upload over 8 MB; the redrawn JPEG is checked against this before it is sent. */
export const UPLOAD_BYTES_MAX = 8 * 1024 * 1024;
export const PHOTO_LONG_SIDE = 2400;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/heic", "image/heif"] as const;

export type SupportField = "reason" | "description" | "email" | "photos";
export interface SupportError { field: SupportField; message: string }
export interface SupportInput { orderBound: boolean; reason: string; description: string; email: string; signedInEmail: boolean; photos: number }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Every problem with the form, in field order; empty when it can be sent. */
export function supportErrors(i: SupportInput): SupportError[] {
  const out: SupportError[] = [];
  if (i.orderBound && !ORDER_REASONS.some((r) => r.reason === i.reason)) out.push({ field: "reason", message: "Choose what went wrong." });
  const n = i.description.trim().length;
  if (n === 0) out.push({ field: "description", message: i.orderBound ? "Describe what happened in a sentence or two." : "Write your question." });
  else if (n > DESCRIPTION_MAX) out.push({ field: "description", message: `Keep it to ${DESCRIPTION_MAX} characters. It is ${n} now.` });
  // an order report replies to the account; a general question needs an address (#215 contact_email)
  if (!i.orderBound && !i.signedInEmail && !EMAIL.test(i.email.trim())) out.push({ field: "email", message: i.email.trim() ? "Enter an email address like name@example.com." : "Enter the email address we should reply to." });
  if (i.photos > PHOTO_MAX) out.push({ field: "photos", message: `Add up to ${PHOTO_MAX} photos. Remove ${i.photos - PHOTO_MAX}.` });
  return out;
}

/** Why one chosen file cannot be added, before it is read; null when it can. */
export function photoProblem(f: { name: string; type: string; size: number }, already: number): string | null {
  if (already >= PHOTO_MAX) return `You can add up to ${PHOTO_MAX} photos.`;
  const type = f.type || (/\.(heic|heif)$/i.test(f.name) ? "image/heic" : "");
  if (!(PHOTO_TYPES as readonly string[]).includes(type)) return `${f.name} is not a JPEG, PNG or HEIC photo.`;
  if (f.size > PHOTO_BYTES_MAX) return `${f.name} is larger than 10 MB.`;
  if (f.size === 0) return `${f.name} is empty.`;
  return null;
}

/** The redraw size: the long side at most 2400 px, never upscaled. */
export function scaleTo(w: number, h: number, max = PHOTO_LONG_SIDE): { w: number; h: number } {
  const long = Math.max(w, h);
  if (long <= max) return { w, h };
  const k = max / long;
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

export const bytesText = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** #215 field names to the page's fields. */
export const FIELD_OF: Record<string, SupportField> = { category: "reason", description: "description", contact_email: "email", photo_ids: "photos", photo: "photos" };

/** A refusal in words: one sentence, one next step. `reupload` means the photos must be sent again. */
export function supportFailure(status: number, code: string, field?: string, orderBound = true): { message: string; field?: SupportField; retry: boolean; reupload?: boolean } {
  if (code === "too_large") return { message: "A photo is too large to send. Remove it, or take it again at a lower size.", field: "photos", retry: false };
  if (code === "unsupported_type") return { message: "A photo could not be read by our server. Remove it and add a JPEG instead.", field: "photos", retry: false };
  if (code === "photo_not_yours") return { message: "Your photos need to be sent again from this browser. Press send again; nothing you typed is lost.", retry: true, reupload: true };
  if (code === "idempotency_mismatch") return { message: "An earlier version of this report already reached us. Send again to add this one as a new report.", retry: true };
  if (code === "order_not_paid") return { message: "This order has not been paid, so there is nothing to report yet. Open the order to finish or cancel it.", retry: false };
  if (code === "turnstile_failed") return { message: "We could not confirm this was sent by a person. Try again.", retry: true };
  if (code === "invalid_input") {
    const f = field ? FIELD_OF[field] : undefined;
    return { message: f === "photos" ? "Remove a photo: a report can carry up to 4." : f === "email" ? "Check the email address." : "We could not read the report. Check it and send it again.", field: f, retry: false };
  }
  if (status === 401 || code === "unauthenticated") return { message: "Sign in with the email you ordered with to report a problem with this order, then send it again.", retry: false };
  // #215 answers one 404 for everything while intake is switched off; without an order that is the only reading
  if (status === 404 && !orderBound) return { message: "Questions cannot be sent from this page right now. Nothing was sent. Try again later.", retry: false };
  if (code === "turnstile_unconfigured") return { message: "Questions cannot be sent from this page right now. Nothing was sent. Try again later.", retry: false };
  if (status === 404) return { message: "We could not open this order here. Sign in with the email you ordered with, or send a question without the order.", retry: false };
  if (status === 429 || code === "rate_limited") return { message: "You have sent several reports today. Try again tomorrow, or reply to our email.", retry: false };
  if (status === 0) return { message: "You are offline. Nothing was sent. Try again when you are back online.", retry: true };
  return { message: "The report was not sent. Nothing was lost; try again.", retry: true };
}

/** Before sending (board side panel). No time or outcome is promised until the owner sets the #56 values. */
export function nextSteps(orderBound: boolean): string[] {
  return orderBound
    ? [
        "We read your report and look at the photos.",
        "We reply by email to the address on your account.",
        "Keep the print and its packaging. Do not send anything back before we ask; we tell you if we need it.",
      ]
    : [
        "We read your question.",
        "We reply to the email address you give.",
        "If it is about an order, open the order and report it there; it helps us find it.",
      ];
}

/** #215 next_steps codes in the page's words; unknown codes are left out. */
export const STEP_WORDS: Record<string, string> = {
  we_review: "We read your report and look at any photos.",
  track_on_order_page: "The order page shows its latest status and tracking.",
  carrier_check: "We ask the carrier where the parcel is.",
  resolution_by_reprint_or_refund_if_eligible: "If the returns policy covers it, we offer a reprint or a refund.",
  outside_window_policy_applies: "This order is outside the returns window, so the returns policy decides what we can offer.",
  privacy_request_route: "We pass requests about your data to our privacy process.",
  reply_by_email: "We reply by email.",
};
/** The steps after sending; a reply time only when the server gives one. */
export function stepsAfter(codes: readonly string[], replyWithinDays: number | null): string[] {
  return codes.filter((c) => c in STEP_WORDS).map((c) =>
    c === "reply_by_email" && typeof replyWithinDays === "number" && replyWithinDays > 0
      ? `We reply by email within ${replyWithinDays} ${replyWithinDays === 1 ? "day" : "days"}.`
      : STEP_WORDS[c]);
}

/** sessionStorage key: a sent report survives a reload of this tab, nothing else. */
export const SENT_KEY = "ga.support.sent";
export interface SentReport { order_id: string | null; reference: string; reason: string; photos: number; order_number: string | null; reply_to: string | null; steps: string[]; reply_within_days: number | null }
export const REF = /^SR-[0-9A-Z]{10}$/;
export function parseSent(raw: string | null): SentReport | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as SentReport;
    if (typeof j?.reference !== "string" || !REF.test(j.reference)) return null;
    return { ...j, order_id: typeof j.order_id === "string" ? j.order_id : null, steps: Array.isArray(j.steps) ? j.steps.filter((x) => typeof x === "string") : [], reply_within_days: typeof j.reply_within_days === "number" ? j.reply_within_days : null };
  } catch { return null; }
}
/** One kept key per order: a report on one order must never be taken for a retry of another's. */
export const keySlot = (orderId: string | null) => `ga.support.key${orderId ? `:${orderId}` : ""}`;
/** #215 idempotency_key: [A-Za-z0-9_-]{16,80}. */
export const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;
