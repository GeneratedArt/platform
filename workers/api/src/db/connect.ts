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
  /** REL-207 (#73): set once, by the visitor's own disconnect. */
  disconnected_at: number | null;
  pieces_choice: PiecesChoice | null;
}

export type PiecesChoice = "keep" | "delete";
export type RevokeReason = "after_import" | "user_disconnect" | "provider_401" | "consent_withdrawn";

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

// ---- disconnect (REL-207 #73) ----

/** The account's latest attempt for this provider that ever held a grant. */
export async function latestConnection(db: D1Database, accountId: string, provider: string): Promise<AttemptRow | null> {
  return db
    .prepare("SELECT * FROM connect_attempts WHERE account_id = ? AND provider = ? AND status IN ('granted','revoked') ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(accountId, provider)
    .first<AttemptRow>();
}

/** The previous visitor disconnect for this account and provider, before `before` (lower bound for piece selection). */
export async function previousDisconnectAt(db: D1Database, accountId: string, provider: string, attemptId: string, before: number): Promise<number> {
  const r = await db
    .prepare("SELECT MAX(disconnected_at) AS t FROM connect_attempts WHERE account_id = ? AND provider = ? AND id <> ? AND disconnected_at IS NOT NULL AND disconnected_at < ?")
    .bind(accountId, provider, attemptId, before)
    .first<{ t: number | null }>();
  return r?.t ?? 0;
}

/**
 * granted → revoked with our reason. A row the provider adapter itself already marked
 * revoked a moment ago (the mock's revoke, reason provider_revoke) takes our reason too.
 * Any other revoked row keeps the reason its grant ended with.
 */
export function revokeStmt(db: D1Database, id: string, reason: RevokeReason, at: number): D1PreparedStatement {
  return db
    .prepare(
      "UPDATE connect_attempts SET status = 'revoked', revoked_at = COALESCE(revoked_at, ?), revoke_reason = ? WHERE id = ? AND (status = 'granted' OR (status = 'revoked' AND revoke_reason = 'provider_revoke'))",
    )
    .bind(at, reason, id);
}

/** Sets the visitor's disconnect once: a repeated call never moves the time or the choice. */
export function markDisconnectedStmt(db: D1Database, id: string, choice: PiecesChoice, at: number): D1PreparedStatement {
  return db
    .prepare("UPDATE connect_attempts SET disconnected_at = ?, pieces_choice = ? WHERE id = ? AND status = 'revoked' AND disconnected_at IS NULL")
    .bind(at, choice, id);
}

export interface ConnectionEvent {
  id: string;
  principal_id: string;
  attempt_id: string;
  provider: string;
  choice: PiecesChoice;
  overridden: boolean;
  created_at: number;
}

/** At most one connection_revoked event per attempt (UNIQUE attempt_id; this insert skips quietly). */
export function insertConnectionEventStmt(db: D1Database, e: ConnectionEvent): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO connection_events (id, principal_id, attempt_id, event_type, provider, choice, overridden, reason, created_at)
       SELECT ?, ?, ?, 'connection_revoked', ?, ?, ?, 'user_disconnect', ?
       WHERE NOT EXISTS (SELECT 1 FROM connection_events WHERE attempt_id = ?)`,
    )
    .bind(e.id, e.principal_id, e.attempt_id, e.provider, e.choice, e.overridden ? 1 : 0, e.created_at, e.attempt_id);
}

export async function connectionEventFor(db: D1Database, attemptId: string): Promise<{ id: string; choice: PiecesChoice; overridden: number } | null> {
  return db.prepare("SELECT id, choice, overridden FROM connection_events WHERE attempt_id = ?").bind(attemptId).first();
}

export interface ConnectPiece { id: string; status: string; style_id: string; kept_at: number | null }

/**
 * Pieces of the account made from a connection (piece_inputs.source_class, D4: no provider
 * key on a piece) between the previous disconnect and this one. Any status, so a piece a
 * crashed deletion left in `deleting` is finished.
 */
export async function connectPieceIds(db: D1Database, accountId: string, after: number, upTo: number): Promise<ConnectPiece[]> {
  const r = await db
    .prepare(
      `SELECT p.id, p.status, p.style_id, p.kept_at FROM pieces p JOIN piece_inputs i ON i.piece_id = p.id
       WHERE p.account_id = ? AND i.source_class = 'connect' AND p.created_at > ? AND p.created_at <= ?
       ORDER BY p.created_at, p.id`,
    )
    .bind(accountId, after, upTo)
    .all<ConnectPiece>();
  return r.results ?? [];
}

/**
 * Kept pieces that a disconnect with "delete" should have removed, but an order or an error held back.
 * For the daily job (jobs/retention.ts, rule disconnected_pieces). It deletes for good, so a piece is
 * named only when the choice surely covers it:
 *   - of the disconnects whose selection holds the piece (as in disconnect.ts step 3), the latest said
 *     "delete": a later "keep" wins;
 *   - the account has one principal. After a merge the guest's older pieces fall into a selection that
 *     the visitor never saw, so those accounts are left alone.
 */
export async function leftToDelete(db: D1Database, limit: number): Promise<string[]> {
  const r = await db
    .prepare(
      `SELECT p.id FROM pieces p JOIN piece_inputs i ON i.piece_id = p.id
        WHERE p.status = 'kept' AND i.source_class = 'connect'
          AND 'delete' = (SELECT a.pieces_choice FROM connect_attempts a
                           WHERE a.account_id = p.account_id AND a.disconnected_at >= p.created_at
                             AND p.created_at > COALESCE((SELECT MAX(b.disconnected_at) FROM connect_attempts b
                                                           WHERE b.account_id = a.account_id AND b.provider = a.provider
                                                             AND b.id <> a.id AND b.disconnected_at < a.disconnected_at), 0)
                           ORDER BY a.disconnected_at DESC, a.rowid DESC LIMIT 1)
          AND 1 = (SELECT COUNT(*) FROM consent_principals c WHERE c.account_id = p.account_id)
        ORDER BY p.created_at, p.id LIMIT ?`,
    )
    .bind(limit)
    .all<{ id: string }>();
  return (r.results ?? []).map((p) => p.id);
}

/** Whether the daily job finishes, for this account, what a disconnect cannot delete now: what the page may promise. */
export async function deletesLater(env: { CONSUMER_DB?: D1Database; RETENTION_ENABLED?: string; RETENTION_DRY_RUN?: string }, accountId: string): Promise<boolean> {
  if (env.RETENTION_ENABLED !== "1" || env.RETENTION_DRY_RUN === "1") return false;
  const r = await env.CONSUMER_DB!.prepare("SELECT COUNT(*) AS n FROM consent_principals WHERE account_id = ?").bind(accountId).first<{ n: number }>();
  return r?.n === 1;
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

// ---- consent withdrawal (REL-608b #74) ----

/**
 * Withdrawing make_artwork ends every connection of the account: granted rows become revoked
 * (consent_withdrawn), so the mock provider's data calls answer 401 at once; rows still in
 * started or returned end as error, so no token can be exchanged for them. The server never
 * holds a provider token, so a real provider's grant ends at its token expiry (one hour) or
 * when the page next calls DELETE; the panel drops its token on the next 401.
 */
export async function endConnectionsForWithdrawal(db: D1Database, accountId: string, at: number): Promise<{ revoked: number; ended: number }> {
  const [a, b] = await db.batch([
    db
      .prepare("UPDATE connect_attempts SET status = 'revoked', revoked_at = ?, revoke_reason = 'consent_withdrawn' WHERE account_id = ? AND status = 'granted'")
      .bind(at, accountId),
    db
      .prepare("UPDATE connect_attempts SET status = 'error', error_code = 'consent_withdrawn' WHERE account_id = ? AND status IN ('started', 'returned')")
      .bind(accountId),
  ]);
  return { revoked: a.meta?.changes ?? 0, ended: b.meta?.changes ?? 0 };
}

// ---- expiry sweep (REL-608b #74) ----

/** An exchange that has not finished after this long was interrupted (the request died). */
export const EXCHANGE_STUCK_S = 300;

/**
 * Ends open attempts that can no longer finish, so no row stays in started, returned or
 * exchanging past its expiry: a start the visitor never came back from (expired_unused), a
 * return whose token was never asked for (expired_before_token) and an exchange whose request
 * died (exchange_interrupted). Each UPDATE only matches rows still in that status.
 */
export async function expireOpenAttempts(db: D1Database, now: number, returnedTtlS: number): Promise<{ started: number; returned: number; exchanging: number }> {
  const [a, b, c] = await db.batch([
    db.prepare("UPDATE connect_attempts SET status = 'expired', error_code = 'expired_unused' WHERE status = 'started' AND expires_at <= ?").bind(now),
    db
      .prepare("UPDATE connect_attempts SET status = 'expired', error_code = 'expired_before_token' WHERE status = 'returned' AND (COALESCE(returned_at, created_at) + ? <= ? OR expires_at <= ?)")
      .bind(returnedTtlS, now, now),
    db
      .prepare("UPDATE connect_attempts SET status = 'error', error_code = 'exchange_interrupted' WHERE status = 'exchanging' AND COALESCE(returned_at, created_at) + ? <= ?")
      .bind(EXCHANGE_STUCK_S, now),
  ]);
  return { started: a.meta?.changes ?? 0, returned: b.meta?.changes ?? 0, exchanging: c.meta?.changes ?? 0 };
}
