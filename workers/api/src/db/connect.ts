// REL-203 (#70): connect_attempts and connect_invites.
//
// Every status change is one conditional UPDATE ... WHERE id = ? AND status = ?,
// and callers require changes = 1 (same guarded single-statement pattern as
// db/tokens.ts). No code, verifier or token is ever passed to this module.

export type AttemptStatus = "started" | "returned" | "exchanging" | "granted" | "denied" | "error" | "expired" | "revoked";
export type ReturnTo = "make" | "connections";

export interface AttemptRow {
  id: string;
  account_id: string;
  session_id_hash: string;
  provider: string;
  state_hash: string;
  status: AttemptStatus;
  return_to: ReturnTo;
  scopes_requested: string;
  scopes_granted: string | null;
  error_code: string | null;
  consent_event_id: string;
  created_at: number;
  expires_at: number;
  returned_at: number | null;
  granted_at: number | null;
  token_expires_at: number | null;
  revoked_at: number | null;
  revoke_reason: string | null;
}

/** Allowed transitions (the issue's data contract). */
export const TRANSITIONS: Record<AttemptStatus, AttemptStatus[]> = {
  started: ["returned", "denied", "error", "expired"],
  returned: ["exchanging", "expired", "error"],
  exchanging: ["granted", "error"],
  granted: ["revoked"],
  denied: [],
  error: [],
  expired: [],
  revoked: [],
};

export interface NewAttempt {
  id: string;
  account_id: string;
  session_id_hash: string;
  provider: string;
  state_hash: string;
  return_to: ReturnTo;
  scopes_requested: string[];
  consent_event_id: string;
  created_at: number;
  expires_at: number;
}

/**
 * Expires any open attempt for the same account and provider and inserts the new one,
 * in one batch (one transaction), so the partial UNIQUE index never sees two open rows.
 */
export async function createAttempt(db: D1Database, a: NewAttempt): Promise<void> {
  await db.batch([
    db
      .prepare("UPDATE connect_attempts SET status = 'expired', error_code = 'superseded' WHERE account_id = ? AND provider = ? AND status IN ('started','returned','exchanging')")
      .bind(a.account_id, a.provider),
    db
      .prepare(
        "INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, consent_event_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'started', ?, ?, ?, ?, ?)",
      )
      .bind(a.id, a.account_id, a.session_id_hash, a.provider, a.state_hash, a.return_to, JSON.stringify(a.scopes_requested), a.consent_event_id, a.created_at, a.expires_at),
  ]);
}

export async function getAttempt(db: D1Database, id: string): Promise<AttemptRow | null> {
  return db.prepare("SELECT * FROM connect_attempts WHERE id = ?").bind(id).first<AttemptRow>();
}

export async function latestAttempt(db: D1Database, accountId: string, provider: string): Promise<AttemptRow | null> {
  return db
    .prepare("SELECT * FROM connect_attempts WHERE account_id = ? AND provider = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(accountId, provider)
    .first<AttemptRow>();
}

type Sets = Partial<Pick<AttemptRow, "returned_at" | "granted_at" | "token_expires_at" | "scopes_granted" | "error_code" | "revoked_at" | "revoke_reason">>;

/** One conditional UPDATE; true only when exactly this row moved from `from` to `to`. */
export async function transition(db: D1Database, id: string, from: AttemptStatus, to: AttemptStatus, sets: Sets = {}): Promise<boolean> {
  if (!TRANSITIONS[from].includes(to)) throw new Error(`illegal transition ${from} -> ${to}`);
  const keys = Object.keys(sets) as (keyof Sets)[];
  const assign = ["status = ?", ...keys.map((k) => `${k} = ?`)].join(", ");
  const r = await db
    .prepare(`UPDATE connect_attempts SET ${assign} WHERE id = ? AND status = ?`)
    .bind(to, ...keys.map((k) => sets[k] ?? null), id, from)
    .run();
  return (r.meta?.changes ?? 0) === 1;
}

// ---- invites ----

export async function inviteFor(db: D1Database, provider: string, accountId: string): Promise<boolean> {
  const r = await db
    .prepare("SELECT 1 AS ok FROM connect_invites WHERE provider = ? AND account_id = ? AND redeemed_at IS NOT NULL AND revoked_at IS NULL")
    .bind(provider, accountId)
    .first<{ ok: number }>();
  return !!r;
}

/**
 * Binds an unused, unrevoked code to the account: one conditional UPDATE. Returns false for
 * unknown, used and revoked codes alike (the caller answers with one uniform error).
 * An account that already holds a code for this provider gets true without a write.
 */
export async function redeemInvite(db: D1Database, provider: string, codeHash: string, accountId: string, now: number): Promise<boolean> {
  if (await inviteFor(db, provider, accountId)) {
    const same = await db.prepare("SELECT 1 AS ok FROM connect_invites WHERE code_hash = ? AND account_id = ?").bind(codeHash, accountId).first();
    return !!same;
  }
  try {
    const r = await db
      .prepare("UPDATE connect_invites SET account_id = ?, redeemed_at = ? WHERE provider = ? AND code_hash = ? AND account_id IS NULL AND redeemed_at IS NULL AND revoked_at IS NULL")
      .bind(accountId, now, provider, codeHash)
      .run();
    return (r.meta?.changes ?? 0) === 1;
  } catch {
    return false; // partial UNIQUE (provider, account_id): a concurrent second redeem
  }
}

export async function insertInvite(db: D1Database, id: string, provider: string, codeHash: string, now: number): Promise<void> {
  await db.prepare("INSERT INTO connect_invites (id, provider, code_hash, created_at) VALUES (?, ?, ?, ?)").bind(id, provider, codeHash, now).run();
}
