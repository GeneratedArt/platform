// REL-108 (#91): link a wallet to a consumer member account, as an
// association only.
//
//   POST   /v1/account/wallet/nonce   single-use nonce bound to this session
//   POST   /v1/account/wallet/link    {message, signature}: EIP-4361 / SIWE
//   DELETE /v1/account/wallet         remove it (code verified in the last 10 min)
//
// All three answer 404 unless WALLET_LINK_ENABLED = "1". The owner has not
// yet said what a linked wallet is for (#91), and the flag stays unset
// until they do.
//
// Isolation (REL-101 #32): this file never touches the maker database. No
// users row, no token_ledger grant, no maker session or cookie. It does not
// call upsertUserByAddress or the signup grant in auth/siwe.ts. A linked
// wallet gives the consumer session no maker scope.
//
// Personal data: the full address is the identities.subject, readable
// only by its member (GET /v1/session, export). It is never logged; log
// lines carry codes only. Account deletion (REL-309 #77) removes it with
// the other identities at step 6, and the export (REL-310 #94) lists it.

import type { Context } from "hono";
import { SiweMessage } from "siwe";
import type { Env } from "../types";
import type { AuthVariables } from "./middleware";
import { checkSiweBinding } from "./siwe";
import { hashSessionToken, nowSeconds, randomId } from "../consumer/session";
import { readStrictJson, strictError } from "../consumer/body";
import { checkRateLimit } from "../lib/rateLimit";
import { logEvent } from "../lib/log";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const WALLET_LINK_STATEMENT = "Link this wallet to your GeneratedArt account";
export const WALLET_NONCE_TTL_S = 300;
const REAUTH_WINDOW_S = 600;

const enabled = (env: Env) => env.WALLET_LINK_ENABLED === "1";
const notFound = (c: Ctx) => c.json({ error: "not_found" }, 404);

/** 0x1234…abcd: what the member sees in lists; never the full address in a log. */
export function maskAddress(addr: string): string {
  const a = addr.toLowerCase();
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/** Chain the link message must name; default Ethereum mainnet (1). */
function expectedChainId(env: Env): number {
  const n = Number(env.WALLET_LINK_CHAIN_ID ?? "1");
  return Number.isInteger(n) && n > 0 ? n : 1;
}

async function limited(c: Ctx, scope: string, limit: number): Promise<Response | null> {
  if (!c.env.RATE_LIMIT) return null;
  const consumer = c.get("consumer")!;
  const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `wallet_link:${scope}:${consumer.sessionHash}`, limit, windowSeconds: 3600 });
  return rl.ok ? null : c.json({ error: "rate_limited" }, 429);
}

export async function walletNonceHandler(c: Ctx) {
  if (!enabled(c.env)) return notFound(c);
  const consumer = c.get("consumer")!;
  if (consumer.kind !== "member") return c.json({ error: "member_required" }, 403);
  const rl = await limited(c, "nonce", 10);
  if (rl) return rl;
  // SIWE nonces are alphanumeric and at least 8 characters; 32 hex characters here.
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const now = nowSeconds();
  const db = c.env.CONSUMER_DB!;
  await db.batch([
    db.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT INTO auth_challenges (id_hash, kind, session_id_hash, user_handle, expires_at) VALUES (?, 'wallet_link', ?, NULL, ?)")
      .bind(await hashSessionToken(nonce), consumer.sessionHash, now + WALLET_NONCE_TTL_S),
  ]);
  c.header("Cache-Control", "no-store");
  return c.json({ nonce, statement: WALLET_LINK_STATEMENT, chain_id: expectedChainId(c.env), expires_at: now + WALLET_NONCE_TTL_S });
}

export async function walletLinkHandler(c: Ctx) {
  if (!enabled(c.env)) return notFound(c);
  const consumer = c.get("consumer")!;
  if (consumer.kind !== "member") return c.json({ error: "member_required" }, 403);
  const rl = await limited(c, "link", 10);
  if (rl) return rl;
  const body = await readStrictJson(c, ["message", "signature"]);
  if (!body.ok) return strictError(c, body);
  const { message, signature } = body.data as { message?: unknown; signature?: unknown };
  if (typeof message !== "string" || typeof signature !== "string" || message.length > 4096 || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    return c.json({ error: "invalid_message" }, 400);
  }

  let siwe: SiweMessage;
  try {
    siwe = new SiweMessage(message);
  } catch {
    return c.json({ error: "invalid_message" }, 400);
  }
  // The exact statement, one of this deployment's domains, its URI on the
  // same authority, and the configured chain: a message signed for maker
  // sign-in, for another site or for another chain is not a link.
  if (
    siwe.statement !== WALLET_LINK_STATEMENT ||
    checkSiweBinding(c.env.ALLOWED_ORIGINS ?? "", { domain: siwe.domain, uri: siwe.uri }) !== "ok" ||
    Number(siwe.chainId) !== expectedChainId(c.env)
  ) {
    return c.json({ error: "invalid_message" }, 400);
  }

  // Single use and bound to this session: the row goes whatever happens next.
  const now = nowSeconds();
  const db = c.env.CONSUMER_DB!;
  const consumed = await db
    .prepare("DELETE FROM auth_challenges WHERE id_hash = ? AND kind = 'wallet_link' AND session_id_hash = ? AND expires_at > ? RETURNING id_hash")
    .bind(await hashSessionToken(siwe.nonce), consumer.sessionHash, now)
    .first<{ id_hash: string }>();
  if (!consumed) return c.json({ error: "nonce_expired" }, 400);

  let ok = false;
  try {
    ok = (await siwe.verify({ signature, nonce: siwe.nonce, time: new Date(now * 1000).toISOString() })).success;
  } catch {
    ok = false;
  }
  if (!ok) {
    logEvent("wallet_link", { outcome: "bad_signature" });
    return c.json({ error: "bad_signature" }, 401);
  }

  const address = siwe.address.toLowerCase();
  const holder = await db.prepare("SELECT account_id FROM identities WHERE type = 'wallet' AND subject = ?").bind(address).first<{ account_id: string }>();
  if (holder && holder.account_id !== consumer.accountId) {
    logEvent("wallet_link", { outcome: "linked_elsewhere" });
    return c.json({ error: "wallet_linked_elsewhere" }, 409);
  }
  const mine = await db.prepare("SELECT subject FROM identities WHERE type = 'wallet' AND account_id = ?").bind(consumer.accountId).first<{ subject: string }>();
  if (mine) return c.json({ error: "wallet_already_linked" }, 409);
  try {
    await db
      .prepare("INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (?, ?, 'wallet', ?, ?, ?)")
      .bind(`idn_${randomId(12)}`, consumer.accountId, address, now, now)
      .run();
  } catch {
    // A concurrent link won one of the two unique indexes.
    return c.json({ error: "wallet_already_linked" }, 409);
  }
  logEvent("wallet_link", { outcome: "linked" });
  c.header("Cache-Control", "no-store");
  return c.json({ address_masked: maskAddress(address), linked_at: now });
}

export async function walletUnlinkHandler(c: Ctx) {
  if (!enabled(c.env)) return notFound(c);
  const consumer = c.get("consumer")!;
  if (consumer.kind !== "member") return c.json({ error: "member_required" }, 403);
  const db = c.env.CONSUMER_DB!;
  const s = await db.prepare("SELECT reauth_at FROM sessions WHERE id_hash = ?").bind(consumer.sessionHash).first<{ reauth_at: number | null }>();
  if (!s?.reauth_at || s.reauth_at < nowSeconds() - REAUTH_WINDOW_S) return c.json({ error: "reauth_required" }, 403);
  const r = await db.prepare("DELETE FROM identities WHERE account_id = ? AND type = 'wallet' RETURNING id").bind(consumer.accountId).first<{ id: string }>();
  if (!r) return c.json({ error: "no_wallet" }, 404);
  logEvent("wallet_link", { outcome: "removed" });
  c.header("Cache-Control", "no-store");
  return c.body(null, 204);
}

/** For GET /v1/session: the member's linked wallet, masked, or null. */
export async function linkedWallet(env: Env, accountId: string): Promise<{ address_masked: string; linked_at: number } | null> {
  if (!enabled(env)) return null;
  const r = await env.CONSUMER_DB!.prepare("SELECT subject, created_at FROM identities WHERE account_id = ? AND type = 'wallet'").bind(accountId).first<{ subject: string; created_at: number }>();
  return r ? { address_masked: maskAddress(r.subject), linked_at: r.created_at } : null;
}
