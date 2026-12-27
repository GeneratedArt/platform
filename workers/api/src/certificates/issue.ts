// REL-508 (#86): certificate ids and the issue and revoke statements.
// Id: 'GA-C-' + 16 Crockford base32 characters from the CSPRNG + 1 check
// character. It is not a function of the order, piece, recipe or any hash.
import type { Env } from "../types";

const CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const EXAMPLE_PREFIX = "GA-EXAMPLE-C-";
export const CERT_RE = /^GA-C-[0-9A-HJKMNP-TV-Z]{17}$/;

export const certificatesEnabled = (env: Env) => env.CERTIFICATES_ENABLED === "1";

// Check character, version 2 (issued from #259 on): a Damm-style check over
// GF(32) (field polynomial x^5 + x^2 + 1): s -> 2*s XOR v for each
// character, check = 2*s, so that one more step over the whole id gives 0.
// Multiplying by 2 is a bijection and 2 XOR 1 = 3 is non-zero, so every
// single-character substitution and every swap of two adjacent different
// characters (check character included) is rejected. It stays in the
// 32-symbol alphabet.
const times2 = (s: number) => (s & 16 ? ((s << 1) ^ 0b100101) & 31 : s << 1);
function checkV2(body: string): string {
  let s = 0;
  for (const ch of body) s = times2(s) ^ CROCK.indexOf(ch);
  return CROCK[times2(s)];
}

// Check character, version 1 (issued before #259), frozen: (s*32 + v) % 31,
// which is a plain digit sum since 32 = 1 mod 31 (misses every adjacent swap
// and 0<->Z). Never used to issue; kept so that an id already persisted and
// printed under it still resolves.
function checkV1(body: string): string {
  let s = 0;
  for (const ch of body) s = (s * 32 + CROCK.indexOf(ch)) % 31;
  return CROCK[s];
}

export function newCertificateId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const b = random(16);
  const body = [...b].map((x) => CROCK[x & 31]).join("");
  return `GA-C-${body}${checkV2(body)}`;
}

// Which check an id carries. Ids hold no version marker, so this dispatches
// by trying version 2, then version 1. Assumptions: every id issued by this
// build is version 2; version 1 ids exist only if a build before #259 issued
// them (CERTIFICATES_ENABLED was unset in every committed config); about one
// body in 32 satisfies both checks and is reported as 2, which is harmless
// because the lookup matches the stored id exactly and never reads the
// version back. 0 = neither.
export function certificateIdVersion(id: unknown): 0 | 1 | 2 {
  if (typeof id !== "string" || !CERT_RE.test(id)) return 0;
  const body = id.slice(5, 21);
  if (checkV2(body) === id[21]) return 2;
  if (checkV1(body) === id[21]) return 1;
  return 0;
}

// A well-formed id as issued now (version 2): the typo test for new ids.
export function validCertificateId(id: unknown): id is string {
  return certificateIdVersion(id) === 2;
}

// Worth a database read: version 2, or a version 1 id that may already be
// persisted. Accepting version 1 never invalidates an issued record; a typo of
// a new id that happens to satisfy version 1 reaches the database, misses and
// gets the same 404 as any unknown id.
export function lookupCertificateId(id: unknown): id is string {
  return certificateIdVersion(id) !== 0;
}

// Joined to the first shipped transition's batch, guarded on that
// transition having applied; ON CONFLICT keeps one per order (repeated
// callbacks, a reprint). None for an order whose own payment went back in
// full; a second payment that was returned does not count (orders/refunds.ts).
export function certificateStatement(db: D1Database, orderId: string, now: number, guard: { sql: string; binds: unknown[] }, id = newCertificateId()): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO certificates (id, order_id, product_name, size_label, paper, order_month, status, issued_at)
       SELECT ?, s.order_id, s.product_title, s.size_label, COALESCE(v.paper, ''), strftime('%Y-%m', o.paid_at, 'unixepoch'), 'valid', ?
         FROM order_snapshots s JOIN orders o ON o.id = s.order_id LEFT JOIN variants v ON v.id = s.variant_id
        WHERE s.order_id = ? AND o.paid_at IS NOT NULL AND ${guard.sql}
          AND (SELECT COALESCE(SUM(r.amount_minor), 0) FROM refunds r WHERE r.payment_intent_id = o.payment_intent_id AND r.state = 'succeeded') < o.captured_minor
          -- #89: a certificate names one print. What an order of several gets is an owner decision.
          AND NOT EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = s.order_id AND (l.line_no > 1 OR l.quantity > 1))
       ON CONFLICT (order_id) DO NOTHING`,
    )
    .bind(id, now, orderId, ...guard.binds);
}

export function revokeStatement(db: D1Database, orderId: string, now: number, reason: "full_refund" | "operator"): D1PreparedStatement {
  return db.prepare(`UPDATE certificates SET status = 'revoked', revoked_at = ?, revoked_reason = ? WHERE order_id = ? AND status = 'valid'`).bind(now, reason, orderId);
}

// For REL-309 (#77) account deletion: titles of the account's orders go
// back to NULL; certificates stay valid.
export function clearTitlesStatement(db: D1Database, accountId: string): D1PreparedStatement {
  return db.prepare(`UPDATE certificates SET public_title = NULL WHERE order_id IN (SELECT id FROM orders WHERE account_id = ?)`).bind(accountId);
}
