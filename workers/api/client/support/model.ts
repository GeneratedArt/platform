// /support/ (REL-507 #85), client side (Session 05): pure helpers, no DOM.
// Design board B5 `problem` (HANDOFF.md §5). The server contract is S07's;
// until it lands the page is built against the proposal in
// https://github.com/GeneratedArt/platform/issues/85#issuecomment-7561208975.

export type SupportReason = "damage" | "fault" | "wrong_item" | "not_received" | "refund_missing" | "other" | "question";

/** The six order reasons, in the board's order and words. */
export const ORDER_REASONS: ReadonlyArray<{ reason: SupportReason; label: string }> = [
  { reason: "damage", label: "It arrived damaged" },
  { reason: "fault", label: "The print has a fault" },
  { reason: "wrong_item", label: "It is not what I ordered" },
  { reason: "not_received", label: "It has not arrived" },
  { reason: "refund_missing", label: "A refund has not reached me" },
  { reason: "other", label: "Something else" },
];
export const reasonLabel = (r: string) => ORDER_REASONS.find((x) => x.reason === r)?.label ?? (r === "question" ? "A question" : "Something else");
/** Reasons where a photo helps; the page says so beside the photo field. */
export const PHOTO_HELPS = new Set<SupportReason>(["damage", "fault", "wrong_item"]);

export const DESCRIPTION_MAX = 2000;
export const PHOTO_MAX = 4;
export const PHOTO_BYTES_MAX = 10 * 1024 * 1024;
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
  if (!i.signedInEmail && !EMAIL.test(i.email.trim())) out.push({ field: "email", message: i.email.trim() ? "Enter an email address like name@example.com." : "Enter the email address we should reply to." });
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

/** A refusal in words: one sentence, one next step. */
export function supportFailure(status: number, code: string): { message: string; field?: SupportField; retry: boolean } {
  if (code === "issue_limit") return { message: "This order already has three open reports. We reply to those first.", retry: false };
  if (code === "too_large") return { message: "A photo is too large to send. Remove it, or take it again at a lower size.", field: "photos", retry: false };
  if (code === "unsupported_type") return { message: "A photo could not be read by our server. Remove it and add a JPEG instead.", field: "photos", retry: false };
  if (code === "turnstile_failed") return { message: "We could not confirm this was sent by a person. Try again.", retry: true };
  if (code === "invalid_request") return { message: "We could not read the report. Check it and send it again.", retry: false };
  if (status === 404) return { message: "We could not open this order here. Sign in with the email you ordered with, or send a question without the order.", retry: false };
  if (status === 429 || code === "rate_limited") return { message: "You have sent several reports today. Try again tomorrow, or reply to our email.", retry: false };
  if (status === 0) return { message: "You are offline. Nothing was sent. Try again when you are back online.", retry: true };
  return { message: "The report was not sent. Nothing was lost; try again.", retry: true };
}

/** What happens next (board side panel): three steps, order-bound or not. */
export function nextSteps(orderBound: boolean): string[] {
  return orderBound
    ? [
        "We read your report and the photos within two working days.",
        "We reply by email. If the print is damaged, faulty or wrong, we reprint it or refund it under our returns policy.",
        "Keep the print and its packaging. Do not send anything back before we ask; we tell you if we need it.",
      ]
    : [
        "We read your question within two working days.",
        "We reply to the email address you give.",
        "If it is about an order, add the order number; it helps us find it.",
      ];
}

/** sessionStorage key: a sent report survives a reload of this tab, nothing else. */
export const SENT_KEY = "ga.support.sent";
export interface SentReport { reference: string; reason: string; photos: number; order_number: string | null; reply_to: string | null }
export function parseSent(raw: string | null): SentReport | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as SentReport;
    return typeof j?.reference === "string" && /^[A-Z0-9-]{4,40}$/.test(j.reference) ? j : null;
  } catch { return null; }
}
