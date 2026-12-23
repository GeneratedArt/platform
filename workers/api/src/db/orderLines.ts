// Order lines (REL-409 #89): what was bought, one row per approved proof.
// Written with the order and never changed. Every order has at least one.

export interface OrderLineRow {
  id: string;
  order_id: string;
  line_no: number;
  proof_id: string;
  piece_id: string | null;
  variant_id: string;
  product_title: string;
  size_label: string;
  supplier_sku: string;
  quantity: number;
  unit_amount_minor: number;
  currency: string;
  proof_version: number | null;
  crop_json: string | null;
  master_id: string | null;
  master_key: string | null;
  ordered_master_key: string | null;
  master_sha256: string | null;
}
export type OrderLineInput = Omit<OrderLineRow, "id" | "order_id" | "line_no">;

/** Same id for the same line, so a job made again after a restore matches (#80). */
export const lineId = (orderId: string, n: number) => `ol_${orderId.replace(/^ord_/, "")}_${n}`;

export async function orderLines(db: D1Database, orderId: string): Promise<OrderLineRow[]> {
  return (await db.prepare(`SELECT * FROM order_lines WHERE order_id = ? ORDER BY line_no`).bind(orderId).all<OrderLineRow>()).results;
}

/** For the UPDATE that sends a job off: false when a line was refunded after its lines were read. */
export const NO_REFUNDED_LINE = `NOT EXISTS (SELECT 1 FROM production_job_lines p JOIN refunds r ON r.order_line_id = p.order_line_id
  WHERE p.job_id = production_jobs.id AND r.state IN ('created', 'pending', 'succeeded'))`;

const REFUNDED = `EXISTS (SELECT 1 FROM refunds r WHERE r.order_line_id = l.id AND r.state IN ('created', 'pending', 'succeeded'))`;

/** Lines of the order that no refund covers. */
export async function unrefundedLines(db: D1Database, orderId: string): Promise<OrderLineRow[]> {
  return (await db.prepare(`SELECT * FROM order_lines l WHERE l.order_id = ? AND NOT ${REFUNDED} ORDER BY l.line_no`).bind(orderId).all<OrderLineRow>()).results;
}

/**
 * What this job prints. Until it goes to the supplier, a line refunded in the
 * meantime drops out; after that the list is fixed (dropRefundedLines).
 */
export async function jobLines(db: D1Database, jobId: string): Promise<OrderLineRow[]> {
  return (
    await db
      .prepare(
        `SELECT l.* FROM production_job_lines p JOIN order_lines l ON l.id = p.order_line_id JOIN production_jobs j ON j.id = p.job_id
          WHERE p.job_id = ? AND NOT (j.state IN ('queued', 'held') AND ${REFUNDED}) ORDER BY l.line_no`,
      )
      .bind(jobId)
      .all<OrderLineRow>()
  ).results;
}

/** Fixes the list jobLines returned. Goes first in the batch that sends the job off, and does nothing once another caller has. */
export function fixJobLines(db: D1Database, jobId: string, lines: { id: string; asset_hash: string | null }[]): D1PreparedStatement[] {
  const waiting = `EXISTS (SELECT 1 FROM production_jobs j WHERE j.id = production_job_lines.job_id AND j.state IN ('queued', 'held'))`;
  return [
    db
      .prepare(`DELETE FROM production_job_lines WHERE job_id = ? AND order_line_id NOT IN (${lines.map(() => "?").join(", ")}) AND ${waiting}`)
      .bind(jobId, ...lines.map((l) => l.id)),
    ...lines.map((l) => db.prepare(`UPDATE production_job_lines SET asset_token_hash = ? WHERE job_id = ? AND order_line_id = ? AND ${waiting}`).bind(l.asset_hash, jobId, l.id)),
  ];
}
