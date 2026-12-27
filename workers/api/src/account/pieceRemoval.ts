// REL-309 (#77): the one way to delete a piece while its account lives on.
// Used by DELETE /v1/pieces/:id, by the withdrawal of keep_recipe and by the
// daily job, which also finishes a disconnect (connect/disconnect.ts). Orders come first:
//   1. an unpaid order's checkout is expired at the provider and the order
//      cancelled, so nobody can pay for a piece that is gone;
//   2. a paid order that has not copied its print file yet copies it now.
// If either cannot be done the piece stays, and the caller says so.
import type { Env } from "../types";
import { deletePiece } from "../consumer/pieces/delete";
import { closePieceCheckouts, secureOrderedMasters } from "./orderParticipant";

export type PieceRemoval = "deleted" | "payment_in_progress" | "deferred_live_order";

export async function removePiece(env: Env, pieceId: string): Promise<PieceRemoval> {
  if ((await closePieceCheckouts(env, pieceId)) === "payment_in_progress") return "payment_in_progress";
  const { unsecured } = await secureOrderedMasters(env, { pieceId });
  if (unsecured.length) return "deferred_live_order";
  await deletePiece(env, pieceId);
  return "deleted";
}

/** Every piece of an account. One that cannot go yet does not stop the rest;
 *  the daily job (withdrawn_pieces, disconnected_pieces) tries it again. */
export async function removePieces(env: Env, pieceIds: string[]): Promise<{ deleted: number; deferred: number }> {
  const out = { deleted: 0, deferred: 0 };
  for (const id of pieceIds) {
    const r = await removePiece(env, id).catch(() => "failed" as const);
    if (r === "deleted") out.deleted += 1;
    else out.deferred += 1;
  }
  return out;
}
