// REL-309 (#77) and REL-310 (#94) over the REL-400 order tables (#58,
// S07): the "orders" deletion participant and the "orders" export section.
// Registered from src/index.ts. S06 owns this file; it reads S07's tables
// and changes order status only through S07's transitionStatements.
//
// What this covers today:
//   - deletion preview effects per order (cancel_and_refund,
//     finish_then_delete, already_terminal) and kept_until;
//   - an unpaid order is cancelled: the open checkout session is expired at
//     the provider and read back first; a session found complete is claimed
//     instead, and the paid order is then handled like any other;
//   - the account row stays while any order references it (orders.account_id
//     is NOT NULL REFERENCES accounts), so deletion ends 'pending_orders'
//     instead of failing on the foreign key;
//   - the guest purge skips accounts that have an order;
//   - order grants held by the deleted account are removed;
//   - the export lists every order with its snapshot, events, refunds,
//     tracking and the delivery address.
//   - a paid order whose job is still queued or held is cancelled and
//     refunded through S07's requestCancel (REL-406 #66); a refusal keeps the
//     order and raises an alert.
//   - deferred phase (daily, retention rule deferred_orders): for accounts
//     left 'pending_orders', each terminal order's delivery contact is
//     erased through S07's eraseContactStatements (#248, migration 0047)
//     once it is due, then the erased orders are unlinked to the reserved
//     account (unlinkErasedOrders) and the account is released when none
//     remain. Due means:
//       - never paid: at once (nothing to reprint, preview keeps nothing);
//       - paid: REPRINT_WINDOW_DAYS (owner) after delivery/cancellation, the
//         same date the deletion preview shows as kept_until;
//       - and never before orders.contact_erase_after (REL-605 #80 lock).
//     REPRINT_WINDOW_DAYS unset: the retention rule alerts and calls nothing.
//     Every step is idempotent, and the ledger rows are derived from
//     contact_erased_at, so a run cut short anywhere is finished by the next.
import { orderLines } from "../db/orderLines";
import type { Env } from "../types";
import { logEvent } from "../lib/log";
import { getPaymentClient } from "../payments";
import { PaymentError } from "../payments/types";
import { requestCancel } from "../orders/cancel";
import { eraseContactStatements, UNLINKED_ACCOUNT, unlinkErasedOrders } from "../orders/contact";
import { fulfilCheckout } from "../orders/claim";
import { transitionStatements, TERMINAL_FOR_RETENTION, type OrderStatus } from "../orders/state";
import { stepMasterCopy } from "../orders/steps";
import { clearTitlesStatement } from "../certificates/issue";
import type { DeletionParticipant, OrderEffect } from "./deletion";
import type { ExportSection } from "./export";
import type { LedgerSubject } from "./deletion";

const KEPT = ["snapshot", "ordered_master", "delivery_contact", "email"];
const DAY = 86400;
/** A job that may still print (a reprint of a delivered order, say) needs the
 *  address and the print file, whatever the order's own dates say. */
const NO_ACTIVE_JOB = `NOT EXISTS (SELECT 1 FROM production_jobs j WHERE j.order_id = o.id AND j.state NOT IN ('delivered', 'cancelled', 'failed'))`;
/** SQL over `orders o`: a print of the order whose piece still exists, or is not known to be gone. */
const PIECE_LEFT = `EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND (l.piece_id IS NULL OR EXISTS (SELECT 1 FROM pieces p WHERE p.id = l.piece_id)))`;
/** Orders erased per deferred run; the rest wait for the next day. */
export const DEFERRED_BATCH = 200;

interface OrderLite {
  id: string;
  public_number: string;
  piece_id: string | null;
  status: OrderStatus;
  version: number;
  paid_at: number | null;
  cancelled_at: number | null;
  delivered_at: number | null;
  updated_at: number;
  job_state: string | null;
}

async function ordersOf(env: Env, accountId: string): Promise<OrderLite[]> {
  const r = await env
    .CONSUMER_DB!.prepare(
      `SELECT o.id, o.public_number, o.piece_id, o.status, o.version, o.paid_at, o.cancelled_at, o.delivered_at, o.updated_at,
              (SELECT j.state FROM production_jobs j WHERE j.order_id = o.id ORDER BY j.seq DESC LIMIT 1) AS job_state
         FROM orders o WHERE o.account_id = ? ORDER BY o.created_at`,
    )
    .bind(accountId)
    .all<OrderLite>();
  return r.results ?? [];
}

function reprintDays(env: Env): number | null {
  const n = Number(env.REPRINT_WINDOW_DAYS);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Cancelled before production: nothing printed, the order can still go.
 *  needs_attention counts while its job never reached the supplier (the
 *  supplier refused the address at submit, so the job is held): S07's
 *  requestCancel cancels that case, and its ordered master is already copied. */
function cancellable(o: OrderLite): boolean {
  if (o.status === "awaiting_payment") return true;
  return (
    (o.status === "paid" || o.status === "in_hold" || o.status === "needs_attention") &&
    (o.job_state === null || o.job_state === "queued" || o.job_state === "held")
  );
}

export function orderEffect(env: Env, o: OrderLite): OrderEffect {
  const terminal = (TERMINAL_FOR_RETENTION as readonly string[]).includes(o.status);
  if (terminal) {
    const neverPaid = o.paid_at === null;
    const at = o.delivered_at ?? o.cancelled_at ?? o.updated_at;
    const days = reprintDays(env);
    return {
      order_ref: o.public_number,
      effect: "already_terminal",
      kept: neverPaid ? [] : KEPT,
      kept_until: neverPaid || days === null ? null : new Date((at + days * DAY) * 1000).toISOString().slice(0, 10),
    };
  }
  if (cancellable(o)) return { order_ref: o.public_number, effect: "cancel_and_refund", kept: o.paid_at === null ? [] : ["snapshot"], kept_until: null };
  return { order_ref: o.public_number, effect: "finish_then_delete", kept: KEPT, kept_until: null };
}

/** Expire the open session and read it back; true when the order may be
 *  cancelled, false when the session was paid (and has been claimed). */
async function closeUnpaid(env: Env, orderId: string, now: number): Promise<boolean> {
  const db = env.CONSUMER_DB!;
  const a = await db
    .prepare(`SELECT id, session_id, status FROM checkout_attempts WHERE order_id = ? AND status IN ('creating', 'open') LIMIT 1`)
    .bind(orderId)
    .first<{ id: string; session_id: string | null; status: string }>();
  if (!a) return true;
  if (!a.session_id) {
    // A session may exist at the provider without its id stored yet; the
    // step is retried by the daily job rather than guessed.
    throw new Error("attempt_creating");
  }
  const client = getPaymentClient(env);
  try {
    await client.expireSession(a.session_id);
  } catch (e) {
    if (!(e instanceof PaymentError && e.code === "invalid_request")) throw e;
  }
  const back = await client.retrieveSession(a.session_id);
  if (back.status === "complete") {
    await fulfilCheckout(env, db, back, "sweeper");
    return false;
  }
  if (back.status !== "expired") throw new Error("session_not_expired");
  await db.prepare(`UPDATE checkout_attempts SET status = 'expired', closed_at = ? WHERE id = ? AND status IN ('creating', 'open')`).bind(now, a.id).run();
  return true;
}

/** After closeUnpaid said the session can no longer be paid. */
async function cancelUnpaid(db: D1Database, orderId: string, reason: "account_deleted" | "piece_deleted", now: number): Promise<void> {
  const o = await db.prepare("SELECT version FROM orders WHERE id = ? AND status = 'awaiting_payment'").bind(orderId).first<{ version: number }>();
  if (!o) return;
  await db.batch(transitionStatements(db, { orderId, from: "awaiting_payment", to: "cancelled", version: o.version, actor: { kind: "customer" }, detail: { reason }, now }));
}

export const ordersDeletionParticipant: DeletionParticipant = {
  name: "orders",
  slot: "orders",
  async preview(env, accountId) {
    return (await ordersOf(env, accountId)).map((o) => orderEffect(env, o));
  },
  async immediate(env, { accountId, now }) {
    const db = env.CONSUMER_DB!;
    // Step 2 runs before the pieces step (3), which deletes masters/draft/.
    await secureOrderedMasters(env, { accountId });
    for (const o of await ordersOf(env, accountId)) {
      let cur = o;
      let closed = false;
      if (o.status === "awaiting_payment") {
        // False when the session was paid meanwhile and has been claimed.
        closed = await closeUnpaid(env, o.id, now);
        const fresh = (await ordersOf(env, accountId)).find((x) => x.id === o.id);
        if (!fresh) continue;
        cur = fresh;
      }
      if (cur.status === "awaiting_payment" && closed) {
        await cancelUnpaid(db, o.id, "account_deleted", now);
      } else if (cancellable(cur)) {
        // Paid but not yet in production (also an unpaid order whose session
        // completed and was claimed above): S07's REL-406 (#66) requestCancel
        // locks the job, cancels and refunds. A rerun of this step finds the
        // order no longer cancellable, or requestCancel finds its open
        // cancellation by order, so it never starts a second one.
        const out = await requestCancel(env, cur.id, "system", `deletion:${cur.id}`, "account_deleted", now);
        if (out.outcome === "cancelled" || out.outcome === "cancel_pending") {
          // cancel_pending: the supplier create is in flight; S07's cron settles it.
          logEvent("deletion_order_cancel", { order_id: cur.id, outcome: out.outcome }, "info");
        } else {
          // Refused (the job moved on meanwhile, a dispute) or no job to
          // cancel: keep the order and ask an operator, as before.
          const reason = out.outcome === "refused" ? out.reason : out.outcome;
          logEvent("deletion_order_cancel_pending", { alert: true, order_id: cur.id, reason }, "error");
        }
      }
    }
    // Grants this account holds over orders (status link, lookup) go now,
    // with the public certificate titles the owner typed (REL-508 #86). The
    // certificates themselves stay: they verify a sold print, not a person.
    await db.batch([db.prepare("DELETE FROM carts WHERE account_id = ?").bind(accountId), db.prepare("DELETE FROM order_grants WHERE account_id = ?").bind(accountId), clearTitlesStatement(db, accountId)]);
    return { deleted: [] };
  },
  async deferred(env, { now, reprintWindowDays, dryRun }) {
    const db = env.CONSUMER_DB!;
    const terminal = TERMINAL_FOR_RETENTION.map((s) => `'${s}'`).join(", ");
    const due = (
      await db
        .prepare(
          `SELECT o.id FROM orders o JOIN accounts a ON a.id = o.account_id
            WHERE a.deletion_state = 'pending_orders' AND o.contact_erased_at IS NULL AND o.status IN (${terminal})
              AND (o.paid_at IS NULL OR COALESCE(o.delivered_at, o.cancelled_at, o.updated_at) + ?1 <= ?2)
              AND (o.contact_erase_after IS NULL OR o.contact_erase_after <= ?2)
              AND ${NO_ACTIVE_JOB}
            ORDER BY o.updated_at, o.id LIMIT ?3`,
        )
        .bind(reprintWindowDays * DAY, now, DEFERRED_BATCH)
        .all<{ id: string }>()
    ).results ?? [];
    const masters = await dueOrderedMasters(env, now, reprintWindowDays);
    if (dryRun)
      return {
        deleted: [...due.map((o) => ({ kind: "order_contact" as const, id: o.id })), ...masters.map((m) => ({ kind: "r2_object" as const, id: m.object }))],
        released: [],
      };
    // One order that cannot be erased must not hold back the others.
    const failed = (order_id: string, reason: string) => logEvent("deletion_deferred_failed", { alert: true, order_id, reason }, "error");
    for (const o of due) {
      try {
        await db.batch(eraseContactStatements(db, o.id, now));
      } catch {
        failed(o.id, "contact");
      }
    }
    await eraseIssueText(env);
    const mastersGone: LedgerSubject[] = [];
    for (const m of masters) {
      try {
        // Refused while a REL-605 (#80) bucket lock still covers the object: tried again tomorrow.
        await deleteOrderedMaster(env, m.object);
        mastersGone.push({ kind: "r2_object", id: m.object });
      } catch {
        failed(m.id, "ordered_master");
      }
    }
    // Ledger rows come from the erasure itself, so an erasure whose ledger
    // write was lost is recorded by the next run (the ledger is UNIQUE).
    const deleted: LedgerSubject[] = (
      (
        await db
          .prepare(
            `SELECT o.id FROM orders o WHERE o.contact_erased_at IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM deletion_ledger l WHERE l.subject_kind = 'order_contact' AND l.subject_id = o.id)
              ORDER BY o.contact_erased_at, o.id LIMIT ?`,
          )
          .bind(DEFERRED_BATCH)
          .all<{ id: string }>()
      ).results ?? []
    ).map((o) => ({ kind: "order_contact", id: o.id }));
    // Unlink every pending account each run, not only those erased now, so
    // an unlink cut short is finished too.
    const released: string[] = [];
    const pending = (await db.prepare(`SELECT id FROM accounts WHERE deletion_state = 'pending_orders'`).all<{ id: string }>()).results ?? [];
    for (const { id } of pending) {
      const r = await unlinkErasedOrders(env, id);
      if (r.remaining === 0) released.push(id);
    }
    return { deleted: [...deleted, ...mastersGone], released };
  },
  async keepsAccount(env, accountId) {
    const r = await env.CONSUMER_DB!.prepare("SELECT 1 AS x FROM orders WHERE account_id = ? LIMIT 1").bind(accountId).first();
    return r !== null;
  },
  async blocksGuestPurge(env, accountId) {
    const r = await env.CONSUMER_DB!.prepare("SELECT 1 AS x FROM orders WHERE account_id = ? LIMIT 1").bind(accountId).first();
    return r !== null;
  },
};

/** What a buyer typed about a problem on the order page goes with the delivery
 *  contact. The row stays: the ops audit log points at it. */
export async function eraseIssueText(env: Env): Promise<void> {
  await env
    .CONSUMER_DB!.prepare(
      `UPDATE order_issues SET description = '[erased]'
        WHERE source = 'customer' AND description <> '[erased]'
          AND order_id IN (SELECT id FROM orders WHERE contact_erased_at IS NOT NULL)`,
    )
    .run();
}

// ------------------------------------------- ordered masters, after the window

/** Print files of paid orders that have no more use: the order is terminal and
 *  past the reprint window, and the person deleted the account or the piece.
 *  `object` is the order's folder when none of its pieces is left, else the
 *  file of one deleted piece (#89), unless another print of the order still
 *  needs the same file. The ledger says which are done. */
async function dueOrderedMasters(env: Env, now: number, reprintWindowDays: number): Promise<{ id: string; object: string }[]> {
  const terminal = TERMINAL_FOR_RETENTION.map((s) => `'${s}'`).join(", ");
  const r = await env
    .CONSUMER_DB!.prepare(
      `WITH gone AS (
         SELECT l.order_id, l.ordered_master_key AS file FROM order_lines l
          WHERE l.piece_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pieces p WHERE p.id = l.piece_id)),
       due AS (
         SELECT o.id AS order_id, 'masters/ordered/' || o.id || '/' AS object FROM orders o JOIN accounts a ON a.id = o.account_id
          WHERE a.deletion_state = 'pending_orders' OR a.id = '${UNLINKED_ACCOUNT}'
             OR (o.id IN (SELECT order_id FROM gone) AND NOT ${PIECE_LEFT})
         UNION
         SELECT g.order_id, g.file FROM gone g JOIN orders o ON o.id = g.order_id
          WHERE g.file IS NOT NULL AND ${PIECE_LEFT} AND NOT ${PIECE_LEFT.replace("WHERE", "WHERE l.ordered_master_key = g.file AND")})
       SELECT o.id, due.object FROM due JOIN orders o ON o.id = due.order_id
        WHERE o.paid_at IS NOT NULL AND o.status IN (${terminal})
          AND COALESCE(o.delivered_at, o.cancelled_at, o.updated_at) + ?1 <= ?2
          AND (o.contact_erase_after IS NULL OR o.contact_erase_after <= ?2)
          AND ${NO_ACTIVE_JOB}
          AND NOT EXISTS (SELECT 1 FROM deletion_ledger l WHERE l.subject_kind = 'r2_object' AND l.subject_id IN (due.object, 'masters/ordered/' || o.id || '/'))
        ORDER BY o.updated_at, o.id, due.object LIMIT ?3`,
    )
    .bind(reprintWindowDays * DAY, now, DEFERRED_BATCH)
    .all<{ id: string; object: string }>();
  return r.results ?? [];
}

/** `object`: one file, or an order's folder. */
async function deleteOrderedMaster(env: Env, object: string): Promise<void> {
  const bucket = env.CONSUMER_BUCKET;
  if (!bucket) throw new Error("bucket_unbound");
  if (!object.startsWith("masters/ordered/ord_")) throw new Error("not_an_ordered_master");
  const page = await bucket.list({ prefix: object }); // one file per print, a few per order
  if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key));
}

// ---------------------------------------------- one piece, before it goes

/** An unpaid order for a piece that is about to be deleted: its checkout is
 *  expired at the provider and read back, then the order is cancelled. When
 *  the buyer paid meanwhile the payment is claimed and the piece must stay
 *  for now. Throws when the provider cannot be asked or the state is not
 *  known yet: the caller keeps the piece. */
export async function closePieceCheckouts(env: Env, pieceId: string, now = Math.floor(Date.now() / 1000)): Promise<"clear" | "payment_in_progress"> {
  const db = env.CONSUMER_DB!;
  const open = (await db.prepare("SELECT id FROM orders WHERE id IN (SELECT order_id FROM order_lines WHERE piece_id = ?) AND status = 'awaiting_payment'").bind(pieceId).all<{ id: string }>()).results ?? [];
  let paid = false;
  for (const { id } of open) {
    if (!(await closeUnpaid(env, id, now))) paid = true;
    else await cancelUnpaid(db, id, "piece_deleted", now);
  }
  return paid ? "payment_in_progress" : "clear";
}

/** What paid orders keep of a piece, or null when they keep nothing.
 *  `kept_until` is null while an order is not finished or no window is set. */
export async function keptForPiece(env: Env, accountId: string, pieceId: string): Promise<{ kept: string[]; kept_until: string | null } | null> {
  const withPiece = new Set(((await env.CONSUMER_DB!.prepare("SELECT DISTINCT order_id FROM order_lines WHERE piece_id = ?").bind(pieceId).all<{ order_id: string }>()).results ?? []).map((l) => l.order_id));
  const orders = (await ordersOf(env, accountId)).filter((o) => withPiece.has(o.id) && o.paid_at !== null);
  if (!orders.length) return null;
  const until = orders.map((o) => orderEffect(env, o).kept_until);
  return { kept: ["snapshot", "ordered_master"], kept_until: until.includes(null) ? null : (until as string[]).sort().at(-1)! };
}

/** What deleting a piece does to its orders, for the piece page (REL-306 #52). */
export async function orderEffectOfPiece(env: Env, accountId: string, pieceId: string): Promise<{ unpaid_checkout: boolean; kept: string[] | null; kept_until: string | null }> {
  const unpaid = await env.CONSUMER_DB!.prepare("SELECT 1 AS x FROM orders WHERE id IN (SELECT order_id FROM order_lines WHERE piece_id = ?) AND account_id = ? AND status = 'awaiting_payment' LIMIT 1").bind(pieceId, accountId).first();
  const k = await keptForPiece(env, accountId, pieceId);
  return { unpaid_checkout: unpaid !== null, kept: k?.kept ?? null, kept_until: k?.kept_until ?? null };
}

// ------------------------------------------------------ master safety

// Orders paid but not yet submitted read their print master from
// masters/draft/{piece}/ until S07's hold ends and stepMasterCopy copies it
// to masters/ordered/{order}/. Deleting the piece first (account deletion,
// DELETE /v1/pieces/:id, S04's disconnect with "delete") would leave a paid
// order with nothing to print. Call this before any piece deletion. It runs
// S07's own idempotent, hash-checked copy step early. On a missing or
// mismatched draft, S07's step moves the order to needs_attention and alerts,
// so the outcome is never a silent loss.
// Returns the orders that are still not secured (the caller defers those pieces).
export async function secureOrderedMasters(env: Env, by: { accountId?: string; pieceId?: string }): Promise<{ secured: string[]; unsecured: string[] }> {
  const db = env.CONSUMER_DB!;
  const where = by.pieceId ? "o.id IN (SELECT order_id FROM order_lines WHERE piece_id = ?)" : "o.account_id = ?";
  const rows = await db
    .prepare(
      `SELECT o.id AS order_id, j.id AS job_id
         FROM orders o
         JOIN production_jobs j ON j.order_id = o.id
         LEFT JOIN job_fulfilment f ON f.job_id = j.id
        WHERE ${where} AND o.status IN ('paid', 'in_hold', 'disputed') AND f.master_copied_at IS NULL`,
    )
    .bind(by.pieceId ?? by.accountId)
    .all<{ order_id: string; job_id: string }>();
  const secured: string[] = [];
  const unsecured: string[] = [];
  for (const r of rows.results ?? []) {
    const out = (await stepMasterCopy(env, { order_id: r.order_id, job_id: r.job_id })) as { key?: string };
    (out && typeof out.key === "string" ? secured : unsecured).push(r.order_id);
  }
  return { secured, unsecured };
}

// --------------------------------------------------------------- export

const SNAPSHOT_FIELDS = [
  "product_title", "size_label", "region", "currency", "item_minor", "shipping_minor", "shipping_method",
  "tax_behavior", "total_minor", "delivery_days_min", "delivery_days_max", "proof_id", "proof_version",
  "master_sha256", "master_width_px", "master_height_px", "master_format", "terms_version",
  "contact_email", "amount_paid_minor", "tax_included_minor", "created_at",
] as const;

export const ordersExportSection: ExportSection = {
  name: "orders",
  async collect(env, { accountId }) {
    const db = env.CONSUMER_DB!;
    const orders = (
      await db
        .prepare("SELECT id, public_number, status, created_at, paid_at, shipped_at, delivered_at, cancelled_at FROM orders WHERE account_id = ? ORDER BY created_at")
        .bind(accountId)
        .all<Record<string, unknown> & { id: string; public_number: string }>()
    ).results ?? [];
    const rows: unknown[] = [];
    for (const o of orders) {
      const snap = await db.prepare("SELECT * FROM order_snapshots WHERE order_id = ?").bind(o.id).first<Record<string, unknown>>();
      const events = await db
        .prepare("SELECT kind, from_status, to_status, created_at FROM order_events WHERE order_id = ? ORDER BY seq")
        .bind(o.id)
        .all();
      const refunds = await db.prepare("SELECT amount_minor, currency, reason, state, created_at FROM refunds WHERE order_id = ? ORDER BY created_at").bind(o.id).all();
      const ship = await db
        .prepare(
          `SELECT s.carrier, s.tracking_number, s.tracking_url, s.shipped_at, s.delivered_at
             FROM shipments s JOIN production_jobs j ON j.id = s.job_id WHERE j.order_id = ? ORDER BY s.created_at DESC LIMIT 1`,
        )
        .bind(o.id)
        .first();
      let address: unknown = null;
      try {
        address = snap?.ship_to_json ? JSON.parse(String(snap.ship_to_json)) : null;
      } catch {
        address = null;
      }
      const snapshot: Record<string, unknown> = {};
      for (const k of SNAPSHOT_FIELDS) if (snap && k in snap) snapshot[k] = snap[k];
      rows.push({
        ref: o.public_number,
        status: o.status,
        created_at: o.created_at,
        paid_at: o.paid_at,
        shipped_at: o.shipped_at,
        delivered_at: o.delivered_at,
        cancelled_at: o.cancelled_at,
        snapshot,
        lines: (await orderLines(db, o.id)).map((l) => ({ title: l.product_title, size_label: l.size_label, quantity: l.quantity, unit_amount_minor: l.unit_amount_minor, proof_id: l.proof_id })),
        events: events.results ?? [],
        refunds: refunds.results ?? [],
        tracking: ship ?? null,
        address,
      });
    }
    return rows;
  },
};
