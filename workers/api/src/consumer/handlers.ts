// GET /v1/session and DELETE /v1/session (REL-101 #32).

import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { clearConsumerCookie, revokeSession } from "./session";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export async function getSessionHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  c.header("Cache-Control", "no-store");
  const email = await c.env
    .CONSUMER_DB!.prepare("SELECT 1 AS x FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL LIMIT 1")
    .bind(consumer.accountId)
    .first();
  return c.json({
    account: { id: consumer.accountId, kind: consumer.kind },
    session: { expires_at: consumer.expiresAt },
    has_email: !!email,
  });
}

export async function deleteSessionHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  await revokeSession(c.env, consumer.sessionHash);
  clearConsumerCookie(c);
  c.header("Cache-Control", "no-store");
  return c.body(null, 204);
}
