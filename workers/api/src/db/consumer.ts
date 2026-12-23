// Consumer identity queries (REL-101 #32). Every function takes the
// consumer database explicitly; nothing here may touch `env.DB`.

export type AccountKind = "guest" | "member";

export interface AccountRow {
  id: string;
  kind: AccountKind;
  created_at: number;
  updated_at: number;
}

export interface SessionLookupRow {
  id_hash: string;
  account_id: string;
  kind: AccountKind;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  revoked_at: number | null;
}

export function insertAccountStmt(
  db: D1Database,
  id: string,
  kind: AccountKind,
  now: number,
): D1PreparedStatement {
  return db
    .prepare("INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (?, ?, ?, ?)")
    .bind(id, kind, now, now);
}

export async function getAccount(db: D1Database, id: string): Promise<AccountRow | null> {
  return db
    .prepare("SELECT id, kind, created_at, updated_at FROM accounts WHERE id = ?")
    .bind(id)
    .first<AccountRow>();
}

export function insertSessionStmt(
  db: D1Database,
  idHash: string,
  accountId: string,
  now: number,
  expiresAt: number,
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO sessions (id_hash, account_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(idHash, accountId, now, now, expiresAt);
}

// 'acc_unlinked' is S07's reserved account for kept orders of deleted
// accounts (src/orders/contact.ts UNLINKED_ACCOUNT, migration 0047): no
// session ever resolves to it, so it cannot sign in, buy or export. The same
// holds for an account whose deletion has started: a session made in the
// moment its sessions were revoked never works.
export async function findSession(db: D1Database, idHash: string): Promise<SessionLookupRow | null> {
  return db
    .prepare(
      `SELECT s.id_hash, s.account_id, a.kind, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at
         FROM sessions s JOIN accounts a ON a.id = s.account_id
        WHERE s.id_hash = ? AND a.deletion_state = 'active' AND s.account_id <> 'acc_unlinked'`,
    )
    .bind(idHash)
    .first<SessionLookupRow>();
}

// Sliding refresh. The WHERE clause makes it a no-op for a session that was
// revoked between the read and this write.
export async function touchSession(
  db: D1Database,
  idHash: string,
  now: number,
  expiresAt: number,
): Promise<void> {
  await db
    .prepare(
      "UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ? AND revoked_at IS NULL",
    )
    .bind(now, expiresAt, idHash)
    .run();
}

export function revokeSessionStmt(db: D1Database, idHash: string, now: number): D1PreparedStatement {
  return db
    .prepare("UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL")
    .bind(now, idHash);
}

export function revokeAllSessionsStmt(db: D1Database, accountId: string, now: number): D1PreparedStatement {
  return db
    .prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL")
    .bind(now, accountId);
}
