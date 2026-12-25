// Mail bookkeeping queries (REL-110 #33), consumer database only.

export type MailStatus = "queued" | "sent" | "failed" | "bounced" | "complained" | "suppressed";

export interface MailMessageRow {
  id: string;
  idempotency_key: string;
  template: string;
  template_version: number;
  to_hmac: string;
  transport: string | null;
  provider_message_id: string | null;
  status: MailStatus;
  attempts: number;
  last_error_code: string | null;
  created_at: number;
  sent_at: number | null;
}

// Returns true when this call created the row (first use of the key).
export async function claimMessage(
  db: D1Database,
  row: { id: string; idempotencyKey: string; template: string; version: number; toHmac: string; now: number },
): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT INTO mail_messages (id, idempotency_key, template, template_version, to_hmac, status, attempts, created_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 0, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    )
    .bind(row.id, row.idempotencyKey, row.template, row.version, row.toHmac, row.now)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

/** Re-open a message whose last send failed, for a caller that retries on
 *  its own schedule (order mail drain). Only one concurrent caller wins. */
export async function reclaimFailedMessage(db: D1Database, idempotencyKey: string): Promise<string | null> {
  const row = await getMessageByKey(db, idempotencyKey);
  if (!row || row.status !== "failed") return null;
  const res = await db.prepare("UPDATE mail_messages SET status = 'queued' WHERE id = ? AND status = 'failed'").bind(row.id).run();
  return (res.meta?.changes ?? 0) > 0 ? row.id : null;
}

export async function getMessageByKey(db: D1Database, key: string): Promise<MailMessageRow | null> {
  return db.prepare("SELECT * FROM mail_messages WHERE idempotency_key = ?").bind(key).first<MailMessageRow>();
}

export async function getMessageByProviderId(
  db: D1Database,
  transport: string,
  providerMessageId: string,
): Promise<MailMessageRow | null> {
  return db
    .prepare("SELECT * FROM mail_messages WHERE provider_message_id = ? AND transport = ?")
    .bind(providerMessageId, transport)
    .first<MailMessageRow>();
}

export async function finishMessage(
  db: D1Database,
  id: string,
  fields: { status: MailStatus; transport: string | null; providerMessageId: string | null; attempts: number; errorCode: string | null; sentAt: number | null },
): Promise<void> {
  await db
    .prepare(
      `UPDATE mail_messages SET status = ?, transport = ?, provider_message_id = ?, attempts = ?, last_error_code = ?, sent_at = ?
        WHERE id = ?`,
    )
    .bind(fields.status, fields.transport, fields.providerMessageId, fields.attempts, fields.errorCode, fields.sentAt, id)
    .run();
}

export async function isSuppressed(db: D1Database, addressHmac: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS x FROM mail_suppressions WHERE address_hmac = ?").bind(addressHmac).first();
  return !!row;
}

export function suppressStmt(
  db: D1Database,
  addressHmac: string,
  reason: "bounce" | "complaint" | "manual",
  now: number,
): D1PreparedStatement {
  return db
    .prepare("INSERT INTO mail_suppressions (address_hmac, reason, created_at) VALUES (?, ?, ?) ON CONFLICT(address_hmac) DO NOTHING")
    .bind(addressHmac, reason, now);
}

export function setStatusStmt(db: D1Database, id: string, status: MailStatus): D1PreparedStatement {
  return db.prepare("UPDATE mail_messages SET status = ? WHERE id = ?").bind(status, id);
}

export async function hasEvent(db: D1Database, transport: string, eventId: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 AS x FROM mail_events WHERE transport = ? AND event_id = ?").bind(transport, eventId).first());
}

export function recordEventStmt(db: D1Database, transport: string, eventId: string, kind: string, now: number): D1PreparedStatement {
  return db
    .prepare("INSERT INTO mail_events (transport, event_id, kind, received_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .bind(transport, eventId, kind, now);
}
