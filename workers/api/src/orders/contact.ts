// REL-309 (#77) × REL-400 (#58): erase an order's delivery contact in place
// and unlink a deleted account from the orders that must be kept.
//
// The deletion flow is S06's (src/account/*). This file is S07's interface
// to the order tables; migration 0047 holds the guards:
//   - only a terminal order (delivered, cancelled, refunded) can be erased;
//   - the snapshot's and every address revision's ship_to_json become
//     exactly {"erased":1,"country":<same country>}, contact_email NULL, and
//     no other snapshot column changes (amounts, tax, print spec, master
//     sha256, terms and payment facts stay as recorded);
//   - contact_erased_at is set once and never cleared;
//   - account_id only moves to the reserved account UNLINKED_ACCOUNT (no
//     identity, session or email; never deleted; places no order), and only
//     after the contact is erased. orders.account_id stays NOT NULL: a
//     nullable column needs a rebuild of `orders` that SQLite's deferred
//     foreign-key check refuses once child rows exist (0047 header).
//
// Policy that is not decided here:
//   - WHEN to erase: the caller applies REPRINT_WINDOW_DAYS (owner) and any
//     REL-605 (#80) object lock; orders.contact_erase_after is for its use.
//   - WHICH fields the tax record keeps: ERASED_RETAINS is ["country"] until
//     counsel answers REL-004c (#27). Changing it needs a new migration,
//     because the guard pins the tombstone's exact shape.
// Nothing here writes the deletion ledger; the caller does, as for every
// other subject.

import type { Env } from "../types";
import { TERMINAL_FOR_RETENTION, type OrderStatus } from "./state";

export const ERASED_RETAINS = ["country"] as const;
export const UNLINKED_ACCOUNT = "acc_unlinked";

const TOMBSTONE = `json_object('erased', 1, 'country', json_extract(ship_to_json, '$.country'))`;

/** True for a ship_to_json that has been erased. */
export function isErasedShipTo(json: string | null | undefined): boolean {
  if (!json) return false;
  try {
    return (JSON.parse(json) as { erased?: unknown }).erased === 1;
  } catch {
    return false;
  }
}

/** The statements that erase one order's contact. Idempotent: an erased
 *  order matches no row. Run them in one batch. */
export function eraseContactStatements(db: D1Database, orderId: string, now: number): D1PreparedStatement[] {
  return [
    db.prepare(`UPDATE order_snapshots SET ship_to_json = ${TOMBSTONE}, contact_email = NULL WHERE order_id = ? AND json_extract(ship_to_json, '$.erased') IS NULL`).bind(orderId),
    db.prepare(`UPDATE order_addresses SET ship_to_json = ${TOMBSTONE} WHERE order_id = ? AND json_extract(ship_to_json, '$.erased') IS NULL`).bind(orderId),
    // The quote's copy of the address (quotes.ship_to_json is nullable and unguarded).
    db.prepare(`UPDATE quotes SET ship_to_json = NULL WHERE id = (SELECT quote_id FROM orders WHERE id = ?) AND ship_to_json IS NOT NULL`).bind(orderId),
    db.prepare(`UPDATE orders SET contact_erased_at = ? WHERE id = ? AND contact_erased_at IS NULL`).bind(now, orderId),
  ];
}

export type EraseOutcome = "erased" | "already_erased" | "not_terminal" | "not_found";

/** Erase one order's delivery contact now, if the order is terminal. */
export async function eraseOrderContact(env: Env, orderId: string, now: number): Promise<EraseOutcome> {
  const db = env.CONSUMER_DB!;
  const o = await db.prepare(`SELECT status, contact_erased_at FROM orders WHERE id = ?`).bind(orderId).first<{ status: OrderStatus; contact_erased_at: number | null }>();
  if (!o) return "not_found";
  if (o.contact_erased_at !== null) return "already_erased";
  if (!(TERMINAL_FOR_RETENTION as readonly string[]).includes(o.status)) return "not_terminal";
  await db.batch(eraseContactStatements(db, orderId, now));
  return "erased";
}

/** Unlink a deleted account from its erased orders: each order, then the
 *  quote it was priced from, moves to UNLINKED_ACCOUNT. Orders whose contact
 *  is not erased yet stay linked (and keep the account row, as today). Once
 *  `remaining` is 0 the account row can be deleted; its other quotes go with
 *  it (ON DELETE CASCADE). Idempotent. */
export async function unlinkErasedOrders(env: Env, accountId: string): Promise<{ unlinked: number; remaining: number }> {
  const db = env.CONSUMER_DB!;
  if (accountId === UNLINKED_ACCOUNT) return { unlinked: 0, remaining: 0 };
  const [, o] = await db.batch([
    // The reserved row exists from the first unlink on (migration 0047 guards it).
    db.prepare(`INSERT OR IGNORE INTO accounts (id, kind, created_at, updated_at) VALUES (?, 'member', 0, 0)`).bind(UNLINKED_ACCOUNT),
    db.prepare(`UPDATE orders SET account_id = ? WHERE account_id = ? AND contact_erased_at IS NOT NULL`).bind(UNLINKED_ACCOUNT, accountId),
    db.prepare(`UPDATE quotes SET account_id = ? WHERE account_id = ? AND id IN (SELECT quote_id FROM orders WHERE account_id = ?)`).bind(UNLINKED_ACCOUNT, accountId, UNLINKED_ACCOUNT),
  ]);
  const left = await db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE account_id = ?`).bind(accountId).first<{ n: number }>();
  return { unlinked: o.meta?.changes ?? 0, remaining: left?.n ?? 0 };
}
