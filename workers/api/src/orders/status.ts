// advanceOrderStatus (REL-503 #63): the fulfilment path's only status
// writer. Forward only along the fulfilment rank; never touches an order
// that is cancelled, refunded or in a refund state. While an order is
// disputed, a forward observation advances `resume_status` instead (#58).

import type { Env } from "../types";
import { findOrder } from "../db/orders";
import { notificationStatement } from "../notify/outbox";
import { dedupeKey } from "../notify/kinds";
import { certificateStatement, certificatesEnabled } from "../certificates/issue";
import { emit } from "../analytics/emit";
import { FULFILMENT_RANK, isAllowed, transitionStatements, type ActorKind, type OrderStatus } from "./state";

const FROZEN: ReadonlySet<OrderStatus> = new Set(["cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"]);

// `order_shipped` and `order_delivered` (#41), once per order. An order can
// enter a status again after a problem or a dispute; order_events keeps every
// entry, so only the first one is counted. While disputed, no such row exists
// yet: `expected` is then 0.
async function emitFirst(env: Env, orderId: string, to: OrderStatus, expected: 0 | 1): Promise<void> {
  if (to !== "shipped" && to !== "delivered") return;
  try {
    const r = await env.CONSUMER_DB!.prepare(`SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND to_status = ?`).bind(orderId, to).first<{ n: number }>();
    if (r?.n === expected) emit(env, `order_${to}`);
  } catch {
    // The status has moved already: a missed count must not undo or repeat it.
  }
}

export type AdvanceResult = "moved" | "noop" | "resume_advanced";

export async function advanceOrderStatus(
  env: Env,
  orderId: string,
  to: OrderStatus,
  actor: { kind: ActorKind; ref?: string | null },
  detail?: Record<string, string | number | boolean | null>,
): Promise<AdvanceResult> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, orderId);
  if (!o || FROZEN.has(o.status) || o.status === to) return "noop";
  // A pending cancellation (#66) is not undone by a supplier observation:
  // only its own settle moves cancel_requested back to production.
  if (o.status === "cancel_requested" && FULFILMENT_RANK[to] !== undefined) return "noop";
  const now = Math.floor(Date.now() / 1000);
  if (o.status === "disputed") {
    const cur = FULFILMENT_RANK[o.resume_status as OrderStatus] ?? 0;
    const next = FULFILMENT_RANK[to];
    if (next === undefined || next <= cur) return "noop";
    const r = await db
      .prepare(`UPDATE orders SET resume_status = ?, updated_at = ? WHERE id = ? AND status = 'disputed' AND version = ?`)
      .bind(to, now, orderId, o.version)
      .run();
    if ((r.meta.changes ?? 0) !== 1) return "noop";
    await emitFirst(env, orderId, to, 0);
    return "resume_advanced";
  }
  const from = FULFILMENT_RANK[o.status];
  const target = FULFILMENT_RANK[to];
  if (from !== undefined && target !== undefined && target <= from) return "noop";
  if (!isAllowed(o.status, to)) return "noop";
  // An open problem keeps the order in needs_attention: a poll that sees the
  // same stage again is not "issue cleared" (#67). Delivery still ends it.
  if (o.status === "needs_attention" && (to === "in_production" || to === "shipped")) {
    const open = await db.prepare(`SELECT 1 AS x FROM order_attention WHERE order_id = ? AND resolved_at IS NULL LIMIT 1`).bind(orderId).first();
    if (open) return "noop";
  }
  try {
    // REL-505 (#84): the notice row commits with the transition.
    const notices: D1PreparedStatement[] = [];
    const applied = { sql: `EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ? AND status = ?)`, binds: [orderId, o.version + 1, to] };
    if (to === "in_production") {
      const j = await db.prepare(`SELECT MAX(seq) AS s FROM production_jobs WHERE order_id = ?`).bind(orderId).first<{ s: number | null }>();
      notices.push(notificationStatement(db, { orderId, kind: "order_in_production", dedupeKey: dedupeKey.in_production(orderId, j?.s ?? 1), now }, applied));
    }
    // REL-508 (#86): the certificate commits with the first shipped transition,
    // or with delivery when no poll saw the print shipped. One per order.
    if ((to === "shipped" || to === "delivered") && certificatesEnabled(env)) notices.push(certificateStatement(db, orderId, now, applied));
    if (to === "delivered" && (detail?.basis === "supplier" || detail?.basis === "carrier")) {
      notices.push(notificationStatement(db, { orderId, kind: "order_delivered", dedupeKey: dedupeKey.delivered(orderId), now }, applied));
    }
    const [u] = await db.batch([...transitionStatements(db, { orderId, from: o.status, to, version: o.version, actor, detail, now }), ...notices]);
    if ((u.meta.changes ?? 0) !== 1) return "noop";
    await emitFirst(env, orderId, to, 1);
    return "moved";
  } catch (e) {
    if (/UNIQUE|illegal_transition/i.test((e as Error).message)) return "noop";
    throw e;
  }
}
