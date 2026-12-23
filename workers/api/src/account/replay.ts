/**
 * Deletion replay after a restore of the consumer database (REL-605 #80).
 *
 * A D1 restore brings back every account and piece deleted after the restore
 * point, and rewinds deletion_ledger with them. R2 is not rewound, so the
 * copies under ops/deletion-ledger/ say what has to go again. Run by an
 * operator through scripts/replay_deletion_ledger.mjs; no route, no cron.
 *
 * Accounts go through the REL-309 (#77) immediate phase, from step 3 on. Its
 * orders step is left out on purpose: the provider has already cancelled and
 * refunded, and the restore lost the refund row and its idempotency key, so
 * a second run could refund twice. Orders that step would have acted on are
 * returned in `orders_to_review`. No mail is sent. Both are stored with the
 * request before any work starts, because the daily job resumes a replay that
 * was cut short.
 *
 * Results hold ids and counts, never content or an address.
 */
import type { Env } from "../types";
import { nowSeconds } from "../consumer/session";
import { deletePiece } from "../consumer/pieces/delete";
import { eraseOrderContact } from "../orders/contact";
import { TERMINAL_FOR_RETENTION } from "../orders/state";
import { clearTitlesStatement } from "../certificates/issue";
import { LEDGER_PREFIX, REPLAY_KEY_PREFIX, openRequest, registerDeletionParticipant, runImmediatePhase, type SubjectKind } from "./deletion";
import { eraseIssueText, ordersDeletionParticipant, secureOrderedMasters } from "./orderParticipant";
import { piecesDeletionParticipant } from "./pieceParticipant";
import { supportDeletionParticipant } from "../support/deletion";

const KINDS: readonly SubjectKind[] = ["account", "identity", "piece", "draft", "order_contact", "r2_object", "support_photo"];
/** An ordered master that went after the reprint window. The bucket is not
 *  rewound, so it is still gone: the entry is put back, nothing is deleted. */
const ORDERED_GONE_RE = /^masters\/ordered\/ord_[0-9a-f]{32}\/([0-9a-f]{64}\.[a-z]+)?$/;
/** The only objects a replay may delete. Never masters/ordered/ or ops/. */
const OBJECT_RE = /^(recipes|previews|masters\/draft)\/[A-Za-z0-9_.-]+(\/|\.[a-z0-9.]+)?$/;

export interface LedgerEntry {
  kind: SubjectKind;
  id: string;
  deleted_at: number;
}
export interface ReplayResult {
  dry_run: boolean;
  entries: number;
  /** Ledger subjects that were back when the replay started, by kind. */
  found: Partial<Record<SubjectKind, number>>;
  accounts_deleted: number;
  /** Personal data gone; the account row stays while an order needs it. */
  accounts_kept_for_orders: number;
  orders_to_review: string[];
  /** Kept pieces with no ledger entry whose recipe object is gone. Listed,
   *  not deleted: only a deletion from before pieces had their own entry, or a
   *  lost object, looks like this. */
  pieces_without_recipe: string[];
  /** `kind:id` still present after an executed run. Empty when it is done. */
  remaining: string[];
}

/** Ledger entries at or after `after`, oldest first. An unreadable entry throws: skipping it would leave data back. */
export async function readLedger(bucket: R2Bucket, after: number): Promise<LedgerEntry[]> {
  const firstDay = new Date(after * 1000).toISOString().slice(0, 10).replaceAll("-", "/");
  const out = new Map<string, LedgerEntry>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: LEDGER_PREFIX, cursor });
    for (const o of page.objects) {
      if (o.key.slice(LEDGER_PREFIX.length, LEDGER_PREFIX.length + 10) < firstDay) continue;
      const body = await bucket.get(o.key);
      let e: { subject_kind?: unknown; subject_id?: unknown; deleted_at?: unknown } | null = null;
      try {
        e = body ? JSON.parse(new TextDecoder().decode(await body.arrayBuffer())) : null;
      } catch {
        e = null;
      }
      if (!e || !KINDS.includes(e.subject_kind as SubjectKind) || typeof e.subject_id !== "string" || !e.subject_id || !Number.isInteger(e.deleted_at)) throw new Error("ledger_entry_unreadable");
      if ((e.deleted_at as number) < after) continue;
      const k = `${e.subject_kind}:${e.subject_id}`;
      const at = Math.min(e.deleted_at as number, out.get(k)?.deleted_at ?? Infinity);
      out.set(k, { kind: e.subject_kind as SubjectKind, id: e.subject_id, deleted_at: at });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return [...out.values()].sort((a, b) => a.deleted_at - b.deleted_at || (a.kind + a.id < b.kind + b.id ? -1 : 1));
}

async function objectsOf(bucket: R2Bucket, id: string): Promise<string[]> {
  if (!OBJECT_RE.test(id)) throw new Error("ledger_object_not_allowed");
  if (!id.endsWith("/")) return (await bucket.head(id)) ? [id] : [];
  return keysUnder(bucket, id);
}

async function keysUnder(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

async function present(env: Env, e: LedgerEntry): Promise<boolean> {
  const db = env.CONSUMER_DB!;
  const row = async (sql: string, id = e.id) => (await db.prepare(sql).bind(id).first()) !== null;
  switch (e.kind) {
    case "account":
      return row("SELECT 1 AS x FROM accounts WHERE id = ?");
    case "identity":
      return row("SELECT 1 AS x FROM identities WHERE id = ?");
    case "piece":
      return row("SELECT 1 AS x FROM pieces WHERE id = ?");
    case "draft":
      return row("SELECT 1 AS x FROM drafts WHERE draft_id = ?");
    case "order_contact":
      return row("SELECT 1 AS x FROM orders WHERE id = ? AND contact_erased_at IS NULL");
    case "support_photo":
      return row("SELECT 1 AS x FROM support_photos WHERE id = ? AND deleted_at IS NULL");
    case "r2_object":
      if (e.id.startsWith("export:")) return row("SELECT 1 AS x FROM data_exports WHERE id = ?", e.id.slice(7));
      if (ORDERED_GONE_RE.test(e.id)) return false;
      return (await objectsOf(env.CONSUMER_BUCKET!, e.id)).length > 0;
  }
}

export async function replayDeletionLedger(env: Env, opts: { after: number; execute?: boolean; now?: number }): Promise<ReplayResult> {
  if (!env.CONSUMER_DB || !env.CONSUMER_BUCKET) throw new Error("consumer_storage_unbound");
  const db = env.CONSUMER_DB;
  const bucket = env.CONSUMER_BUCKET;
  registerDeletionParticipant(ordersDeletionParticipant); // keepsAccount
  registerDeletionParticipant(piecesDeletionParticipant);
  const now = opts.now ?? nowSeconds();
  const entries = await readLedger(bucket, opts.after);
  const back: LedgerEntry[] = [];
  for (const e of entries) if (await present(env, e)) back.push(e);
  const res: ReplayResult = { dry_run: !opts.execute, entries: entries.length, found: {}, accounts_deleted: 0, accounts_kept_for_orders: 0, orders_to_review: [], pieces_without_recipe: [], remaining: [] };
  for (const e of back) res.found[e.kind] = (res.found[e.kind] ?? 0) + 1;

  // An identity is only ever in the ledger because its account was deleted.
  const accounts = new Set(back.filter((e) => e.kind === "account").map((e) => e.id));
  for (const e of back.filter((x) => x.kind === "identity")) {
    const r = await db.prepare("SELECT account_id FROM identities WHERE id = ?").bind(e.id).first<{ account_id: string }>();
    if (r) accounts.add(r.account_id);
  }
  const terminal = TERMINAL_FOR_RETENTION.map(() => "?").join(",");
  for (const id of accounts) {
    const r = await db.prepare(`SELECT id FROM orders WHERE account_id = ? AND status NOT IN (${terminal}) ORDER BY id`).bind(id, ...TERMINAL_FOR_RETENTION).all<{ id: string }>();
    res.orders_to_review.push(...(r.results ?? []).map((o) => o.id));
  }
  const replayed = new Set(back.filter((e) => e.kind === "piece").map((e) => e.id));
  const pieces = await db.prepare("SELECT p.id, p.account_id, i.recipe_key FROM pieces p JOIN piece_inputs i ON i.piece_id = p.id WHERE p.status = 'kept' ORDER BY p.id").all<{ id: string; account_id: string; recipe_key: string }>();
  if (pieces.results?.length) {
    const recipes = new Set(await keysUnder(bucket, "recipes/"));
    res.pieces_without_recipe = pieces.results.filter((p) => !recipes.has(p.recipe_key) && !replayed.has(p.id) && !accounts.has(p.account_id)).map((p) => p.id);
  }
  if (!opts.execute) return res;

  // The restore rewound this table too: put the original times back first.
  for (let i = 0; i < entries.length; i += 50) {
    await db.batch(
      entries.slice(i, i + 50).map((e) =>
        db.prepare("INSERT OR IGNORE INTO deletion_ledger (id, request_id, subject_kind, subject_id, deleted_at) VALUES (?, NULL, ?, ?, ?)").bind(crypto.randomUUID(), e.kind, e.id, e.deleted_at),
      ),
    );
  }

  const kept = new Set<string>();
  for (const id of accounts) {
    const key = `${REPLAY_KEY_PREFIX}${crypto.randomUUID()}`;
    await db.batch([
      // Past the orders step from the first write on: a request at step 0 or 1
      // would be resumed by the daily job, which would cancel and refund.
      db.prepare("INSERT OR IGNORE INTO deletion_requests (id, account_ref, requested_at, state, step, idempotency_key) VALUES (?, ?, ?, 'requested', 2, ?)").bind(crypto.randomUUID(), id, now, key),
      db.prepare("UPDATE deletion_requests SET step = MAX(step, 2), idempotency_key = ? WHERE account_ref = ? AND state != 'completed'").bind(key, id),
      db.prepare("UPDATE accounts SET deletion_state = 'requested', updated_at = ? WHERE id = ?").bind(now, id),
      db.prepare("UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL").bind(now, id),
      // From the orders step: what it removes besides cancelling.
      db.prepare("DELETE FROM order_grants WHERE account_id = ?").bind(id),
      clearTitlesStatement(db, id),
    ]);
    const { row } = await openRequest(env, id, null);
    // Also from the orders step, and it moves no money: the pieces step below
    // deletes the draft masters, which a paid order may still need.
    await secureOrderedMasters(env, { accountId: id });
    // Also from the orders step (its slot): support requests and photos (#85).
    await supportDeletionParticipant.immediate(env, { accountId: id, requestId: row.id, now });
    const state = await runImmediatePhase(env, row); // steps 3 to 7
    if (state === "completed") res.accounts_deleted++;
    else {
      res.accounts_kept_for_orders++;
      kept.add(id);
    }
  }
  for (const e of back) {
    if (e.kind === "piece") await deletePiece(env, e.id);
    else if (e.kind === "draft") await db.prepare("DELETE FROM drafts WHERE draft_id = ?").bind(e.id).run();
    else if (e.kind === "order_contact") await eraseOrderContact(env, e.id, now);
    else if (e.kind === "support_photo") {
      const p = await db.prepare("SELECT r2_key FROM support_photos WHERE id = ?").bind(e.id).first<{ r2_key: string }>();
      if (p) await bucket.delete(p.r2_key);
      await db.prepare("UPDATE support_photos SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now, e.id).run();
    }
    else if (e.kind === "r2_object" && !e.id.startsWith("export:")) {
      const keys = await objectsOf(bucket, e.id);
      for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
    }
  }
  await eraseIssueText(env); // of the orders erased just above
  for (const e of entries) if (!(e.kind === "account" && kept.has(e.id)) && (await present(env, e))) res.remaining.push(`${e.kind}:${e.id}`);
  return res;
}
