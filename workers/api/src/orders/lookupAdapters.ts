// REL-105 (#78): the real order seams for order lookup, over the REL-400
// (#58) orders table and the REL-405 (#65) order grants. Registered from
// src/index.ts; tests may register fixtures over them.
//
// Uniformity: findByNumber runs exactly one indexed read for every input,
// whether or not the number is well formed or exists, so a non-match does
// the same database work as a match.
import type { Env } from "../types";
import { normaliseAddress } from "../mail";
import { attachOrderGrant } from "./links";
import type { OrderDirectory, OrderGrantIssuer } from "./seams";

// REL-400 issues "GA-" + 10 Crockford base32 characters (src/db/orders.ts
// newPublicNumber). normaliseOrderNumber strips spaces and dashes and
// upper-cases, so "ga-7k2q…" arrives as "GA7K2Q…". Crockford decoding
// also reads O as 0 and I or L as 1, the letters people mistype.
const CROCKFORD_BODY = /^[0-9A-HJKMNP-TV-Z]{10}$/;

/** The stored public_number for a normalised lookup input, or null. */
export function canonicalPublicNumber(normalised: string): string | null {
  if (!normalised.startsWith("GA")) return null;
  const body = normalised.slice(2).replace(/O/g, "0").replace(/[IL]/g, "1");
  return CROCKFORD_BODY.test(body) ? `GA-${body}` : null;
}

// A value no order can carry: keeps the one read for malformed numbers.
const NO_ORDER = "\u0000none";

// Orders that exist for the buyer: anything the payment has reached. An
// order still awaiting payment has no receipt and is not looked up.
const LOOKUP_STATUSES_SQL = "o.status <> 'awaiting_payment'";

export const orderDirectory: OrderDirectory = {
  async findByNumber(env: Env, orderNumber: string) {
    const db = env.CONSUMER_DB;
    if (!db) return null;
    const row = await db
      .prepare(
        `SELECT o.id AS order_id, s.contact_email AS contact_email
           FROM orders o JOIN order_snapshots s ON s.order_id = o.id
          WHERE o.public_number = ? AND ${LOOKUP_STATUSES_SQL}`,
      )
      .bind(canonicalPublicNumber(orderNumber) ?? NO_ORDER)
      .first<{ order_id: string; contact_email: string | null }>();
    const emailNorm = row?.contact_email ? normaliseAddress(row.contact_email) : null;
    return row && emailNorm ? { orderId: row.order_id, emailNorm } : null;
  },
};

export const orderGrantIssuer: OrderGrantIssuer = {
  async attach(env: Env, g) {
    // Same row as the status-link grant; lifetime from ORDER_LINK_TTL_DAYS.
    await attachOrderGrant(env, { accountId: g.accountId, orderId: g.orderId, source: "lookup", now: g.now });
  },
};
