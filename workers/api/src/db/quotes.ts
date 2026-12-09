// Quote storage (REL-402 #57). A quote is single-use: `redeemQuote` is the
// only path from open to redeemed and succeeds at most once.

export type QuoteState = "open" | "redeemed" | "expired" | "superseded";

export interface QuoteRow {
  id: string;
  account_id: string;
  proof_id: string;
  piece_id: string;
  variant_id: string;
  region: string;
  supplier_sku: string;
  size_label: string;
  currency: string;
  item_minor: number;
  shipping_minor: number;
  shipping_method: string;
  shipping_source: "table" | "supplier";
  tax_behavior: "inclusive";
  total_minor: number;
  delivery_days_min: number | null;
  delivery_days_max: number | null;
  supplier_quote_status: "ok" | "unavailable";
  supplier_cost_json: string | null;
  ship_to_json: string | null;
  country: string;
  terms_version: string;
  state: QuoteState;
  idempotency_key: string | null;
  created_at: number;
  expires_at: number;
  redeemed_at: number | null;
  redeemed_order_id: string | null;
}

const COLS = [
  "id", "account_id", "proof_id", "piece_id", "variant_id", "region", "supplier_sku", "size_label",
  "currency", "item_minor", "shipping_minor", "shipping_method", "shipping_source", "tax_behavior",
  "total_minor", "delivery_days_min", "delivery_days_max", "supplier_quote_status", "supplier_cost_json",
  "ship_to_json", "country", "terms_version", "state", "idempotency_key", "created_at", "expires_at",
] as const;

// An open quote past its expiry reads as expired without a write.
export function effectiveState(q: Pick<QuoteRow, "state" | "expires_at">, now: number): QuoteState {
  return q.state === "open" && q.expires_at <= now ? "expired" : q.state;
}

export async function findQuote(db: D1Database, id: string): Promise<QuoteRow | null> {
  return db.prepare(`SELECT * FROM quotes WHERE id = ?`).bind(id).first<QuoteRow>();
}

export async function findQuoteByIdempotencyKey(db: D1Database, key: string): Promise<QuoteRow | null> {
  return db.prepare(`SELECT * FROM quotes WHERE idempotency_key = ?`).bind(key).first<QuoteRow>();
}

// Supersede any open quote for the same proof and insert the new one in one
// batch, so `quotes_one_open` never sees two open rows.
export async function insertQuote(db: D1Database, q: Omit<QuoteRow, "redeemed_at" | "redeemed_order_id">): Promise<void> {
  await db.batch([
    db
      .prepare(`UPDATE quotes SET state = 'superseded' WHERE account_id = ? AND proof_id = ? AND state = 'open'`)
      .bind(q.account_id, q.proof_id),
    db
      .prepare(`INSERT INTO quotes (${COLS.join(", ")}) VALUES (${COLS.map(() => "?").join(", ")})`)
      .bind(...COLS.map((k) => (q as Record<string, unknown>)[k] ?? null)),
  ]);
}

// Used by checkout (REL-403 #59). One UPDATE: two concurrent calls cannot
// both see changes = 1.
export async function redeemQuote(
  db: D1Database,
  input: { quoteId: string; accountId: string; orderId: string; now: number },
): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE quotes SET state = 'redeemed', redeemed_at = ?, redeemed_order_id = ?
        WHERE id = ? AND account_id = ? AND state = 'open' AND expires_at > ?`,
    )
    .bind(input.now, input.orderId, input.quoteId, input.accountId, input.now)
    .run();
  return (r.meta?.changes ?? 0) === 1;
}

// Daily: mark lapsed quotes expired, then drop the delivery address from
// any quote that was never redeemed and is older than the retention window.
// A redeemed quote's address lives on in the order snapshot (REL-400 #58).
export async function purgeQuotes(db: D1Database, now: number, addressRetentionS = 7 * 86400): Promise<{ expired: number; scrubbed: number }> {
  const [a, b] = await db.batch([
    db.prepare(`UPDATE quotes SET state = 'expired' WHERE state = 'open' AND expires_at <= ?`).bind(now),
    db
      .prepare(`UPDATE quotes SET ship_to_json = NULL WHERE state <> 'redeemed' AND ship_to_json IS NOT NULL AND created_at <= ?`)
      .bind(now - addressRetentionS),
  ]);
  return { expired: a.meta?.changes ?? 0, scrubbed: b.meta?.changes ?? 0 };
}
