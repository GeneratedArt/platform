// Order rows and statement builders (REL-400 #58). Callers (#59 checkout,
// #60 webhook claim) combine these statements in one db.batch; nothing here
// runs a batch of its own except the small readers.

import type { OrderStatus } from "../orders/state";

import { lineId, type OrderLineInput } from "./orderLines";

export interface OrderRow {
  id: string;
  public_number: string;
  account_id: string;
  piece_id: string | null;
  proof_id: string | null;
  quote_id: string;
  status: OrderStatus;
  resume_status: OrderStatus | null;
  currency: string;
  total_minor: number;
  captured_minor: number;
  refunded_minor: number;
  payment_intent_id: string | null;
  current_attempt_no: number;
  client_idempotency_key: string;
  hold_until: number | null;
  paid_at: number | null;
  cancelled_at: number | null;
  shipped_at: number | null;
  delivered_at: number | null;
  dispute_outcome: "won" | "lost" | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface SnapshotInput {
  variant_id: string;
  product_title: string;
  size_label: string;
  supplier: string;
  supplier_sku: string;
  region: string;
  currency: string;
  item_minor: number;
  shipping_minor: number;
  shipping_method: string;
  tax_behavior: "inclusive";
  total_minor: number;
  delivery_days_min: number | null;
  delivery_days_max: number | null;
  proof_id: string;
  proof_version: number | null;
  crop_json: string | null;
  master_id: string | null;
  master_key: string | null;
  ordered_master_key: string | null;
  master_sha256: string | null;
  master_width_px: number | null;
  master_height_px: number | null;
  master_format: string | null;
  renderer_version: string | null;
  engine_version: string | null;
  ship_to_json: string;
  contact_email: string | null;
  terms_version: string;
  terms_text_sha256: string | null;
  print_consent_event_id: string | null;
  supplier_cost_json: string | null;
}

export interface SnapshotRow extends SnapshotInput {
  order_id: string;
  created_at: number;
  sealed_at: number | null;
  checkout_session_id: string | null;
  payment_intent_id: string | null;
  amount_paid_minor: number | null;
  tax_included_minor: number | null;
}

export type AttemptStatus = "creating" | "open" | "complete" | "expired" | "failed";
export interface CheckoutAttemptRow {
  id: string;
  order_id: string;
  attempt_no: number;
  provider: string;
  session_id: string | null;
  idempotency_key: string;
  status: AttemptStatus;
  expires_at: number | null;
  created_at: number;
  closed_at: number | null;
}

export type JobState =
  | "queued" | "held" | "submitting" | "submitted" | "in_production"
  | "shipped" | "delivered" | "cancel_requested" | "cancelled" | "failed";
export interface ProductionJobRow {
  id: string;
  order_id: string;
  seq: number;
  kind: "original" | "reprint";
  state: JobState;
  attempt: number;
  supplier: string;
  supplier_order_id: string | null;
  address_seq: number;
  artwork_token_hash: string | null;
  tracking_json: string | null;
  last_error_code: string | null;
  created_by: string;
  action_idempotency_key: string | null;
  created_at: number;
  updated_at: number;
}

export type RefundReason = "unfulfillable" | "duplicate_payment" | "cancelled" | "supplier_failure" | "attention_timeout" | "ops";
/**
 * SQL over `orders o` and a row `refunds r`: money is still owed after a refund failed. A failed row
 * is final, so what settles it is a later refund of the same payment that we
 * asked for, refunds made in the provider dashboard for at least its amount, or
 * an operator marking the order refunded, which speaks for the order's own
 * payment and not for a second one. The workbench queue and alert R1 share this.
 */
export const FAILED_REFUND_OWED_SQL = `r.order_id = o.id AND r.state = 'failed'
  AND NOT (o.status = 'refunded' AND r.payment_intent_id IS o.payment_intent_id)
  AND NOT EXISTS (SELECT 1 FROM refunds x WHERE x.payment_intent_id = r.payment_intent_id AND x.id <> r.id AND x.created_at >= r.created_at AND x.requested_by <> 'provider_dashboard' AND x.state IN ('created', 'pending', 'succeeded'))
  AND r.amount_minor > (SELECT COALESCE(SUM(x.amount_minor), 0) FROM refunds x WHERE x.payment_intent_id = r.payment_intent_id AND x.id <> r.id AND x.created_at >= r.created_at AND x.requested_by = 'provider_dashboard' AND x.state IN ('pending', 'succeeded'))`;
export const REFUND_FAILED_OPEN_SQL = `(o.status = 'refund_failed' OR EXISTS (SELECT 1 FROM refunds r WHERE ${FAILED_REFUND_OWED_SQL}))`;

export type RefundState = "created" | "pending" | "succeeded" | "failed" | "cancelled";
export interface RefundRow {
  id: string;
  order_id: string;
  payment_intent_id: string;
  payment_captured_minor: number;
  amount_minor: number;
  /** Set when the refund is for one line (#89). */
  order_line_id?: string | null;
  currency: string;
  reason: RefundReason;
  state: RefundState;
  provider_refund_id: string | null;
  idempotency_key: string;
  dedupe_key: string | null;
  requested_by: string;
  failure_code: string | null;
  created_at: number;
  updated_at: number;
}

const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const newId = (prefix: string) => `${prefix}_${hex(16)}`;

// A job's id comes from its order and sequence, not from chance. The id is the
// supplier's reference and idempotency key, so a job that is made again after
// a database restore finds the order it already has there (#80).
export async function jobIdFor(orderId: string, seq: number): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`job:${orderId}:${seq}`));
  return `job_${[...new Uint8Array(d).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// Non-sequential order number shown to the customer: GA- plus 10 Crockford
// base32 characters (50 bits), no I, L, O or U.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function newPublicNumber(): string {
  const b = crypto.getRandomValues(new Uint8Array(10));
  return "GA-" + [...b].map((x) => CROCKFORD[x & 31]).join("");
}

function insert(db: D1Database, table: string, row: Record<string, unknown>): D1PreparedStatement {
  const cols = Object.keys(row);
  return db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...cols.map((k) => row[k] ?? null));
}

// Order, snapshot, address seq 1 and the creation event (seq 0), together.
export function createOrderStatements(
  db: D1Database,
  input: {
    id: string;
    publicNumber: string;
    accountId: string;
    pieceId: string | null;
    quoteId: string;
    clientIdempotencyKey: string;
    snapshot: SnapshotInput;
    /** What was bought (#89); left out, the snapshot is the one line. */
    lines?: OrderLineInput[];
    now: number;
    // Insert the order only when this order redeemed the quote in the same
    // batch (REL-403 #59). With zero rows inserted, the snapshot insert fails
    // its foreign key and the whole batch rolls back.
    requireRedeemedQuote?: boolean;
    currentAttemptNo?: number;
  },
): D1PreparedStatement[] {
  const s = input.snapshot;
  const lines: OrderLineInput[] = input.lines ?? [{
    proof_id: s.proof_id, piece_id: input.pieceId, variant_id: s.variant_id, product_title: s.product_title, size_label: s.size_label, supplier_sku: s.supplier_sku,
    quantity: 1, unit_amount_minor: s.item_minor, currency: s.currency, proof_version: s.proof_version, crop_json: s.crop_json,
    master_id: s.master_id, master_key: s.master_key, ordered_master_key: s.ordered_master_key, master_sha256: s.master_sha256,
  }];
  const orderRow = {
      id: input.id,
      public_number: input.publicNumber,
      account_id: input.accountId,
      piece_id: input.pieceId,
      proof_id: s.proof_id,
      quote_id: input.quoteId,
      status: "awaiting_payment",
      currency: s.currency,
      total_minor: s.total_minor,
      client_idempotency_key: input.clientIdempotencyKey,
      current_attempt_no: input.currentAttemptNo ?? 0,
      version: 0,
      created_at: input.now,
      updated_at: input.now,
  };
  const cols = Object.keys(orderRow);
  const orderInsert = input.requireRedeemedQuote
    ? db
        .prepare(
          `INSERT INTO orders (${cols.join(", ")}) SELECT ${cols.map(() => "?").join(", ")}
            WHERE EXISTS (SELECT 1 FROM quotes WHERE id = ? AND account_id = ? AND state = 'redeemed' AND redeemed_order_id = ?)`,
        )
        .bind(...cols.map((k) => (orderRow as Record<string, unknown>)[k] ?? null), input.quoteId, input.accountId, input.id)
    : insert(db, "orders", orderRow);
  return [
    orderInsert,
    // Lines first: the snapshot's trigger adds one to an order that has none (0051).
    ...lines.map((l, i) => insert(db, "order_lines", { id: lineId(input.id, i + 1), order_id: input.id, line_no: i + 1, ...l })),
    insert(db, "order_snapshots", { order_id: input.id, ...s, created_at: input.now }),
    insert(db, "order_addresses", { order_id: input.id, seq: 1, ship_to_json: s.ship_to_json, reason: "order_created", actor: "customer", created_at: input.now }),
    insert(db, "order_events", {
      order_id: input.id,
      seq: 0,
      kind: "status_changed",
      from_status: null,
      to_status: "awaiting_payment",
      actor_kind: "customer",
      actor_ref: null,
      detail_json: JSON.stringify({ quote_id: input.quoteId }),
      created_at: input.now,
    }),
  ];
}

// Sealing the snapshot at the paid claim (#60): one UPDATE, once.
export function sealSnapshotStatement(
  db: D1Database,
  input: { orderId: string; checkoutSessionId: string; paymentIntentId: string; amountPaidMinor: number; taxIncludedMinor: number | null; now: number },
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE order_snapshots SET sealed_at = ?, checkout_session_id = ?, payment_intent_id = ?, amount_paid_minor = ?, tax_included_minor = ?
        WHERE order_id = ? AND sealed_at IS NULL`,
    )
    .bind(input.now, input.checkoutSessionId, input.paymentIntentId, input.amountPaidMinor, input.taxIncludedMinor, input.orderId);
}

export function insertAttemptStatement(
  db: D1Database,
  input: { id: string; orderId: string; attemptNo: number; provider: string; now: number },
): D1PreparedStatement {
  return insert(db, "checkout_attempts", {
    id: input.id,
    order_id: input.orderId,
    attempt_no: input.attemptNo,
    provider: input.provider,
    idempotency_key: `checkout:${input.orderId}:${input.attemptNo}`,
    status: "creating",
    created_at: input.now,
  });
}

export function insertJobStatement(
  db: D1Database,
  input: { id: string; orderId: string; seq: number; supplier: string; createdBy: string; addressSeq?: number; actionKey?: string | null; now: number },
): D1PreparedStatement {
  return insert(db, "production_jobs", {
    id: input.id,
    order_id: input.orderId,
    seq: input.seq,
    kind: input.seq === 1 ? "original" : "reprint",
    state: "queued",
    supplier: input.supplier,
    address_seq: input.addressSeq ?? 1,
    created_by: input.createdBy,
    action_idempotency_key: input.actionKey ?? null,
    created_at: input.now,
    updated_at: input.now,
  });
}

export function insertRefundStatement(
  db: D1Database,
  input: Omit<RefundRow, "idempotency_key" | "state" | "provider_refund_id" | "failure_code" | "updated_at">,
): D1PreparedStatement {
  return insert(db, "refunds", { ...input, idempotency_key: `refund:${input.id}`, state: "created", updated_at: input.created_at });
}

// Inbox claim: changes = 1 for the first delivery, 0 for a duplicate.
export function recordWebhookStatement(
  db: D1Database,
  input: { provider: string; eventId: string; type: string; objectId: string | null; now: number },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO webhook_events (provider, event_id, type, object_id, received_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (provider, event_id) DO NOTHING`,
    )
    .bind(input.provider, input.eventId, input.type, input.objectId, input.now);
}

export async function findOrder(db: D1Database, id: string): Promise<OrderRow | null> {
  return db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(id).first<OrderRow>();
}

export async function findSnapshot(db: D1Database, orderId: string): Promise<SnapshotRow | null> {
  return db.prepare(`SELECT * FROM order_snapshots WHERE order_id = ?`).bind(orderId).first<SnapshotRow>();
}

export async function listOrderEvents(db: D1Database, orderId: string) {
  const r = await db.prepare(`SELECT * FROM order_events WHERE order_id = ? ORDER BY seq`).bind(orderId).all();
  return r.results;
}
