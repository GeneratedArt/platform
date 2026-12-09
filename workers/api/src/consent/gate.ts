// requireConsent(...purposes) (REL-302 #44).
//
// Mount after requireConsumer. Answers 403 {error:'consent_required',
// purpose} when the latest event for any listed purpose is missing,
// withdrawn, or under a policy version marked requires_reconsent.
//
//   POST /v1/pieces                         requireConsent('make_artwork', 'keep_recipe')   (REL-305 #46)
//   proof / quote / order creation          requireConsent('print_and_send_to_printer')     (REL-308, 402, 403)
//   POST /v1/connect/:provider/token        requireConsent('make_artwork')                  (REL-203 #70)
import type { MiddlewareHandler } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import type { Purpose } from "./texts";
import { checkConsents } from "./service";

export function requireConsent(...purposes: Purpose[]): MiddlewareHandler<{ Bindings: Env; Variables: AuthVariables }> {
  return async (c, next) => {
    const consumer = c.get("consumer");
    if (!consumer || !c.env.CONSUMER_DB) return c.json({ error: "unauthenticated" }, 401);
    const r = await checkConsents(c.env.CONSUMER_DB, consumer.accountId, purposes);
    if (!r.ok) return c.json({ error: "consent_required", purpose: r.purpose }, 403);
    await next();
  };
}
