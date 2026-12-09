// The single read a quote needs from proofs (REL-308 #54) and pieces
// (REL-305 #46). DEPENDENT SEAM: neither table exists on main yet. Column
// names follow those issues' data contracts. While the tables are absent the
// read reports `unavailable` and the quote route answers 503 checkout_closed;
// the tests create the tables from test/fixtures/consumer/proofs_pieces.sql.

export interface ProofForQuote {
  proof_id: string;
  piece_id: string;
  variant_id: string;
  approved: boolean;
  is_sample: boolean;
}

export async function loadProofForQuote(
  db: D1Database,
  accountId: string,
  proofId: string,
): Promise<{ status: "found"; proof: ProofForQuote } | { status: "not_found" } | { status: "unavailable" }> {
  try {
    const row = await db
      .prepare(
        `SELECT p.id AS proof_id, p.piece_id, p.variant_id, p.approved_at, pc.is_sample
           FROM proofs p JOIN pieces pc ON pc.id = p.piece_id
          WHERE p.id = ? AND p.account_id = ? AND pc.account_id = ? AND pc.status = 'kept'`,
      )
      .bind(proofId, accountId, accountId)
      .first<{ proof_id: string; piece_id: string; variant_id: string; approved_at: number | null; is_sample: number }>();
    if (!row) return { status: "not_found" };
    return {
      status: "found",
      proof: {
        proof_id: row.proof_id,
        piece_id: row.piece_id,
        variant_id: row.variant_id,
        approved: row.approved_at != null,
        is_sample: row.is_sample === 1,
      },
    };
  } catch (e) {
    if (/no such table/i.test((e as Error)?.message ?? "")) return { status: "unavailable" };
    throw e;
  }
}
