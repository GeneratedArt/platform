// REL-309 (#77) and REL-310 (#94) over the REL-305 (#46, S05) pieces:
// the "pieces" deletion participant and the "pieces" export section.
// Registered from src/index.ts. S06 owns this file; deletion goes through
// S05's deletePiece (which also runs the REL-307 master hooks) and the
// recipe is read through S05's decryptRecipe.
//
// pieces.account_id is `REFERENCES accounts(id) ON DELETE RESTRICT`: without
// this participant, step 7 of DELETE /v1/account (and the guest purge) fails
// on the constraint for any account that kept a piece.
import type { Env } from "../types";
import { deletePiece } from "../consumer/pieces/delete";
import { decryptRecipe } from "../consumer/pieces/crypto";
import { draftMasterPrefix, pieceIdsOf, previewKey, recipeKey, smallPreviewKey } from "../db/consumer/pieces";
import type { DeletionParticipant, LedgerSubject } from "./deletion";
import type { ExportSection } from "./export";

export const piecesDeletionParticipant: DeletionParticipant = {
  name: "pieces",
  slot: "pieces",
  async immediate(env, { accountId }) {
    const ids = await pieceIdsOf(env.CONSUMER_DB!, accountId);
    if (ids.length && !env.CONSUMER_BUCKET) throw new Error("bucket_unbound"); // retried by the daily job
    const deleted: LedgerSubject[] = [];
    for (const id of ids) {
      // Recipe, preview and draft masters go now. An ordered master lives
      // under masters/ordered/{order}/ and stays with its order (#77).
      await deletePiece(env, id);
      deleted.push(
        { kind: "piece", id },
        { kind: "r2_object", id: recipeKey(id) },
        { kind: "r2_object", id: previewKey(id) },
        { kind: "r2_object", id: smallPreviewKey(id) },
        { kind: "r2_object", id: draftMasterPrefix(id) },
      );
    }
    return { deleted };
  },
};

interface PieceExportRow {
  id: string;
  status: string;
  is_sample: number;
  style_id: string;
  engine_version: string;
  created_at: number;
  kept_at: number | null;
  preview_key: string | null;
  source_class: string;
  signal_kind: string;
  duration_band: string;
  coverage_band: string;
  kept_number: string;
  recipe_key: string;
}

function pieceKeys(env: Env) {
  return { 1: env.PIECE_KEY_V1, 2: env.PIECE_KEY_V2 };
}

export const piecesExportSection: ExportSection = {
  name: "pieces",
  async collect(env, { accountId, addFile }) {
    const rows =
      (
        await env
          .CONSUMER_DB!.prepare(
            `SELECT p.id, p.status, p.is_sample, p.style_id, p.engine_version, p.created_at, p.kept_at, p.preview_key,
                    i.source_class, i.signal_kind, i.duration_band, i.coverage_band, i.kept_number, i.recipe_key
               FROM pieces p JOIN piece_inputs i ON i.piece_id = p.id
              WHERE p.account_id = ? AND p.status = 'kept' ORDER BY p.created_at, p.id`,
          )
          .bind(accountId)
          .all<PieceExportRow>()
      ).results ?? [];
    const out: unknown[] = [];
    for (const p of rows) {
      const obj = await env.CONSUMER_BUCKET!.get(p.recipe_key);
      // A missing recipe object fails the build: an export never silently
      // drops a piece (the runner marks it failed and retries).
      if (!obj) throw new Error("recipe_missing");
      const plain = await decryptRecipe(pieceKeys(env), p.id, new Uint8Array(await obj.arrayBuffer()));
      out.push({
        id: p.id,
        style_id: p.style_id,
        engine_version: p.engine_version,
        captured_at: p.kept_at ?? p.created_at,
        kept_number: p.kept_number,
        is_sample: !!p.is_sample,
        provenance: { source_class: p.source_class, signal_kind: p.signal_kind, duration_band: p.duration_band, coverage_band: p.coverage_band },
        provenance_bands: [p.source_class, p.signal_kind, p.duration_band, p.coverage_band],
        recipe: { schema_version: plain.schema_version, points_q16: plain.points_q16 },
        file_n: p.preview_key ? addFile({ kind: "preview", key: p.preview_key, content_type: "image/png" }) : null,
      });
    }
    return out;
  },
};

type ProofExportRow = {
  id: string;
  piece_id: string;
  variant_id: string;
  version: number;
  crop_json: string;
  engine_version: string;
  master_key: string | null;
  master_sha256: string | null;
  renderer_version: string | null;
  approved_at: number | null;
  created_at: number;
};

/** REL-310 (#94) over REL-308 (#54) proofs: every proof the member made,
 *  approved or not. An approved proof offers its bound master image when the
 *  object is still there (an ordered copy lives with its order, not here).
 *  Object keys and master ids never reach the manifest. */
export const proofsExportSection: ExportSection = {
  name: "proofs",
  async collect(env, { accountId, addFile }) {
    const rows =
      (
        await env
          .CONSUMER_DB!.prepare(
            `SELECT id, piece_id, variant_id, version, crop_json, engine_version, master_key, master_sha256,
                    renderer_version, approved_at, created_at
               FROM proofs WHERE account_id = ? ORDER BY created_at, id`,
          )
          .bind(accountId)
          .all<ProofExportRow>()
      ).results ?? [];
    const out: unknown[] = [];
    for (const p of rows) {
      let crop: unknown = null;
      try {
        crop = JSON.parse(p.crop_json);
      } catch {
        crop = null;
      }
      let file_n: number | null = null;
      if (p.approved_at !== null && p.master_key && env.CONSUMER_BUCKET && (await env.CONSUMER_BUCKET.head(p.master_key))) {
        file_n = addFile({ kind: "proof_image", key: p.master_key, content_type: "image/png" });
      }
      out.push({
        id: p.id,
        piece_id: p.piece_id,
        variant_id: p.variant_id,
        version: p.version,
        crop,
        engine_version: p.engine_version,
        approved: p.approved_at !== null,
        approved_at: p.approved_at,
        created_at: p.created_at,
        // Only an approval binds bytes (REL-308): a draft reports none.
        master_sha256: p.approved_at !== null ? p.master_sha256 : null,
        renderer_version: p.approved_at !== null ? p.renderer_version : null,
        file_n,
      });
    }
    return out;
  },
};
