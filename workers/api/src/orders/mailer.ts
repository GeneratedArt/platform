// Order mail seam (REL-405 #65, REL-503 #63). The mail adapter is REL-110
// (#33, PR #112), not on this branch. Whoever owns it registers a sender at
// module load; until then order mail stays pending and the drain retries.
// The sender dedupes on idempotencyKey (mail_messages in #33).

import type { ShippedMail } from "./notify";
import type { Env } from "../types";
import type { CancelledMailParams } from "./templates/order_cancelled";
import type { NoticeKind } from "../notify/kinds";
import type { NoticeParams } from "../notify/templates";

export interface ReceiptMail {
  template: "order_receipt";
  idempotencyKey: string; // receipt:{order_id}
  to: string;
  params: ReceiptMailParams;
}

export interface ReceiptMailParams {
  order_number: string;
  item_name: string;
  size_label: string;
  item_minor: number;
  shipping_minor: number;
  total_minor: number;
  currency: string;
  ship_name: string;
  ship_city: string;
  ship_postal_code: string;
  ship_country: string;
  cancel_until: number | null;
  status_url: string;
  terms_url: string;
}

export interface CancelledMail {
  template: "order_cancelled";
  idempotencyKey: string; // cancelled:{order_id}
  to: string;
  params: CancelledMailParams;
}

// REL-505 (#84): notices from the outbox; idempotencyKey is the dedupe key.
export interface NoticeMail {
  template: NoticeKind;
  idempotencyKey: string;
  to: string;
  params: NoticeParams;
}

// REL-507 (#85): support_received; reference and next steps only, never the
// description. idempotencyKey is support:{ref}.
export interface SupportMail {
  template: "support_received";
  idempotencyKey: string;
  to: string;
  params: { request_ref: string; reply_within_days: number | null; support_url: string };
}

export type OrderMail = ReceiptMail | ShippedMail | CancelledMail | NoticeMail | SupportMail;
// `code: "suppressed"` means the recipient is on the #33 suppression list.
// env is passed so a sender registered at module load can reach the mail
// adapter (src/mail/orderMail.ts, S06 #189); one-argument senders still fit.
export type OrderMailer = (m: OrderMail, env?: Env) => Promise<{ ok: boolean; code?: string; id?: string }>;

let mailer: OrderMailer | null = null;
export function registerOrderMailer(m: OrderMailer | null): void {
  mailer = m;
}
export function orderMailer(): OrderMailer | null {
  return mailer;
}
