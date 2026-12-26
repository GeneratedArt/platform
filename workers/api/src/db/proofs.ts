// `proofs` queries (REL-308 #54), consumer database only.
export interface ProofRow {
  id: string; piece_id: string; account_id: string; variant_id: string; version: number;
  crop_json: string; crop_hash: string; engine_version: string; master_id: string;
  master_key: string | null; master_sha256: string | null; renderer_version: string | null;
  ack_text_version: string | null; approved_at: number | null; created_at: number;
}
/** A proof with the live state of its master. */
export interface ProofView extends ProofRow {
  style_id: string;
  m_state: "queued" | "rendering" | "ready" | "failed" | "expired";
  m_error_code: string | null; m_width_px: number; m_height_px: number; m_renderer_version: string | null; m_preview_key: string | null;
}

const VIEW = `SELECT p.*, pc.style_id, m.state AS m_state, m.error_code AS m_error_code, m.width_px AS m_width_px, m.height_px AS m_height_px,
  m.renderer_version AS m_renderer_version, m.preview_key AS m_preview_key
  FROM proofs p JOIN master_renders m ON m.id = p.master_id JOIN pieces pc ON pc.id = p.piece_id AND pc.status = 'kept'`;

export function ownedProof(db: D1Database, id: string, pieceId: string, accountId: string) {
  return db.prepare(`${VIEW} WHERE p.id = ? AND p.piece_id = ? AND p.account_id = ?`).bind(id, pieceId, accountId).first<ProofView>();
}
export function proofByCrop(db: D1Database, pieceId: string, variantId: string, cropHash: string, engine: string) {
  return db.prepare(`${VIEW} WHERE p.piece_id = ? AND p.variant_id = ? AND p.crop_hash = ? AND p.engine_version = ?`)
    .bind(pieceId, variantId, cropHash, engine).first<ProofView>();
}
export async function listProofs(db: D1Database, pieceId: string, accountId: string) {
  return (await db.prepare(`${VIEW} WHERE p.piece_id = ? AND p.account_id = ? ORDER BY p.created_at DESC, p.version DESC LIMIT 100`)
    .bind(pieceId, accountId).all<ProofView>()).results;
}

/** Version = MAX(version)+1 for this piece and variant, assigned inside the INSERT. */
export function insertProof(db: D1Database, p: Omit<ProofRow, "version" | "master_key" | "master_sha256" | "renderer_version" | "ack_text_version" | "approved_at">) {
  return db.prepare(`INSERT INTO proofs (id, piece_id, account_id, variant_id, version, crop_json, crop_hash, engine_version, master_id, created_at)
    SELECT ?1, ?2, ?3, ?4, COALESCE(MAX(version), 0) + 1, ?5, ?6, ?7, ?8, ?9 FROM proofs WHERE piece_id = ?2 AND variant_id = ?4`)
    .bind(p.id, p.piece_id, p.account_id, p.variant_id, p.crop_json, p.crop_hash, p.engine_version, p.master_id, p.created_at).run();
}

/**
 * Approve in one statement: copies the facts of the `ready` master and
 * matches zero rows when the master is not ready or the proof is already approved.
 */
export async function approveProof(db: D1Database, id: string, accountId: string, ackVersion: string, now: number): Promise<boolean> {
  const r = await db.prepare(`UPDATE proofs SET
      master_key = (SELECT r2_key FROM master_renders m WHERE m.id = proofs.master_id),
      master_sha256 = (SELECT sha256 FROM master_renders m WHERE m.id = proofs.master_id),
      renderer_version = (SELECT renderer_version FROM master_renders m WHERE m.id = proofs.master_id),
      ack_text_version = ?, approved_at = ?
    WHERE id = ? AND account_id = ? AND approved_at IS NULL
      AND EXISTS (SELECT 1 FROM master_renders m WHERE m.id = proofs.master_id AND m.state = 'ready' AND m.sha256 IS NOT NULL)`)
    .bind(ackVersion, now, id, accountId).run();
  return (r.meta?.changes ?? 0) === 1;
}
