/**
 * Account deletion, immediate phase (REL-309 #77), consumer side.
 *
 * Steps (each idempotent; `deletion_requests.step` records the last one
 * done, so a crash resumes where it stopped — the daily job picks up
 * requests left in 'requested' or 'failed'):
 *   1 mark the account 'requested', revoke every session
 *   2 order participants (cancel/refund before production, keep after)
 *   3 piece participants (recipes, previews, draft masters, proofs) and
 *     support questions
 *   4 server draft, data exports (rows and objects, REL-310)
 *   5 confirmation mail, while the address still exists
 *   6 identities, pending email codes; consent principals are unlinked
 *     (events stay under the random principal id, D12)
 *   7 the account row — or deletion_state 'pending_orders' when an order
 *     participant still needs it
 * Every deleted subject is written to deletion_ledger (and to R2 when the
 * consumer bucket is bound). Pieces (#46) and orders (#58/#62/#66) plug in
 * with registerDeletionParticipant; nothing here knows their tables.
 */
import type { Env } from "../types";
import { randomId, nowSeconds } from "../consumer/session";
import { sendMail } from "../mail";
import { purgeAccountExports } from "./export";

export const TAILS = { backups_days: 30, logs_days: 7 } as const;
export const DELETED_NOW = ["recipes", "previews", "draft_masters", "drafts", "support_requests", "sign_in_identities", "sessions"] as const;
export const KEPT_ALWAYS = ["consent_events (random id)", "order_and_tax_records (no artwork inputs)"] as const;

export type SubjectKind = "account" | "identity" | "piece" | "draft" | "order_contact" | "r2_object" | "support_photo";
export interface LedgerSubject {
  kind: SubjectKind;
  id: string;
}
export interface OrderEffect {
  order_ref: string;
  effect: "cancel_and_refund" | "finish_then_delete" | "already_terminal";
  kept: string[];
  kept_until: string | null;
}
export interface DeletionParticipant {
  name: string;
  slot: "orders" | "pieces";
  preview?(env: Env, accountId: string): Promise<OrderEffect[]>;
  immediate(env: Env, ctx: { accountId: string; requestId: string; now: number }): Promise<{ deleted: LedgerSubject[] }>;
  /** True while this participant still needs the account row (live order). */
  keepsAccount?(env: Env, accountId: string): Promise<boolean>;
  /** Guest purge must skip accounts with an order or open checkout attempt. */
  blocksGuestPurge?(env: Env, accountId: string): Promise<boolean>;
  /** Daily deferred phase; returns account ids it no longer needs. */
  deferred?(env: Env, ctx: { now: number; reprintWindowDays: number; dryRun: boolean }): Promise<{ deleted: LedgerSubject[]; released: string[] }>;
}

export const DELETION_PARTICIPANTS: DeletionParticipant[] = [];
export function registerDeletionParticipant(p: DeletionParticipant): void {
  if (!DELETION_PARTICIPANTS.some((x) => x.name === p.name)) DELETION_PARTICIPANTS.push(p);
}

export async function recordLedger(env: Env, requestId: string | null, subjects: LedgerSubject[], now = nowSeconds()): Promise<void> {
  if (!subjects.length) return;
  const db = env.CONSUMER_DB!;
  await db.batch(
    subjects.map((s) =>
      db
        .prepare("INSERT OR IGNORE INTO deletion_ledger (id, request_id, subject_kind, subject_id, deleted_at) VALUES (?, ?, ?, ?, ?)")
        .bind(randomId(12), requestId, s.kind, s.id, now),
    ),
  );
  await putLedgerObjects(env, subjects, now);
}

export const LEDGER_PREFIX = "ops/deletion-ledger/";
/** Marks a request opened by replay.ts: no mail. A client key cannot hold a colon. */
export const REPLAY_KEY_PREFIX = "replay:";

/** The copy a D1 restore does not rewind; replay.ts reads it back (#80). */
async function putLedgerObjects(env: Env, subjects: LedgerSubject[], now: number): Promise<void> {
  const bucket = env.CONSUMER_BUCKET;
  if (!bucket) return;
  const day = new Date(now * 1000).toISOString().slice(0, 10).replaceAll("-", "/");
  for (const s of subjects) {
    await bucket.put(`${LEDGER_PREFIX}${day}/${s.kind}-${s.id}.json`, JSON.stringify({ subject_kind: s.kind, subject_id: s.id, deleted_at: now }), {
      httpMetadata: { contentType: "application/json" },
    });
  }
}

/** REPRINT_WINDOW_DAYS (owner): null while unset, and then nothing deferred is erased. */
export function reprintDays(env: Env): number | null {
  const n = Number(env.REPRINT_WINDOW_DAYS);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function previewDeletion(env: Env, accountId: string) {
  const orders: OrderEffect[] = [];
  for (const p of DELETION_PARTICIPANTS) if (p.slot === "orders" && p.preview) orders.push(...(await p.preview(env, accountId)));
  return { deleted_now: [...DELETED_NOW], orders, kept_always: [...KEPT_ALWAYS], tails: { ...TAILS }, reprint_window_days: reprintDays(env) };
}

interface RequestRow {
  id: string;
  account_ref: string;
  state: string;
  step: number;
}

function faultAfter(step: number): void {
  const stop = (globalThis as { __gaDeletionStopAfter?: number }).__gaDeletionStopAfter;
  if (stop === step) throw new Error(`fault_injected_after_${step}`);
}

/** A save that began before the deletion can land after its pieces step. Such a
 *  piece goes too, or its foreign key keeps the account row for good. Also run
 *  daily for accounts that wait for an order (jobs/retention.ts). */
export async function removeLatePieces(env: Env, accountId: string, requestId: string | null, now: number): Promise<void> {
  for (const p of DELETION_PARTICIPANTS) if (p.slot === "pieces") await recordLedger(env, requestId, (await p.immediate(env, { accountId, requestId: requestId ?? "", now })).deleted, now);
}

/** Runs (or resumes) the immediate phase. Returns the final state. */
export async function runImmediatePhase(env: Env, req: RequestRow, opts: { mail?: boolean } = {}): Promise<"completed" | "deferred"> {
  const db = env.CONSUMER_DB!;
  const accountId = req.account_ref;
  const setStep = (n: number) => db.prepare("UPDATE deletion_requests SET step = ?, last_error = NULL WHERE id = ?").bind(n, req.id).run();
  let step = req.step;
  const now = nowSeconds();
  try {
    if (step < 1) {
      await db.batch([
        db.prepare("UPDATE accounts SET deletion_state = 'requested', updated_at = ? WHERE id = ?").bind(now, accountId),
        db.prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL").bind(now, accountId),
      ]);
      // Now, not only at step 7: an account kept for its orders, or a request
      // cut short, must also be deleted again after a restore (#80).
      await putLedgerObjects(env, [{ kind: "account", id: accountId }], now);
      await setStep((step = 1));
      faultAfter(1);
    }
    for (const [n, slot] of [[2, "orders"], [3, "pieces"]] as const) {
      if (step < n) {
        for (const p of DELETION_PARTICIPANTS.filter((x) => x.slot === slot)) {
          const r = await p.immediate(env, { accountId, requestId: req.id, now });
          await recordLedger(env, req.id, r.deleted, now);
        }
        await setStep((step = n));
        faultAfter(n);
      }
    }
    if (step < 4) {
      const d = await db.prepare("SELECT draft_id FROM drafts WHERE account_id = ?").bind(accountId).first<{ draft_id: string }>();
      if (d) {
        await db.prepare("DELETE FROM drafts WHERE account_id = ?").bind(accountId).run();
        await recordLedger(env, req.id, [{ kind: "draft", id: d.draft_id }], now);
      }
      // REL-310 (#94): export rows and their objects go with the drafts.
      const ex = await env.CONSUMER_DB!.prepare("SELECT id FROM data_exports WHERE account_id = ?").bind(accountId).all<{ id: string }>();
      await purgeAccountExports(env, accountId);
      await recordLedger(env, req.id, (ex.results ?? []).map((r) => ({ kind: "r2_object" as const, id: `export:${r.id}` })), now);
      await setStep((step = 4));
      faultAfter(4);
    }
    if (step < 5) {
      const email = await db
        .prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL ORDER BY created_at LIMIT 1")
        .bind(accountId)
        .first<{ subject: string }>();
      // Persisted, so a replay finished later by the daily job stays silent too.
      const origin = await db.prepare("SELECT idempotency_key AS k FROM deletion_requests WHERE id = ?").bind(req.id).first<{ k: string | null }>();
      if (email && opts.mail !== false && !origin?.k?.startsWith(REPLAY_KEY_PREFIX)) {
        let inProduction = 0;
        for (const p of DELETION_PARTICIPANTS) if (p.slot === "orders" && p.preview) inProduction += (await p.preview(env, accountId)).filter((o) => o.effect === "finish_then_delete").length;
        // Idempotency key: a resumed run never sends twice.
        await sendMail(env, {
          template: "account_deleted",
          to: email.subject,
          params: { deletion_ref: req.id, ...TAILS, orders_in_production: inProduction },
          idempotencyKey: `deletion:${req.id}`,
        }).catch(() => undefined);
      }
      await setStep((step = 5));
      faultAfter(5);
    }
    if (step < 6) {
      const ids = await db.prepare("SELECT id FROM identities WHERE account_id = ?").bind(accountId).all<{ id: string }>();
      const emails = await db.prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'email'").bind(accountId).all<{ subject: string }>();
      const stmts = [
        db.prepare("DELETE FROM identities WHERE account_id = ?").bind(accountId),
        db.prepare("DELETE FROM email_challenges WHERE account_id = ?").bind(accountId),
        db.prepare("UPDATE consent_principals SET account_id = NULL WHERE account_id = ?").bind(accountId),
      ];
      for (const e of emails.results ?? []) stmts.push(db.prepare("DELETE FROM email_challenges WHERE email_norm = ?").bind(e.subject));
      await db.batch(stmts);
      await recordLedger(env, req.id, (ids.results ?? []).map((r) => ({ kind: "identity" as const, id: r.id })), now);
      await setStep((step = 6));
      faultAfter(6);
    }
    await removeLatePieces(env, accountId, req.id, now);
    let keep = false;
    for (const p of DELETION_PARTICIPANTS) if (p.keepsAccount && (await p.keepsAccount(env, accountId))) keep = true;
    if (keep) {
      await db.batch([
        db.prepare("UPDATE accounts SET deletion_state = 'pending_orders', updated_at = ? WHERE id = ?").bind(now, accountId),
        db.prepare("UPDATE deletion_requests SET step = 7, state = 'deferred' WHERE id = ?").bind(req.id),
      ]);
      return "deferred";
    }
    await db.prepare("DELETE FROM accounts WHERE id = ?").bind(accountId).run();
    await recordLedger(env, req.id, [{ kind: "account", id: accountId }], now);
    await db.prepare("UPDATE deletion_requests SET step = 7, state = 'completed', completed_at = ? WHERE id = ?").bind(now, req.id).run();
    return "completed";
  } catch (err) {
    // The message is a step name or fault id, never data.
    const msg = err instanceof Error ? err.message.slice(0, 80) : "error";
    await db.prepare("UPDATE deletion_requests SET state = 'failed', last_error = ? WHERE id = ?").bind(msg, req.id).run();
    throw err;
  }
}

export async function openRequest(env: Env, accountId: string, idempotencyKey: string | null): Promise<{ row: RequestRow; created: boolean }> {
  const db = env.CONSUMER_DB!;
  const existing = await db
    .prepare("SELECT id, account_ref, state, step FROM deletion_requests WHERE account_ref = ? AND state != 'completed'")
    .bind(accountId)
    .first<RequestRow>();
  if (existing) return { row: existing, created: false };
  const id = randomId(16);
  // The client picks the key, so it is stored under its account: the same key
  // from another account must neither block this request nor answer with
  // the other account's reference.
  const key = idempotencyKey === null ? null : `${accountId}:${idempotencyKey}`;
  const res = await db
    .prepare("INSERT OR IGNORE INTO deletion_requests (id, account_ref, requested_at, state, step, idempotency_key) VALUES (?, ?, ?, 'requested', 0, ?)")
    .bind(id, accountId, nowSeconds(), key)
    .run();
  if ((res.meta?.changes ?? 0) === 0) {
    // Lost a race (same account) or reused idempotency key.
    const row = await db
      .prepare("SELECT id, account_ref, state, step FROM deletion_requests WHERE account_ref = ? AND state != 'completed' OR idempotency_key = ?")
      .bind(accountId, key)
      .first<RequestRow>();
    return { row: row!, created: false };
  }
  return { row: { id, account_ref: accountId, state: "requested", step: 0 }, created: true };
}
