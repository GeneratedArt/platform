// REL-507 (#85) in account deletion (REL-309 #77): the support requests of a
// deleted account go with it, photos included, unless an open dispute on the
// order needs them. Those stay until the dispute closes; the daily support
// purge then removes them. The order_issues row of a request holds only its
// reference: it is closed, so the ops queue keeps no question without text. A request can
// also join an older report (handlers.ts): one made on the order page, by a request that is
// still there, or used by another open request, stays.
import type { Env } from "../types";
import type { DeletionParticipant, LedgerSubject } from "../account/deletion";

const NO_OPEN_DISPUTE = `NOT EXISTS (SELECT 1 FROM disputes d WHERE d.order_id = r.order_id AND d.closed_at IS NULL)`;

async function erase(env: Env, where: string, bind: string | number, now: number): Promise<LedgerSubject[]> {
  const db = env.CONSUMER_DB!;
  const gone: LedgerSubject[] = [];
  const { results } = await db
    .prepare(`SELECT r.id, r.order_issue_id FROM support_requests r WHERE ${where} AND ${NO_OPEN_DISPUTE}`)
    .bind(bind)
    .all<{ id: string; order_issue_id: string | null }>();
  for (const r of results ?? []) {
    const photos = (await db.prepare(`SELECT id, r2_key FROM support_photos WHERE request_id = ?`).bind(r.id).all<{ id: string; r2_key: string }>()).results ?? [];
    // Objects first: a stop here leaves the rows, and the next run finds them.
    for (const p of photos) await env.CONSUMER_BUCKET!.delete(p.r2_key);
    await db.batch([
      db.prepare(`DELETE FROM support_photos WHERE request_id = ?`).bind(r.id),
      db.prepare(`DELETE FROM support_requests WHERE id = ?`).bind(r.id),
      db.prepare(`UPDATE order_issues SET state = 'closed', closed_reason = 'account_deleted', closed_at = ? WHERE id = ? AND state = 'open' AND idempotency_key LIKE 'support:%'
           AND NOT EXISTS (SELECT 1 FROM support_requests s WHERE 'support:' || s.id = order_issues.idempotency_key
              OR (s.order_issue_id = order_issues.id AND s.state IN ('received', 'in_review')))`).bind(now, r.order_issue_id),
    ]);
    gone.push(...photos.map((p) => ({ kind: "support_photo" as const, id: p.id })));
  }
  return gone;
}

/** Requests kept for a dispute that has closed since the account was deleted. */
export function eraseReleasedRequests(env: Env, now: number, limit = 200): Promise<LedgerSubject[]> {
  return erase(env, `r.id IN (SELECT s.id FROM support_requests s JOIN deletion_requests q ON q.account_ref = s.account_id WHERE q.step >= 2 AND NOT EXISTS (SELECT 1 FROM disputes x WHERE x.order_id = s.order_id AND x.closed_at IS NULL) LIMIT ?)`, limit, now);
}

export const supportDeletionParticipant: DeletionParticipant = {
  name: "support",
  slot: "orders",
  async immediate(env, { accountId, now }) {
    return { deleted: await erase(env, `r.account_id = ?`, accountId, now) };
  },
  // A guest who waits for an answer is not a stale guest.
  async blocksGuestPurge(env, accountId) {
    return !!(await env.CONSUMER_DB!.prepare(`SELECT 1 AS x FROM support_requests WHERE account_id = ? AND state IN ('received', 'in_review') LIMIT 1`).bind(accountId).first());
  },
};
