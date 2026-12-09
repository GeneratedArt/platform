// advanceOrderStatus (REL-503 #63): the fulfilment path's only status
// writer. Forward only along the fulfilment rank; never touches an order
// that is cancelled, refunded or in a refund state. While an order is
// disputed, a forward observation advances `resume_status` instead (#58).

import type { Env } from "../types";
import { findOrder } from "../db/orders";
import { FULFILMENT_RANK, isAllowed, transitionStatements, type ActorKind, type OrderStatus } from "./state";

const FROZEN: ReadonlySet<OrderStatus> = new Set(["cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"]);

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
    return (r.meta.changes ?? 0) === 1 ? "resume_advanced" : "noop";
  }
  const from = FULFILMENT_RANK[o.status];
  const target = FULFILMENT_RANK[to];
  if (from !== undefined && target !== undefined && target <= from) return "noop";
  if (!isAllowed(o.status, to)) return "noop";
  try {
    const [u] = await db.batch(transitionStatements(db, { orderId, from: o.status, to, version: o.version, actor, detail, now }));
    return (u.meta.changes ?? 0) === 1 ? "moved" : "noop";
  } catch (e) {
    if (/UNIQUE|illegal_transition/i.test((e as Error).message)) return "noop";
    throw e;
  }
}
