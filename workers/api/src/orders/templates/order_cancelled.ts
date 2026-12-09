// order_cancelled mail (REL-406 #66), in the REL-110 (#33) TemplateDef
// shape like order_receipt. Closed params: order number, refund amount and
// currency, status link. No artwork, signal wording or card details. The
// refund timing sentence is placeholder wording until REL-408 (#56) / the
// owner (#26) supply it.

import { money } from "./order_receipt";

export interface CancelledMailParams {
  order_number: string;
  refund_minor: number;
  currency: string;
  status_url: string;
}
export const CANCELLED_PARAM_KEYS = ["order_number", "refund_minor", "currency", "status_url"] as const;
export const REFUND_TIMING_TEXT = "Refunds usually reach your account within 5 to 10 business days, depending on your bank.";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function validate(p: Record<string, unknown>): CancelledMailParams {
  for (const k of Object.keys(p)) if (!(CANCELLED_PARAM_KEYS as readonly string[]).includes(k)) throw new Error(`unknown_param:${k}`);
  if (!Number.isInteger(p.refund_minor) || (p.refund_minor as number) < 0) throw new Error("bad_param:refund_minor");
  if (typeof p.status_url !== "string" || !/^https:\/\//.test(p.status_url) || /[?&]t=/.test(p.status_url)) throw new Error("bad_param:status_url");
  return p as unknown as CancelledMailParams;
}

function render(p: CancelledMailParams): { subject: string; text: string; html: string } {
  const refund = p.refund_minor > 0 ? `We have started a refund of ${money(p.refund_minor, p.currency)}. ${REFUND_TIMING_TEXT}` : null;
  const text = [`Order ${p.order_number} is cancelled.`, refund, "", `Order status: ${p.status_url}`].filter((l) => l !== null).join("\n");
  const html = [
    `<p>Order <strong>${esc(p.order_number)}</strong> is cancelled.</p>`,
    refund ? `<p>${esc(refund)}</p>` : "",
    `<p><a href="${esc(p.status_url)}">Order status</a></p>`,
  ].join("\n");
  return { subject: `Order ${p.order_number} cancelled`, text, html };
}

export const orderCancelled = { name: "order_cancelled", version: 1, paramKeys: CANCELLED_PARAM_KEYS, validate, render };
