// Cart storage (REL-409 #89): one per account, proof ids and quantities only.
// Prices are read from the catalogue each time, never stored here.

export const MAX_LINES = 10; // owner values, #89
export const MAX_QUANTITY = 5;

export interface CartItem {
  proof_id: string;
  quantity: number;
}

/** Lines whose proof is gone (its piece was deleted) are removed on the way. */
export async function readCart(db: D1Database, accountId: string): Promise<(CartItem & { piece_id: string; variant_id: string; approved: boolean })[]> {
  const [, r] = await db.batch<{ proof_id: string; quantity: number; piece_id: string; variant_id: string; approved_at: number | null }>([
    db
      .prepare(
        `DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE account_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM proofs p JOIN pieces pc ON pc.id = p.piece_id WHERE p.id = cart_items.proof_id AND p.account_id = ?1 AND pc.status = 'kept')`,
      )
      .bind(accountId),
    db
      .prepare(
        `SELECT i.proof_id, i.quantity, p.piece_id, p.variant_id, p.approved_at FROM carts c JOIN cart_items i ON i.cart_id = c.id JOIN proofs p ON p.id = i.proof_id
          WHERE c.account_id = ? ORDER BY i.rowid`,
      )
      .bind(accountId),
  ]);
  return r.results.map(({ approved_at, ...i }) => ({ ...i, approved: approved_at !== null }));
}

/** False when the cart already has MAX_LINES other lines. */
export async function putCartItem(db: D1Database, accountId: string, item: CartItem, now: number): Promise<boolean> {
  const id = `cart_${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const r = await db.batch([
    db.prepare(`INSERT INTO carts (id, account_id, updated_at) VALUES (?, ?, ?) ON CONFLICT (account_id) DO UPDATE SET updated_at = excluded.updated_at`).bind(id, accountId, now),
    db
      .prepare(
        `INSERT INTO cart_items (cart_id, proof_id, quantity, added_at)
         SELECT c.id, ?2, ?3, ?4 FROM carts c
          WHERE c.account_id = ?1 AND (SELECT COUNT(*) FROM cart_items i WHERE i.cart_id = c.id AND i.proof_id <> ?2) < ${MAX_LINES}
         ON CONFLICT (cart_id, proof_id) DO UPDATE SET quantity = excluded.quantity`,
      )
      .bind(accountId, item.proof_id, item.quantity, now),
  ]);
  return (r[1].meta.changes ?? 0) > 0;
}

export async function removeCartItem(db: D1Database, accountId: string, proofId: string): Promise<boolean> {
  const r = await db.prepare(`DELETE FROM cart_items WHERE proof_id = ? AND cart_id IN (SELECT id FROM carts WHERE account_id = ?)`).bind(proofId, accountId).run();
  return (r.meta.changes ?? 0) > 0;
}

export const emptyCartStatement = (db: D1Database, accountId: string) =>
  db.prepare(`DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE account_id = ?)`).bind(accountId);

/** SHA-256 over the sorted proof and quantity pairs and the country. */
export async function cartHash(items: CartItem[], country: string): Promise<string> {
  const text = [...items.map((i) => `${i.proof_id}:${i.quantity}`).sort(), country].join("\n");
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// For the UPDATE that redeems a quote. A quote made from the cart is only good
// while the cart still holds exactly its lines, and no quote is good while one
// of its proofs is in another unpaid order.
const MINE = `SELECT i.proof_id, i.quantity FROM cart_items i JOIN carts c ON c.id = i.cart_id WHERE c.account_id = quotes.account_id`;
const THEIRS = `SELECT l.proof_id, l.quantity FROM quote_lines l WHERE l.quote_id = quotes.id`;
export const CART_MATCHES = `(quotes.cart_hash IS NULL OR (NOT EXISTS (${THEIRS} EXCEPT ${MINE}) AND NOT EXISTS (${MINE} EXCEPT ${THEIRS})))`;
export const NO_OPEN_ORDER = `NOT EXISTS (SELECT 1 FROM order_lines ol JOIN orders o ON o.id = ol.order_id
   WHERE o.account_id = quotes.account_id AND o.status = 'awaiting_payment'
     AND (ol.proof_id = quotes.proof_id OR ol.proof_id IN (SELECT l.proof_id FROM quote_lines l WHERE l.quote_id = quotes.id)))`;
