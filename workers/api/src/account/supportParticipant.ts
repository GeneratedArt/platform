// REL-309 (#77) over the REL-507 (#85) support tables: the "support" deletion
// participant. S02 owns this file; the intake, the ops queue and the photo
// purge (src/support/*) are S04's and are not changed by it.
//
// What a support request holds of a person: the text they typed, a contact
// email (general questions only), photos, and the account and session it was
// sent from.
//
//   - A question that names no order is deleted with the account: the ones
//     sent from it, and the ones that give its verified email as contact.
//   - A request about an order belongs to that order. The link to the account
//     goes at once; the text and photos stay while the order can still need
//     them, and go in the first daily run after its delivery contact is
//     erased. So they follow REPRINT_WINDOW_DAYS and no period of their own.
//   - The row itself stays (reference, category, dates, resolution): the audit
//     log and order_issues point at it.
//
// Text is replaced in order_issues too, where a report made on the order page
// is stored. Nothing here logs or returns text, an address or an object key.
import type { Env } from "../types";
import type { DeletionParticipant, LedgerSubject } from "./deletion";

const ERASED = "[erased]"; // order_issues.description may not be empty
/** Photos, and separately orders, handled per daily run. */
export const SUPPORT_BATCH = 200;

interface PhotoRow {
  id: string;
  r2_key: string;
}

/** Object first, then the row, as src/support/purge.ts does: a run cut short is repeated. */
async function deletePhotos(env: Env, photos: PhotoRow[], now: number): Promise<void> {
  if (photos.length && !env.CONSUMER_BUCKET) throw new Error("bucket_unbound");
  for (const p of photos) {
    await env.CONSUMER_BUCKET!.delete(p.r2_key);
    await env.CONSUMER_DB!.prepare("UPDATE support_photos SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").bind(now, p.id).run();
  }
}

/** One photo a restore brought back (src/account/replay.ts). */
export async function deleteSupportPhoto(env: Env, id: string, now: number): Promise<void> {
  const p = await env.CONSUMER_DB!.prepare("SELECT id, r2_key FROM support_photos WHERE id = ?").bind(id).first<PhotoRow>();
  if (p) await deletePhotos(env, [p], now);
}

/** Text and photos of every order whose delivery contact is erased. */
export async function eraseSupportOfErasedOrders(env: Env, now: number, dryRun = false): Promise<LedgerSubject[]> {
  const db = env.CONSUMER_DB!;
  const photos =
    (
      await db
        .prepare(
          `SELECT p.id, p.r2_key FROM support_photos p JOIN orders o ON o.id = p.order_id
            WHERE o.contact_erased_at IS NOT NULL AND p.deleted_at IS NULL ORDER BY p.created_at, p.id LIMIT ?`,
        )
        .bind(SUPPORT_BATCH)
        .all<PhotoRow>()
    ).results ?? [];
  if (dryRun) return photos.map((p) => ({ kind: "support_photo" as const, id: p.id }));
  await db.batch([
    db.prepare(
      `UPDATE support_requests SET description = '${ERASED}', contact_email = NULL, account_id = NULL, session_hash = NULL
        WHERE description <> '${ERASED}' AND order_id IN (SELECT id FROM orders WHERE contact_erased_at IS NOT NULL)`,
    ),
    db.prepare(
      `UPDATE order_issues SET description = '${ERASED}'
        WHERE description <> '${ERASED}' AND order_id IN (SELECT id FROM orders WHERE contact_erased_at IS NOT NULL)`,
    ),
  ]);
  await deletePhotos(env, photos, now);
  // From the rows, not from this run: a ledger write that was lost is made up.
  const gone = await db
    .prepare(
      `SELECT p.id FROM support_photos p JOIN orders o ON o.id = p.order_id
        WHERE o.contact_erased_at IS NOT NULL AND p.deleted_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM deletion_ledger l WHERE l.subject_kind = 'support_photo' AND l.subject_id = p.id)
        ORDER BY p.id LIMIT ?`,
    )
    .bind(SUPPORT_BATCH)
    .all<{ id: string }>();
  return (gone.results ?? []).map((p) => ({ kind: "support_photo", id: p.id }));
}

export const supportDeletionParticipant: DeletionParticipant = {
  name: "support",
  // Step 3: before the identities go (step 6), which say what the email was,
  // and one of the steps a replay after a restore runs again.
  slot: "pieces",
  async immediate(env, { accountId }) {
    const db = env.CONSUMER_DB!;
    await db.batch([
      db
        .prepare(
          `DELETE FROM support_requests WHERE order_id IS NULL AND (account_id = ?1 OR contact_email IN
             (SELECT subject FROM identities WHERE account_id = ?1 AND type = 'email' AND verified_at IS NOT NULL))`,
        )
        .bind(accountId),
      db.prepare("UPDATE support_requests SET account_id = NULL, session_hash = NULL WHERE account_id = ?").bind(accountId),
    ]);
    return { deleted: [] };
  },
  async deferred(env, { now, dryRun }) {
    return { deleted: await eraseSupportOfErasedOrders(env, now, dryRun), released: [] };
  },
};
