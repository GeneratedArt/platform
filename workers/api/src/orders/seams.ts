import type { Env } from "../types";
// Seams between order lookup (REL-105 #78) and the order system that
// REL-400 (#58), REL-403 (#59) and REL-405 (#65) are building. Lookup
// owns the code exchange; it does not own orders or grants. Each owner
// registers an implementation at module load; until both are registered
// the lookup routes answer 503 order_lookup_unavailable (or 404 when the
// flag is off), and tests register fixtures.

export interface OrderDirectory {
  /** The order with this normalised number, with its normalised buyer
   *  email, or null. Called on every start, match or not. */
  findByNumber(env: Env, orderNumber: string): Promise<{ orderId: string; emailNorm: string } | null>;
}

export interface OrderGrantIssuer {
  /** Attach an order-scoped grant (source 'lookup') to this consumer
   *  account's session. Same grant as the REL-405 status link. */
  attach(env: Env, grant: { accountId: string; orderId: string; source: "lookup"; now: number }): Promise<void>;
}

let directory: OrderDirectory | null = null;
let grants: OrderGrantIssuer | null = null;

export function registerOrderDirectory(d: OrderDirectory): void {
  directory = d;
}
export function registerOrderGrantIssuer(g: OrderGrantIssuer): void {
  grants = g;
}
export function orderSeams(): { directory: OrderDirectory; grants: OrderGrantIssuer } | null {
  return directory && grants ? { directory, grants } : null;
}
