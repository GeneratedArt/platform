// Receipt (REL-405 #65): built only from the order snapshot and the payment
// facts sealed at the paid claim (#58), never the live catalogue.

import { orderLines, type OrderLineRow } from "../db/orderLines";
import type { Context } from "hono";
import type { Env } from "../types";
import { findOrder, findSnapshot, type OrderRow, type SnapshotRow } from "../db/orders";
import { maskPostalCode, type ShipTo } from "../quotes/address";
import { maskDestination } from "./mask";
import { holdSeconds } from "./steps";
import { mintStatusLink, siteOrigin } from "./links";
import { orderMailer, type ReceiptMailParams } from "./mailer";
import { money, orderReceipt } from "./templates/order_receipt";
import type { OrderAccessVariables } from "./access";
import { commerceLog } from "../lib/commerceLog";
import { taxLine } from "../../client/lib/tax";

const NO_STORE = { "Cache-Control": "no-store" };
export const PRINTER_RECEIVES = ["image file", "print size", "name", "delivery address"] as const;
const RECEIPT_MAX_ATTEMPTS = 5;
const SEND_LEASE_S = 60;

export interface Receipt {
  order: { id: string; number: string; placed_at: number; paid_at: number };
  seller: { name: string | null; address: string | null; tax_id: string | null };
  items: { name: string; size_label: string; quantity: number; amount_minor: number }[];
  shipping: { method: string; amount_minor: number };
  tax: { included: true; amount_minor: number | null };
  total: { amount_minor: number; currency: string };
  payment: { method: "card" };
  ship_to: { name: string; city: string; postal_code: string; country: string }; // name and postal code masked unless the owner reads
  printer_receives: readonly string[];
  cancel_until: number | null;
}

async function cancelUntil(env: Env, o: OrderRow): Promise<number | null> {
  if (!o.paid_at) return null;
  const f = await env.CONSUMER_DB!.prepare(`SELECT MIN(hold_until) h FROM job_fulfilment WHERE order_id = ?`).bind(o.id).first<{ h: number | null }>();
  return f?.h ?? o.paid_at + holdSeconds(env);
}

export function receiptFrom(o: OrderRow, s: SnapshotRow, lines: OrderLineRow[], env: Env, cancel: number | null): Receipt {
  const ship = JSON.parse(s.ship_to_json) as ShipTo;
  return {
    order: { id: o.id, number: o.public_number, placed_at: o.created_at, paid_at: o.paid_at! },
    seller: { name: env.SELLER_LEGAL_NAME ?? null, address: env.SELLER_ADDRESS ?? null, tax_id: env.SELLER_TAX_ID ?? null },
    items: lines.map((l) => ({ name: l.product_title, size_label: l.size_label, quantity: l.quantity, amount_minor: l.quantity * l.unit_amount_minor })),
    shipping: { method: s.shipping_method, amount_minor: s.shipping_minor },
    tax: { included: true, amount_minor: s.tax_included_minor },
    total: { amount_minor: s.amount_paid_minor ?? s.total_minor, currency: s.currency },
    payment: { method: "card" },
    // After REL-309 (#77) erasure only the country is left; the rest is null.
    ship_to: { name: ship.name ?? null, city: ship.city ?? null, postal_code: ship.postal_code ?? null, country: ship.country },
    printer_receives: PRINTER_RECEIVES,
    cancel_until: cancel,
  };
}

export async function buildReceipt(env: Env, orderId: string): Promise<Receipt | null> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, orderId);
  if (!o || !o.paid_at) return null;
  const s = await findSnapshot(db, orderId);
  if (!s) return null;
  return receiptFrom(o, s, await orderLines(db, o.id), env, await cancelUntil(env, o));
}

/** What a reader with a status link or a lookup code gets: initials and a masked postal code. */
export function maskReceipt(r: Receipt): Receipt {
  const { name, postal_code } = r.ship_to;
  return { ...r, ship_to: { ...r.ship_to, name: name && maskDestination({ name }).initials, postal_code: postal_code && maskPostalCode(postal_code) } };
}

export function receiptText(r: Receipt): string {
  const iso = (t: number) => new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const c = r.total.currency;
  return [
    `Receipt for order ${r.order.number}`,
    `Placed: ${iso(r.order.placed_at)}`,
    `Paid: ${iso(r.order.paid_at)} (card)`,
    "",
    `Seller: ${r.seller.name ?? "(seller details pending)"}`,
    r.seller.address ? `Address: ${r.seller.address}` : null,
    r.seller.tax_id ? `Tax id: ${r.seller.tax_id}` : null,
    "",
    ...r.items.map((i) => `${i.quantity} x ${i.name}, ${i.size_label}: ${money(i.amount_minor, c)}`),
    `Shipping (${r.shipping.method}): ${money(r.shipping.amount_minor, c)}`,
    `Total: ${money(r.total.amount_minor, c)}`,
    r.tax.amount_minor ? `Tax inside the total: ${money(r.tax.amount_minor, c)}` : r.tax.amount_minor === 0 ? "Tax: none charged" : `${taxLine("total")}.`,
    "",
    `Ships to: ${[r.ship_to.name, [r.ship_to.postal_code, r.ship_to.city].filter(Boolean).join(" "), r.ship_to.country].filter(Boolean).join(", ")}`,
    `The printer receives: ${r.printer_receives.join(", ")}.`,
    r.cancel_until ? `Cancel until: ${iso(r.cancel_until)}` : null,
    "",
  ].filter((l) => l !== null).join("\n");
}

// GET /v1/orders/:id/receipt[?format=text]
export async function receiptHandler(c: Context<{ Bindings: Env; Variables: OrderAccessVariables }>) {
  const { orderId, via } = c.get("orderAccess");
  const full = await buildReceipt(c.env, orderId);
  const r = full && via !== "owner" ? maskReceipt(full) : full;
  if (!r) return c.json({ error: "receipt_unavailable" }, 409, NO_STORE);
  if (c.req.query("format") === "text") {
    return c.body(receiptText(r), 200, { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "attachment; filename=receipt.txt" });
  }
  return c.json({ receipt: r }, 200, NO_STORE);
}

export type ReceiptSendResult = "sent" | "already" | "deferred" | "failed" | "busy" | "not_paid";

// Exactly one receipt per order: the order_mail row (receipt:{order_id}) is
// the ledger; a 60 s lease keeps a webhook send and a drain send apart, and
// the mail adapter dedupes on the same key.
export async function sendReceiptMail(env: Env, orderId: string, now = Math.floor(Date.now() / 1000)): Promise<ReceiptSendResult> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, orderId);
  if (!o || !o.paid_at || o.status === "paid_unfulfillable") return "not_paid";
  const key = `receipt:${orderId}`;
  await db.prepare(`INSERT OR IGNORE INTO order_mail (order_id, kind, idempotency_key, state, created_at) VALUES (?, 'receipt', ?, 'pending', ?)`).bind(orderId, key, now).run();
  const send = orderMailer();
  if (!send) return "deferred";
  const lease = await db
    .prepare(
      `UPDATE order_mail SET last_attempt_at = ?, attempts = attempts + 1
        WHERE order_id = ? AND kind = 'receipt' AND state <> 'sent' AND attempts < ? AND (last_attempt_at IS NULL OR last_attempt_at <= ?)`,
    )
    .bind(now, orderId, RECEIPT_MAX_ATTEMPTS, now - SEND_LEASE_S)
    .run();
  if ((lease.meta.changes ?? 0) === 0) {
    const row = await db.prepare(`SELECT state FROM order_mail WHERE order_id = ? AND kind = 'receipt'`).bind(orderId).first<{ state: string }>();
    return row?.state === "sent" ? "already" : "busy";
  }
  let ok = false;
  let code: string | null = null;
  try {
    // All inside the try: a receipt that cannot be built is recorded on its
    // own row and does not stop the rest of the drain.
    const s = (await findSnapshot(db, orderId))!;
    const r = receiptFrom(o, s, [], env, await cancelUntil(env, o));
    const params: ReceiptMailParams = {
      order_number: r.order.number,
      item_name: s.product_title, // for several prints a summary; the receipt page lists them
      size_label: s.size_label,
      item_minor: s.item_minor,
      shipping_minor: r.shipping.amount_minor,
      total_minor: r.total.amount_minor,
      currency: r.total.currency,
      ship_name: r.ship_to.name,
      ship_city: r.ship_to.city,
      ship_postal_code: r.ship_to.postal_code,
      ship_country: r.ship_to.country,
      cancel_until: r.cancel_until,
      status_url: await mintStatusLink(env, orderId, now),
      terms_url: `${siteOrigin(env)}/terms/`,
    };
    orderReceipt.validate(params as unknown as Record<string, unknown>);
    const res = await send({ template: "order_receipt", idempotencyKey: key, to: s.contact_email ?? "", params }, env);
    ok = res.ok;
    code = res.ok ? null : (res.code ?? "send_failed");
  } catch {
    code = "send_threw";
  }
  if (ok) {
    await db.prepare(`UPDATE order_mail SET state = 'sent', sent_at = ?, last_error_code = NULL WHERE order_id = ? AND kind = 'receipt'`).bind(now, orderId).run();
    return "sent";
  }
  await db.prepare(`UPDATE order_mail SET state = 'failed', last_error_code = ? WHERE order_id = ? AND kind = 'receipt' AND state <> 'sent'`).bind(code, orderId).run();
  commerceLog("receipt_mail_failed", { order_id: orderId, code }, "error");
  return "failed";
}

// Minute cron: paid orders from the last 7 days without a sent receipt and
// fewer than 5 attempts, so a crash after the paid batch cannot lose one.
export async function drainReceiptMail(env: Env, now = Math.floor(Date.now() / 1000), limit = 25): Promise<Record<string, number>> {
  const db = env.CONSUMER_DB;
  if (!db || !orderMailer()) return {};
  const rows = await db
    .prepare(
      `SELECT o.id FROM orders o LEFT JOIN order_mail m ON m.order_id = o.id AND m.kind = 'receipt'
        WHERE o.paid_at IS NOT NULL AND o.paid_at > ? AND o.status <> 'paid_unfulfillable'
          AND (m.order_id IS NULL OR (m.state <> 'sent' AND m.attempts < ?))
        ORDER BY o.paid_at LIMIT ?`,
    )
    .bind(now - 7 * 86400, RECEIPT_MAX_ATTEMPTS, limit)
    .all<{ id: string }>();
  const out: Record<string, number> = {};
  for (const r of rows.results ?? []) {
    const res = await sendReceiptMail(env, r.id, now);
    out[res] = (out[res] ?? 0) + 1;
  }
  return out;
}
