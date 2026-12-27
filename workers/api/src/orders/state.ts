// Order state machine (REL-400 #58). The single source for the transition
// list: migration 0033 seeds `order_transitions` from it, the trigger
// `orders_status_guard` refuses any other pair, and
// scripts/gen_order_state_doc.mjs writes docs/release/order-state-machine.md
// from it. A change here is a new migration plus a regenerated document.

export const ORDER_STATUSES = [
  "awaiting_payment",
  "paid",
  "paid_unfulfillable",
  "in_hold",
  "submitting",
  "in_production",
  "shipped",
  "delivered",
  "needs_attention",
  "cancel_requested",
  "cancelled",
  "refund_pending",
  "refunded",
  "refund_failed",
  "disputed",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ACTOR_KINDS = ["customer", "payment_webhook", "workflow", "sweeper", "supplier", "ops", "system"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export const EVENT_KINDS = [
  "status_changed",
  "attempt_opened",
  "attempt_closed",
  "payment_event",
  "job_state",
  "refund_state",
  "dispute",
  "address_changed",
  "note",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface Transition {
  from: OrderStatus;
  to: OrderStatus;
  // Who may cause it, and what does (shown in the generated document).
  actors: ActorKind[];
  trigger: string;
  issue: string;
}

const t = (from: OrderStatus, to: OrderStatus, actors: ActorKind[], trigger: string, issue: string): Transition => ({ from, to, actors, trigger, issue });

// Every state except awaiting_payment and disputed itself can be disputed;
// the trigger also requires captured_minor > 0 (an unpaid or
// cancelled-before-payment order has nothing to dispute).
const DISPUTABLE: OrderStatus[] = ORDER_STATUSES.filter((s) => s !== "awaiting_payment" && s !== "disputed");

export const TRANSITIONS: readonly Transition[] = [
  t("awaiting_payment", "paid", ["payment_webhook", "customer", "sweeper"], "verified paid session claimed by fulfilCheckout (webhook, return-page refresh or sweeper)", "#60"),
  t("awaiting_payment", "paid_unfulfillable", ["payment_webhook", "customer", "sweeper"], "verified paid session fails a claim guard (sample, master missing, amount or currency mismatch)", "#60"),
  t("awaiting_payment", "cancelled", ["customer", "sweeper"], "unpaid cancel or piece deleted, after the open session is expired at the provider and read back; or payable window over with every attempt expired", "#66 #64"),

  t("paid", "in_hold", ["workflow", "sweeper"], "order workflow starts; hold_until set (D16)", "#63 #64"),
  t("paid", "cancel_requested", ["customer", "ops"], "customer or operator cancel", "#66"),

  t("paid_unfulfillable", "refund_pending", ["payment_webhook", "system"], "automatic full refund executed", "#60 #61"),

  t("in_hold", "submitting", ["workflow"], "hold_until passed; job queued -> submitting in the same batch", "#62 #63"),
  t("in_hold", "cancel_requested", ["customer", "ops"], "cancel during hold; job queued -> cancel_requested", "#66"),
  t("in_hold", "needs_attention", ["workflow"], "ordered master missing or hash differs (master_unavailable)", "#63"),

  t("submitting", "in_production", ["workflow", "supplier"], "supplier order confirmed or found by reference", "#62"),
  t("submitting", "needs_attention", ["workflow", "supplier"], "supplier rejects, creates with issues, or retries exhausted", "#67"),
  t("submitting", "cancel_requested", ["customer", "ops"], "cancel while create in flight; supplier cancel once the create outcome is known", "#66"),

  t("in_production", "shipped", ["supplier", "workflow"], "supplier poke then re-fetch, or polling fallback", "#62 #63"),
  t("in_production", "needs_attention", ["supplier", "ops"], "supplier issue or hold", "#67"),
  t("in_production", "cancel_requested", ["customer", "ops"], "cancel; supplier cancel called", "#66"),
  t("in_production", "cancelled", ["supplier"], "supplier reports the order cancelled on its side", "#66"),

  t("shipped", "delivered", ["supplier", "workflow"], "carrier delivered on re-fetch, or the labelled estimate passed (source recorded)", "#63 #68"),
  t("shipped", "needs_attention", ["customer", "supplier", "ops"], "problem report, return to sender, or operator issue", "#68 #67"),

  t("delivered", "needs_attention", ["customer", "ops"], "problem report inside the claim window, or operator", "#68"),

  t("needs_attention", "in_hold", ["ops"], "operator resubmits after an address fix, or creates reprint job seq+1", "#67 #76"),
  t("needs_attention", "in_production", ["supplier", "ops"], "issue cleared on re-fetch, or report closed: back to the fulfilment state on record", "#67"),
  t("needs_attention", "shipped", ["supplier", "ops"], "issue cleared on re-fetch, or report closed: back to the fulfilment state on record", "#67"),
  t("needs_attention", "delivered", ["supplier", "ops"], "issue cleared on re-fetch, or report closed: back to the fulfilment state on record", "#67 #68"),
  t("needs_attention", "cancel_requested", ["ops"], "cancel while a live supplier order exists", "#66 #67"),
  t("needs_attention", "refund_pending", ["ops", "system"], "operator refund, or automatic refund after the attention time limit, with no live supplier order", "#67 #61"),

  t("cancel_requested", "cancelled", ["workflow", "supplier", "customer", "ops"], "job cancelled before submission (same batch), or supplier confirms the cancel", "#66"),
  t("cancel_requested", "in_production", ["supplier"], "supplier refuses the cancel; customer told why", "#66"),
  t("cancel_requested", "needs_attention", ["sweeper"], "cancel outcome unknown past the sweeper limit", "#64"),

  t("cancelled", "refund_pending", ["system", "workflow"], "automatic full refund when captured_minor > 0", "#66 #61"),
  t("cancelled", "paid_unfulfillable", ["payment_webhook", "sweeper"], "a paid session arrives for an order cancelled while unpaid", "#60"),

  t("refund_pending", "refunded", ["payment_webhook", "sweeper"], "refund events confirm success; succeeded sum equals captured", "#61"),
  t("refund_pending", "refund_failed", ["payment_webhook", "sweeper"], "failed-refund event, or pending limit passed", "#61 #64"),

  t("refunded", "refund_failed", ["payment_webhook", "sweeper"], "the bank sent a finished refund back; the amount is owed again", "#61"),

  t("refund_failed", "refund_pending", ["ops"], "operator retries with a new refund row", "#76"),
  t("refund_failed", "refunded", ["ops"], "operator records a refund made by another route (audited)", "#76"),

  t("disputed", "in_production", ["payment_webhook", "ops"], "dispute won; return to resume_status", "#61"),
  t("disputed", "shipped", ["payment_webhook", "ops"], "dispute won; return to resume_status", "#61"),
  t("disputed", "delivered", ["payment_webhook", "ops"], "dispute won; return to resume_status", "#61"),
  t("disputed", "refunded", ["payment_webhook", "ops"], "dispute won; return to resume_status", "#61"),
  t("disputed", "needs_attention", ["payment_webhook", "ops"], "dispute won while the job was held; operator releases or refunds", "#61"),

  ...DISPUTABLE.map((s) => t(s, "disputed", ["payment_webhook"], "dispute opened (captured_minor > 0); resume_status = previous state", "#61")),
];

// A state with no outgoing transition, or one whose only exit is a dispute.
const TERMINAL: readonly OrderStatus[] = ["delivered", "cancelled", "refunded"];

// Retention (#77). SQL over `orders o`: nothing more happens to this order. A
// lost dispute leaves it `disputed` for good, so that counts too, once no other
// dispute is open. Migration 0054 has the same rule in its triggers.
export const FINISHED_SQL = `(o.status IN (${TERMINAL.map((s) => `'${s}'`).join(", ")})
  OR (o.status = 'disputed' AND o.dispute_outcome = 'lost' AND NOT EXISTS (SELECT 1 FROM disputes x WHERE x.order_id = o.id AND x.closed_at IS NULL)))`;
/** When it finished: the reprint window counts from here. The last delivery counts, whoever recorded it: a
 *  reprint, or a delivery while the order is `disputed`, is on the job only, and a supplier's callback sets no
 *  delivered_at (the next Workflow step does). After a lost dispute, its end if later. */
export const FINISHED_AT_SQL = `MAX(COALESCE((SELECT MAX(COALESCE(f.delivered_at, j.updated_at)) FROM production_jobs j LEFT JOIN job_fulfilment f ON f.job_id = j.id
  WHERE j.order_id = o.id AND j.state = 'delivered'), 0), CASE WHEN o.status = 'disputed'
  THEN MAX(COALESCE(o.delivered_at, 0), COALESCE((SELECT MAX(x.closed_at) FROM disputes x WHERE x.order_id = o.id), o.updated_at))
  ELSE COALESCE(o.delivered_at, o.cancelled_at, o.updated_at) END)`;
/** A job that may still print (a reprint of a delivered order, say) needs the
 *  address and the print file, whatever the order's own dates say. */
export const NO_ACTIVE_JOB = `NOT EXISTS (SELECT 1 FROM production_jobs j WHERE j.order_id = o.id AND j.state NOT IN ('delivered', 'cancelled', 'failed'))`;

export const FULFILMENT_RANK: Partial<Record<OrderStatus, number>> = {
  in_hold: 1,
  submitting: 2,
  in_production: 3,
  shipped: 4,
  delivered: 5,
};

export function isAllowed(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS.some((x) => x.from === from && x.to === to);
}

// A supplier update never lowers fulfilment. `recordedRank` is the highest
// rank the order reached (from its events), so a return from
// needs_attention or disputed cannot go below it either.
export function supplierStepAllowed(recordedRank: number, to: OrderStatus): boolean {
  const r = FULFILMENT_RANK[to];
  return r === undefined || r >= recordedRank;
}

export interface TransitionInput {
  orderId: string;
  from: OrderStatus;
  to: OrderStatus;
  version: number;
  actor: { kind: ActorKind; ref?: string | null };
  // Codes and ids only; never an address, email or free text from a customer.
  detail?: Record<string, string | number | boolean | null>;
  now: number;
  // Extra column assignments, e.g. { payment_intent_id, captured_minor }.
  set?: Record<string, string | number | null>;
  // Extra condition on the UPDATE (SQL over the `orders` row, with args),
  // e.g. the claim's sample and master guards.
  guard?: { sql: string; args: unknown[] };
}

const STAMP: Partial<Record<OrderStatus, string>> = {
  paid: "paid_at",
  cancelled: "cancelled_at",
  shipped: "shipped_at",
  delivered: "delivered_at",
};

// The only way to change orders.status. Returns two statements for the
// caller's own db.batch: the guarded UPDATE (zero rows when the version or
// status is stale) and the event INSERT, which writes only when the order is
// now at version+1 in the target state. Two writers racing on one version:
// the loser's UPDATE changes nothing and its event INSERT hits
// UNIQUE(order_id, seq), so its whole batch rolls back. Callers read the
// UPDATE's meta.changes to learn whether they won.
export function transitionStatements(db: D1Database, input: TransitionInput): [D1PreparedStatement, D1PreparedStatement] {
  if (!isAllowed(input.from, input.to)) throw new Error(`illegal_transition ${input.from} -> ${input.to}`);
  const stamp = STAMP[input.to];
  const sets = ["status = ?", "version = version + 1", "updated_at = ?"];
  const args: unknown[] = [input.to, input.now];
  if (input.to === "disputed") {
    sets.push("resume_status = ?");
    args.push(input.from);
  }
  if (stamp) sets.push(`${stamp} = COALESCE(${stamp}, ?)`), args.push(input.now);
  for (const [k, v] of Object.entries(input.set ?? {})) {
    if (!/^[a-z_]+$/.test(k) || k === "status" || k === "version") throw new Error(`bad column ${k}`);
    sets.push(`${k} = ?`);
    args.push(v);
  }
  const guard = input.guard ? ` AND (${input.guard.sql})` : "";
  const update = db
    .prepare(`UPDATE orders SET ${sets.join(", ")} WHERE id = ? AND status = ? AND version = ?${guard}`)
    .bind(...args, input.orderId, input.from, input.version, ...(input.guard?.args ?? []));
  const event = db
    .prepare(
      `INSERT INTO order_events (order_id, seq, kind, from_status, to_status, actor_kind, actor_ref, detail_json, created_at)
       SELECT ?, ?, 'status_changed', ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ? AND status = ?)`,
    )
    .bind(
      input.orderId,
      input.version + 1,
      input.from,
      input.to,
      input.actor.kind,
      input.actor.ref ?? null,
      input.detail ? JSON.stringify(input.detail) : null,
      input.now,
      input.orderId,
      input.version + 1,
      input.to,
    );
  return [update, event];
}

// A non-status event (attempt opened/closed, payment event, note...). It
// still bumps the order version, so order_events.seq stays the version after
// the change and two writers on one version cannot both record.
export function orderEventStatements(
  db: D1Database,
  input: {
    orderId: string;
    version: number;
    kind: Exclude<EventKind, "status_changed">;
    actor: { kind: ActorKind; ref?: string | null };
    detail?: Record<string, string | number | boolean | null>;
    now: number;
    // Extra column assignments on orders, e.g. { current_attempt_no: 2 }.
    set?: Record<string, string | number | null>;
  },
): [D1PreparedStatement, D1PreparedStatement] {
  const extra = Object.entries(input.set ?? {});
  for (const [k] of extra) if (!/^[a-z_]+$/.test(k) || k === "status") throw new Error(`bad column ${k}`);
  const update = db
    .prepare(
      `UPDATE orders SET ${["version = version + 1", "updated_at = ?", ...extra.map(([k]) => `${k} = ?`)].join(", ")}
        WHERE id = ? AND version = ?`,
    )
    .bind(input.now, ...extra.map(([, v]) => v), input.orderId, input.version);
  const event = db
    .prepare(
      `INSERT INTO order_events (order_id, seq, kind, actor_kind, actor_ref, detail_json, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ?)`,
    )
    .bind(
      input.orderId,
      input.version + 1,
      input.kind,
      input.actor.kind,
      input.actor.ref ?? null,
      input.detail ? JSON.stringify(input.detail) : null,
      input.now,
      input.orderId,
      input.version + 1,
    );
  return [update, event];
}
