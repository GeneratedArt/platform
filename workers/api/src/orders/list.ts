// GET /v1/orders (REL-504 #68): the member's own orders, newest first,
// paged by an opaque cursor. Behind requireConsumer + requireMember.

import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import type { OrderStatus } from "./state";

const PAGE = 20;
const NO_STORE = { "Cache-Control": "no-store" };
const REPRINT_LABEL = "Reprint under way";
const BEFORE_SHIPPING: ReadonlySet<OrderStatus> = new Set(["in_hold", "submitting", "in_production"]);

export const STATUS_LABELS: Record<OrderStatus, string> = {
  awaiting_payment: "Awaiting payment",
  paid: "Paid",
  paid_unfulfillable: "We're looking into it",
  in_hold: "Paid",
  submitting: "In production",
  in_production: "In production",
  shipped: "Shipped",
  delivered: "Delivered",
  needs_attention: "Needs attention",
  cancel_requested: "Cancellation requested",
  cancelled: "Cancelled",
  refund_pending: "Refund pending",
  refunded: "Refunded",
  refund_failed: "Refund failed",
  disputed: "Under review",
};

function encodeCursor(at: number, id: string): string {
  return btoa(`${at}:${id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decodeCursor(c: string): { at: number; id: string } | null {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(c)) return null;
  try {
    const m = /^(\d{1,12}):(ord_[0-9a-f]{32})$/.exec(atob(c.replace(/-/g, "+").replace(/_/g, "/")));
    return m ? { at: Number(m[1]), id: m[2] } : null;
  } catch {
    return null;
  }
}

export async function listOrdersHandler(c: Context<{ Bindings: Env; Variables: AuthVariables }>) {
  const consumer = c.get("consumer")!;
  const raw = c.req.query("cursor");
  const cur = raw === undefined ? null : decodeCursor(raw);
  if (raw !== undefined && !cur) return c.json({ error: "invalid_cursor" }, 400, NO_STORE);
  const rows = await c.env.CONSUMER_DB!
    .prepare(
      `SELECT o.id, o.status, o.created_at, o.total_minor, o.currency, s.product_title, s.size_label,
              EXISTS (SELECT 1 FROM production_jobs j WHERE j.order_id = o.id AND j.seq > 1 AND j.state NOT IN ('cancelled', 'failed')) AS reprint
         FROM orders o JOIN order_snapshots s ON s.order_id = o.id
        WHERE o.account_id = ? AND (? IS NULL OR o.created_at < ? OR (o.created_at = ? AND o.id < ?))
        ORDER BY o.created_at DESC, o.id DESC LIMIT ?`,
    )
    .bind(consumer.accountId, cur?.at ?? null, cur?.at ?? null, cur?.at ?? null, cur?.id ?? null, PAGE + 1)
    .all<{ id: string; status: OrderStatus; created_at: number; total_minor: number; currency: string; product_title: string; size_label: string; reprint: number }>();
  const list = rows.results ?? [];
  const page = list.slice(0, PAGE);
  const last = page[page.length - 1];
  return c.json(
    {
      orders: page.map((o) => ({
        id: o.id,
        status: o.status,
        status_label: o.reprint && BEFORE_SHIPPING.has(o.status) ? REPRINT_LABEL : (STATUS_LABELS[o.status] ?? o.status),
        placed_at: o.created_at,
        item: { name: o.product_title, size_label: o.size_label },
        total: { amount_minor: o.total_minor, currency: o.currency },
      })),
      next_cursor: list.length > PAGE && last ? encodeCursor(last.created_at, last.id) : null,
    },
    200,
    NO_STORE,
  );
}
