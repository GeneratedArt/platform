// GET /v1/session and DELETE /v1/session (REL-101 #32).

import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { clearConsumerCookie, revokeSession } from "./session";
import { linkedWallet } from "../auth/walletLink";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export async function getSessionHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  c.header("Cache-Control", "no-store");
  const email = await c.env
    .CONSUMER_DB!.prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL ORDER BY created_at LIMIT 1")
    .bind(consumer.accountId)
    .first<{ subject: string }>();
  return c.json({
    account: { id: consumer.accountId, kind: consumer.kind },
    session: { expires_at: consumer.expiresAt },
    has_email: !!email,
    // Members only, for the signed-in header and /account/ (S03 contract).
    // Never logged; the response is no-store.
    ...(consumer.kind === "member" && email ? { email: email.subject } : {}),
    // REL-108 (#91): masked only; present while WALLET_LINK_ENABLED=1.
    ...(consumer.kind === "member" && c.env.WALLET_LINK_ENABLED === "1" ? { wallet: await linkedWallet(c.env, consumer.accountId) } : {}),
  });
}

export async function deleteSessionHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  await revokeSession(c.env, consumer.sessionHash);
  clearConsumerCookie(c);
  c.header("Cache-Control", "no-store");
  return c.body(null, 204);
}
