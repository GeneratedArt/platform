/**
 * Daily retention job (REL-309 #77), consumer database. Called from the
 * "0 4 * * *" branch of scheduled(). Gate: RETENTION_ENABLED=1; with
 * RETENTION_DRY_RUN=1 every rule counts and nothing is deleted. Log lines
 * carry rule names and counts only.
 *
 * Rules:
 *   resume_deletions   requests left 'requested' or 'failed' → finish them
 *   stuck_pieces       pieces left 'deleting' by an interrupted delete → finish
 *   withdrawn_pieces   pieces that could not go when keep_recipe was withdrawn
 *   disconnected_pieces  pieces that could not go when their connection was
 *                      ended with "delete" (db/connect.ts, leftToDelete)
 *   deferred_orders    participants' deferred phase (needs REPRINT_WINDOW_DAYS;
 *                      unset → alert, nothing deleted)
 *   stale_guests       guests idle > 30 days, no order / open checkout
 *                      (participants decide) → deleted like an account
 *   expired_sessions   expired or revoked > 1 day ago
 *   email_codes        past expiry
 *   auth_challenges    passkey and wallet challenges past expiry, in
 *                      bounded batches (consumed ones are already gone:
 *                      DELETE ... RETURNING); pending ones are kept
 *   order_lookups      older than 24 h
 *   drafts             past expiry
 */
import { logEvent } from "../lib/log";
import type { Env } from "../types";
import { randomId, nowSeconds } from "../consumer/session";
import { deletePiece } from "../consumer/pieces/delete";
import { removePieces } from "../account/pieceRemoval";
import { leftToDelete } from "../db/connect";
import { DELETION_PARTICIPANTS, openRequest, recordLedger, removeLatePieces, runImmediatePhase } from "../account/deletion";

export const GUEST_IDLE_S = 30 * 86400;
/** auth_challenges deleted per statement, and statements per run. */
export const CHALLENGE_BATCH = 500;
export const CHALLENGE_MAX_BATCHES = 20;
const DAY = 86400;

export interface RetentionResult {
  dry_run: boolean;
  counts: Record<string, number>;
  errors: number;
}

export async function runRetention(env: Env, now = nowSeconds()): Promise<RetentionResult | null> {
  if (env.RETENTION_ENABLED !== "1" || !env.CONSUMER_DB) return null;
  const db = env.CONSUMER_DB;
  const dryRun = env.RETENTION_DRY_RUN === "1";
  const runId = randomId(12);
  await db.prepare("INSERT INTO retention_runs (id, started_at, dry_run) VALUES (?, ?, ?)").bind(runId, now, dryRun ? 1 : 0).run();
  const counts: Record<string, number> = {};
  let errors = 0;
  let scanned = 0;

  async function rule(name: string, fn: () => Promise<number>) {
    try {
      counts[name] = await fn();
    } catch {
      errors += 1;
      counts[name] = -1;
      logEvent("retention_rule_failed", { alert: true, rule: name }, "error");
    }
  }

  // One row that fails must not keep the rows after it waiting: every row is
  // tried, and the rule reports the failure once at the end.
  async function each<T>(rows: T[], fn: (row: T) => Promise<unknown>): Promise<number> {
    let failed = 0;
    for (const r of rows) {
      try {
        await fn(r);
      } catch {
        failed += 1;
      }
    }
    if (failed) throw new Error("rows_failed");
    return rows.length;
  }

  await rule("resume_deletions", async () => {
    const rows = (await db.prepare("SELECT id, account_ref, state, step FROM deletion_requests WHERE state IN ('requested','failed')").all<any>()).results ?? [];
    scanned += rows.length;
    if (dryRun) return rows.length;
    return each(rows, (r) => runImmediatePhase(env, r));
  });

  await rule("stuck_pieces", async () => {
    // The owner asked for these to go and can no longer see them, so nobody
    // else would repeat the DELETE. An hour leaves a running request alone.
    const rows = (await db.prepare("SELECT id FROM pieces WHERE status = 'deleting' AND updated_at < ? LIMIT 200").bind(now - 3600).all<{ id: string }>()).results ?? [];
    scanned += rows.length;
    if (dryRun) return rows.length;
    return each(rows, async ({ id }) => {
      if (!env.CONSUMER_BUCKET) throw new Error("bucket_unbound");
      await deletePiece(env, id);
    });
  });

  await rule("withdrawn_pieces", async () => {
    // keep_recipe was withdrawn, but a payment, an order or an error kept a
    // piece at the time. The account's latest event counts, over all its
    // principals (a merged guest brings its own), as latestEventForAccount does.
    // Not counted: what a guest withdrew before signing in to this account
    // (merged_at), and what it had agreed to before that. It was never about these pieces.
    const rows =
      (
        await db
          .prepare(
            `SELECT p.id FROM pieces p
              WHERE 'withdrawn' = (SELECT e.event_type FROM consent_events e JOIN consent_principals c ON c.id = e.principal_id
                                    WHERE c.account_id = p.account_id AND e.purpose = 'keep_recipe'
                                      AND NOT EXISTS (SELECT 1 FROM consent_events w
                                                       WHERE w.principal_id = c.id AND w.purpose = 'keep_recipe' AND w.event_type = 'withdrawn'
                                                         AND w.created_at <= c.merged_at AND w.rowid >= e.rowid)
                                    ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1)
              LIMIT 200`,
          )
          .all<{ id: string }>()
      ).results ?? [];
    scanned += rows.length;
    if (dryRun) return rows.length;
    return (await removePieces(env, rows.map((r) => r.id))).deleted;
  });

  await rule("disconnected_pieces", async () => {
    const ids = await leftToDelete(db, 200);
    scanned += ids.length;
    if (dryRun) return ids.length;
    return (await removePieces(env, ids)).deleted;
  });

  await rule("deferred_orders", async () => {
    const days = Number(env.REPRINT_WINDOW_DAYS);
    const withDeferred = DELETION_PARTICIPANTS.filter((p) => p.deferred);
    if (!withDeferred.length) return 0;
    if (!env.REPRINT_WINDOW_DAYS || !Number.isInteger(days) || days < 0) {
      logEvent("reprint_window_unset", { alert: true }, "error");
      return 0;
    }
    let n = 0;
    // A save that began before the deletion can land after it; the order may still take months.
    const late = (await db.prepare("SELECT id FROM accounts a WHERE deletion_state = 'pending_orders' AND EXISTS (SELECT 1 FROM pieces p WHERE p.account_id = a.id) LIMIT 200").all<{ id: string }>()).results ?? [];
    let failed: unknown = null;
    if (!dryRun) await each(late, (a) => removeLatePieces(env, a.id, null, now)).catch((e) => { failed = e; });
    const released: string[] = [];
    for (const p of withDeferred) {
      const r = await p.deferred!(env, { now, reprintWindowDays: days, dryRun });
      n += r.deleted.length;
      if (dryRun) continue;
      await recordLedger(env, null, r.deleted, now);
      released.push(...r.released);
    }
    await each(released, async (accountId) => {
      const pending = await db.prepare("SELECT deletion_state FROM accounts WHERE id = ?").bind(accountId).first<{ deletion_state: string }>();
      if (pending?.deletion_state !== "pending_orders") return;
      let stillKept = false;
      for (const q of DELETION_PARTICIPANTS) if (q.keepsAccount && (await q.keepsAccount(env, accountId))) stillKept = true;
      if (stillKept) return;
      await db.prepare("DELETE FROM accounts WHERE id = ?").bind(accountId).run();
      await recordLedger(env, null, [{ kind: "account", id: accountId }], now);
      await db.prepare("UPDATE deletion_requests SET state = 'completed', completed_at = ? WHERE account_ref = ? AND state = 'deferred'").bind(now, accountId).run();
    });
    if (failed) throw failed;
    return n;
  });

  await rule("stale_guests", async () => {
    const rows =
      (
        await db
          .prepare(
            `SELECT a.id FROM accounts a
             WHERE a.kind = 'guest' AND a.deletion_state = 'active'
               AND MAX(a.updated_at, COALESCE((SELECT MAX(last_seen_at) FROM sessions s WHERE s.account_id = a.id), 0)) < ?`,
          )
          .bind(now - GUEST_IDLE_S)
          .all<{ id: string }>()
      ).results ?? [];
    scanned += rows.length;
    let n = 0;
    await each(rows, async ({ id }) => {
      let blocked = false;
      for (const p of DELETION_PARTICIPANTS) if (p.blocksGuestPurge && (await p.blocksGuestPurge(env, id))) blocked = true;
      if (blocked) return;
      n += 1;
      if (dryRun) return;
      const { row } = await openRequest(env, id, null);
      await runImmediatePhase(env, row, { mail: false });
    });
    return n;
  });

  const purge = (name: string, count: string, del: string, ...binds: number[]) =>
    rule(name, async () => {
      const c = await db.prepare(count).bind(...binds).first<{ n: number }>();
      scanned += c?.n ?? 0;
      if (!dryRun && (c?.n ?? 0) > 0) await db.prepare(del).bind(...binds).run();
      return c?.n ?? 0;
    });
  await purge(
    "expired_sessions",
    "SELECT COUNT(*) n FROM sessions WHERE expires_at < ?1 OR (revoked_at IS NOT NULL AND revoked_at < ?1)",
    "DELETE FROM sessions WHERE expires_at < ?1 OR (revoked_at IS NOT NULL AND revoked_at < ?1)",
    now - DAY,
  );
  await purge("email_codes", "SELECT COUNT(*) n FROM email_challenges WHERE expires_at < ?1", "DELETE FROM email_challenges WHERE expires_at < ?1", now);
  // Issuing a challenge also sweeps expired ones (auth/passkey.ts,
  // auth/walletLink.ts); this holds the 5-minute bound without traffic.
  // A challenge is pending while expires_at > now: the same test the
  // consuming DELETE uses, so a challenge that can still be used is never
  // removed. Batches keep one statement small; the rest wait a day.
  await rule("auth_challenges", async () => {
    const c = await db.prepare("SELECT COUNT(*) n FROM auth_challenges WHERE expires_at <= ?").bind(now).first<{ n: number }>();
    const due = c?.n ?? 0;
    scanned += due;
    if (dryRun || due === 0) return Math.min(due, CHALLENGE_BATCH * CHALLENGE_MAX_BATCHES);
    let n = 0;
    for (let i = 0; i < CHALLENGE_MAX_BATCHES; i++) {
      const r = await db
        .prepare("DELETE FROM auth_challenges WHERE id_hash IN (SELECT id_hash FROM auth_challenges WHERE expires_at <= ? ORDER BY expires_at LIMIT ?)")
        .bind(now, CHALLENGE_BATCH)
        .run();
      const k = r.meta?.changes ?? 0;
      n += k;
      if (k < CHALLENGE_BATCH) break;
    }
    return n;
  });
  await purge("order_lookups", "SELECT COUNT(*) n FROM order_lookups WHERE created_at < ?1", "DELETE FROM order_lookups WHERE created_at < ?1", now - DAY);
  await purge("drafts", "SELECT COUNT(*) n FROM drafts WHERE expires_at < ?1", "DELETE FROM drafts WHERE expires_at < ?1", now);

  const deleted = dryRun ? 0 : Object.values(counts).filter((v) => v > 0).reduce((a, b) => a + b, 0);
  await db
    .prepare("UPDATE retention_runs SET finished_at = ?, scanned = ?, deleted = ?, errors = ?, detail_json = ? WHERE id = ?")
    .bind(nowSeconds(), scanned, deleted, errors, JSON.stringify(counts), runId)
    .run();
  logEvent("retention", { dry_run: dryRun, counts, errors });
  return { dry_run: dryRun, counts, errors };
}
