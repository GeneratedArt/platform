// Opaque consumer sessions (REL-101 #32).
//
// The browser holds a 32-byte random token in the host-only cookie
// `__Host-ga_c`; D1 holds only SHA-256(token) as hex. Used by REL-102 (#42)
// to create guest sessions and by REL-103 (#43) to rotate a session at
// guest upgrade and sign-in.

import type { Context } from "hono";
import type { Env } from "../types";
import {
  insertAccountStmt,
  insertSessionStmt,
  revokeSessionStmt,
  revokeAllSessionsStmt,
  type AccountKind,
} from "../db/consumer";
import { clearConsumerCookie, setConsumerCookie } from "../lib/cookies";

export const DEFAULT_SESSION_TTL_S = 30 * 24 * 60 * 60;
// `last_seen_at` / `expires_at` are written at most once per hour per session.
export const SESSION_TOUCH_INTERVAL_S = 60 * 60;

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomId(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

// 32 random bytes → 43 base64url characters.
export function newSessionToken(): string {
  return randomId(32);
}

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export function isWellFormedToken(token: string | undefined | null): token is string {
  return typeof token === "string" && TOKEN_RE.test(token);
}

export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function parseTtl(raw: string | undefined): number {
  if (!raw) return DEFAULT_SESSION_TTL_S;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_SESSION_TTL_S;
}

export function sessionTtl(env: Env, kind: AccountKind): number {
  return kind === "member"
    ? parseTtl(env.CONSUMER_SESSION_TTL_MEMBER_S)
    : parseTtl(env.CONSUMER_SESSION_TTL_GUEST_S);
}

export interface CreatedSession {
  token: string;
  idHash: string;
  expiresAt: number;
  ttl: number;
}

export async function prepareSession(env: Env, kind: AccountKind, now = nowSeconds()): Promise<CreatedSession> {
  const token = newSessionToken();
  const idHash = await hashSessionToken(token);
  const ttl = sessionTtl(env, kind);
  return { token, idHash, expiresAt: now + ttl, ttl };
}

function consumerDb(env: Env): D1Database {
  if (!env.CONSUMER_DB) throw new Error("consumer_unconfigured");
  return env.CONSUMER_DB;
}

// Creates a session row for an existing account. The caller sets the
// cookie with `setConsumerCookie(c, created.token, created.ttl)`.
export async function createSession(
  env: Env,
  accountId: string,
  kind: AccountKind,
  now = nowSeconds(),
): Promise<CreatedSession> {
  const db = consumerDb(env);
  const created = await prepareSession(env, kind, now);
  await insertSessionStmt(db, created.idHash, accountId, now, created.expiresAt).run();
  return created;
}

// Creates a fresh account and its first session in one batch. Never writes
// to the maker database, so no token grant can follow from it.
export async function createAccountWithSession(
  env: Env,
  kind: AccountKind,
  now = nowSeconds(),
): Promise<{ accountId: string; session: CreatedSession }> {
  const db = consumerDb(env);
  const accountId = randomId(16);
  const session = await prepareSession(env, kind, now);
  await db.batch([
    insertAccountStmt(db, accountId, kind, now),
    insertSessionStmt(db, session.idHash, accountId, now, session.expiresAt),
  ]);
  return { accountId, session };
}

// Revokes the old session and issues a new one for `accountId` in one
// batch (guest upgrade, sign-in, privilege change).
export async function rotateSession(
  env: Env,
  oldIdHash: string | null,
  accountId: string,
  kind: AccountKind,
  extra: D1PreparedStatement[] = [],
  now = nowSeconds(),
): Promise<CreatedSession> {
  const db = consumerDb(env);
  const session = await prepareSession(env, kind, now);
  const stmts: D1PreparedStatement[] = [...extra];
  if (oldIdHash) stmts.push(revokeSessionStmt(db, oldIdHash, now));
  stmts.push(insertSessionStmt(db, session.idHash, accountId, now, session.expiresAt));
  await db.batch(stmts);
  return session;
}

export async function revokeSession(env: Env, idHash: string, now = nowSeconds()): Promise<void> {
  await revokeSessionStmt(consumerDb(env), idHash, now).run();
}

export async function revokeAllSessions(env: Env, accountId: string, now = nowSeconds()): Promise<void> {
  await revokeAllSessionsStmt(consumerDb(env), accountId, now).run();
}

export function issueSessionCookie(c: Context, session: CreatedSession): void {
  setConsumerCookie(c, session.token, session.ttl);
}

export { clearConsumerCookie };
