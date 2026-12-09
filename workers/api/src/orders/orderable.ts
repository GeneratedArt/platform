// Everything an order needs from tables other issues own (REL-403 #59).
// DEPENDENT SEAM: proofs (#54), master_renders (#53), pieces (#46) and
// consent_events (#44, PR #122) are not on main yet. Column names follow
// those issues' data contracts. While any table is missing the result is
// `unavailable` and the route answers 503 checkout_closed. Tests create the
// tables from test/fixtures/consumer/proofs_pieces.mjs.

export interface Orderable {
  proof_id: string;
  piece_id: string;
  is_sample: boolean;
  proof_version: number;
  crop_json: string;
  engine_version: string;
  approved: boolean;
  master: {
    id: string;
    key: string;
    sha256: string;
    width_px: number;
    height_px: number;
    format: string;
    renderer_version: string | null;
  } | null; // null when the master is not ready or its hash differs from the approved proof
  print_consent_event_id: string | null;
}

const missingTable = (e: unknown) => /no such table|no such column/i.test((e as Error)?.message ?? "");

export async function loadOrderable(db: D1Database, accountId: string, proofId: string): Promise<{ status: "found"; value: Orderable } | { status: "not_found" } | { status: "unavailable" }> {
  try {
    const row = await db
      .prepare(
        `SELECT p.id, p.piece_id, pc.is_sample, p.version, p.crop_json, p.engine_version, p.approved_at,
                p.master_sha256 AS approved_sha256, p.master_key AS approved_key,
                m.id AS m_id, m.state AS m_state, m.r2_key, m.sha256 AS m_sha256, m.width_px, m.height_px, m.format, m.renderer_version
           FROM proofs p
           JOIN pieces pc ON pc.id = p.piece_id
           LEFT JOIN master_renders m ON m.id = p.master_id
          WHERE p.id = ? AND p.account_id = ? AND pc.account_id = ? AND pc.status = 'kept'`,
      )
      .bind(proofId, accountId, accountId)
      .first<any>();
    if (!row) return { status: "not_found" };
    const consent = await db
      .prepare(
        `SELECT e.id, e.event_type FROM consent_events e JOIN consent_principals p ON p.id = e.principal_id
          WHERE p.account_id = ? AND e.purpose = 'print_and_send_to_printer'
          ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`,
      )
      .bind(accountId)
      .first<{ id: string; event_type: string }>();
    const masterOk =
      row.m_id && row.m_state === "ready" && row.r2_key && row.m_sha256 && row.approved_sha256 === row.m_sha256;
    return {
      status: "found",
      value: {
        proof_id: row.id,
        piece_id: row.piece_id,
        is_sample: row.is_sample === 1,
        proof_version: row.version,
        crop_json: row.crop_json,
        engine_version: row.engine_version,
        approved: row.approved_at != null,
        master: masterOk
          ? { id: row.m_id, key: row.r2_key, sha256: row.m_sha256, width_px: row.width_px, height_px: row.height_px, format: row.format, renderer_version: row.renderer_version }
          : null,
        print_consent_event_id: consent?.event_type === "given" ? consent.id : null,
      },
    };
  } catch (e) {
    if (missingTable(e)) return { status: "unavailable" };
    throw e;
  }
}

export async function verifiedEmail(db: D1Database, accountId: string): Promise<string | null> {
  const r = await db
    .prepare(`SELECT subject FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL ORDER BY verified_at DESC LIMIT 1`)
    .bind(accountId)
    .first<{ subject: string }>();
  return r?.subject ?? null;
}
