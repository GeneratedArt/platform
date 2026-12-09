// fulfilCheckout seam (REL-404 #60). The paid claim runs from three places:
// the payment webhook, the return-page refresh and the sweeper (#64). This
// file holds the signature; #60 provides the body. Until then a complete,
// paid session is reported as `deferred` and the return page shows
// `pending`, which is what the #59 issue asks for before #60 ships.

import type { Env } from "../types";
import type { CheckoutSession } from "../payments/types";

export type ClaimOutcome = "claimed" | "duplicate" | "unfulfillable" | "deferred" | "ignored";
export type ClaimSource = "webhook" | "return_refresh" | "resume" | "sweeper";

export async function fulfilCheckout(
  _env: Env,
  _db: D1Database,
  _session: CheckoutSession,
  _source: ClaimSource,
): Promise<{ outcome: ClaimOutcome; orderId: string | null }> {
  return { outcome: "deferred", orderId: _session.clientReferenceId };
}
