// The two checkout events (#59, #60, #41): `checkout_started` and
// `payment_result`. Closed values only, never an order, account or attempt id.
//
//   checkout_started   once per order, when its first payment page is open
//   payment_result     paid, unfulfillable: once, by the claim that wrote it
//                      expired: once, by the update that closed the attempt
//                      pending, declined, abandoned: at most once a day for an
//                      attempt, when the return page reads it from the provider

import type { Env } from "../types";
import { emit } from "../analytics/emit";

export async function checkoutStarted(env: Env, db: D1Database, variantId: string, currency: string): Promise<void> {
  const v = await db.prepare(`SELECT sku FROM variants WHERE id = ?`).bind(variantId).first<{ sku: string }>();
  if (v) emit(env, "checkout_started", { sku: v.sku.replace(/-/g, "_"), currency });
}

export function paymentResult(env: Env, result: "paid" | "unfulfillable" | "expired"): void {
  emit(env, "payment_result", { result });
}

const seenKey = (attemptId: string, result: string) => `payment_result:${attemptId}:${result}`;

/** The return page asks every few seconds and can be reloaded: count each answer once. */
export async function readResult(env: Env, attemptId: string, result: "pending" | "declined" | "abandoned"): Promise<void> {
  const key = seenKey(attemptId, result);
  try {
    if (await env.RATE_LIMIT.get(key)) return;
    await env.RATE_LIMIT.put(key, "1", { expirationTtl: 86400 });
  } catch {
    return; // without the marker a page left open would count again and again
  }
  emit(env, "payment_result", { result });
}
