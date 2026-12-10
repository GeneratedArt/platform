// Consent queries (REL-302 #44), consumer database only.
import type { Purpose } from "../consent/texts";

export interface ConsentEventRow {
  id: string;
  principal_id: string;
  purpose: Purpose;
  event_type: "given" | "withdrawn";
  policy_version: string;
  text_hash: string;
  locale: string;
  age_declared_18: number;
  recipients_json: string;
  retention_json: string;
  supersedes_id: string | null;
  created_at: number;
}

export async function principalFor(db: D1Database, accountId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT id FROM consent_principals WHERE account_id = ? ORDER BY created_at LIMIT 1")
    .bind(accountId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

export async function ensurePrincipal(db: D1Database, accountId: string, now: number): Promise<string> {
  const existing = await principalFor(db, accountId);
  if (existing) return existing;
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO consent_principals (id, account_id, created_at) VALUES (?, ?, ?)").bind(id, accountId, now).run();
  // Re-read: if two requests raced, both use the oldest principal.
  return (await principalFor(db, accountId)) ?? id;
}

// Every principal of an account. An account can hold more than one after
// a guest is merged into a member (REL-103): events stay under the
// principal they were given under and are read across all of them.
export async function principalsFor(db: D1Database, accountId: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT id FROM consent_principals WHERE account_id = ? ORDER BY created_at")
    .bind(accountId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

const ACCOUNT_PRINCIPALS = "(SELECT id FROM consent_principals WHERE account_id = ?1)";

// Latest event per purpose across all of an account's principals.
export async function latestEventsForAccount(db: D1Database, accountId: string): Promise<ConsentEventRow[]> {
  const { results } = await db
    .prepare(
      `SELECT e.* FROM consent_events e
        WHERE e.principal_id IN ${ACCOUNT_PRINCIPALS}
          AND e.rowid = (SELECT e2.rowid FROM consent_events e2
                          WHERE e2.principal_id IN ${ACCOUNT_PRINCIPALS} AND e2.purpose = e.purpose
                          ORDER BY e2.created_at DESC, e2.rowid DESC LIMIT 1)`,
    )
    .bind(accountId)
    .all<ConsentEventRow>();
  return results;
}

export async function latestEventForAccount(db: D1Database, accountId: string, purpose: string): Promise<ConsentEventRow | null> {
  return db
    .prepare(
      `SELECT * FROM consent_events WHERE principal_id IN ${ACCOUNT_PRINCIPALS} AND purpose = ?2
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .bind(accountId, purpose)
    .first<ConsentEventRow>();
}

export async function unmailedGivenEventsForAccount(db: D1Database, accountId: string): Promise<ConsentEventRow[]> {
  const { results } = await db
    .prepare(
      `SELECT e.* FROM consent_events e
        WHERE e.principal_id IN ${ACCOUNT_PRINCIPALS} AND e.event_type = 'given'
          AND NOT EXISTS (SELECT 1 FROM consent_receipt_mail m WHERE m.event_id = e.id)
        ORDER BY e.created_at, e.rowid`,
    )
    .bind(accountId)
    .all<ConsentEventRow>();
  return results;
}

export async function getEvent(db: D1Database, id: string): Promise<ConsentEventRow | null> {
  return db.prepare("SELECT * FROM consent_events WHERE id = ?").bind(id).first<ConsentEventRow>();
}

export async function withdrawalOf(db: D1Database, givenId: string): Promise<ConsentEventRow | null> {
  return db.prepare("SELECT * FROM consent_events WHERE supersedes_id = ?").bind(givenId).first<ConsentEventRow>();
}

export function insertEventStmt(db: D1Database, e: ConsentEventRow): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18,
                                   recipients_json, retention_json, supersedes_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      e.id, e.principal_id, e.purpose, e.event_type, e.policy_version, e.text_hash, e.locale, e.age_declared_18,
      e.recipients_json, e.retention_json, e.supersedes_id, e.created_at,
    );
}

// Returns true when this call claimed the receipt mail for the event.
export async function claimReceiptMail(db: D1Database, eventId: string, now: number): Promise<boolean> {
  const r = await db
    .prepare("INSERT INTO consent_receipt_mail (event_id, sent_at) VALUES (?, ?) ON CONFLICT(event_id) DO NOTHING")
    .bind(eventId, now)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}
