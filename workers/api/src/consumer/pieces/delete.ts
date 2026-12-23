/**
 * REL-305 (#46): piece deletion. Write order: (1) status `deleting`, after
 * which every read is 404; (2) delete the R2 objects (recipe, preview, its
 * small copy and the reserved masters/draft/{id}/ prefix); (3) one D1 batch removes
 * piece_inputs and pieces. A crash between steps is finished by a repeated
 * DELETE or by the retention job (REL-309 #77, rule stuck_pieces).
 *
 * The ledger entry is written before anything is removed, so that a restore
 * of the database (REL-605 #80) deletes the piece again, whoever deleted it:
 * its owner, a disconnect, the account deletion or the guest purge.
 */
import type { Env } from "../../types";
import { deleteRowsStatements, draftMasterPrefix, markDeleting, previewKey, recipeKey, smallPreviewKey } from "../../db/consumer/pieces";
import { recordLedger } from "../../account/deletion";
import { nowSeconds } from "../session";

/** Hooks other modules add for their own objects under a piece (REL-307 masters). */
export type PieceDeleteHook = (env: Env, pieceId: string) => Promise<void>;
const HOOKS: PieceDeleteHook[] = [];
export function registerPieceDeleteHook(fn: PieceDeleteHook): void { if (!HOOKS.includes(fn)) HOOKS.push(fn); }

async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const l = await bucket.list({ prefix, cursor });
    if (l.objects.length) await bucket.delete(l.objects.map((o) => o.key));
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
}

export async function deletePiece(env: Env, pieceId: string): Promise<void> {
  const db = env.CONSUMER_DB!, bucket = env.CONSUMER_BUCKET!;
  const now = nowSeconds();
  await markDeleting(db, pieceId, now);
  await recordLedger(env, null, [{ kind: "piece", id: pieceId }], now);
  for (const h of HOOKS) await h(env, pieceId);
  await bucket.delete([recipeKey(pieceId), previewKey(pieceId), smallPreviewKey(pieceId)]);
  await deletePrefix(bucket, draftMasterPrefix(pieceId));
  await db.batch(deleteRowsStatements(db, pieceId));
}
