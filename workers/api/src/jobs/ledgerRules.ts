// REL-407b (#79): one pure function per mismatch family, on plain objects.
// They only describe differences; the job writes them and nothing else.

import { CLOSED_DISPUTE, type ListedDispute, type ListedRefund, type ProviderDispute, type ProviderPayment } from "../payments/types";
import type { SupplierOrder, SupplierStage } from "../suppliers/types";

export type Severity = "critical" | "warn";
export type MismatchKind =
  | "orphan_charge"
  | "duplicate_charge"
  | "amount_or_currency_mismatch"
  | "missing_payment"
  | "orphan_refund"
  | "missing_refund"
  | "refund_state_mismatch"
  | "refund_sum_exceeds_captured"
  | "dispute_unflagged"
  | "dispute_state_mismatch"
  | "duplicate_supplier_order"
  | "orphan_supplier_order"
  | "missing_supplier_order"
  | "mode_mismatch"
  | "order_status_mismatch"
  | "supplier_state_ahead";

export const SEVERITY: Record<MismatchKind, Severity> = {
  orphan_charge: "critical",
  duplicate_charge: "critical",
  amount_or_currency_mismatch: "critical",
  missing_payment: "critical",
  orphan_refund: "critical",
  missing_refund: "critical",
  refund_state_mismatch: "critical",
  refund_sum_exceeds_captured: "critical",
  dispute_unflagged: "critical",
  dispute_state_mismatch: "critical",
  duplicate_supplier_order: "critical",
  orphan_supplier_order: "critical",
  missing_supplier_order: "critical",
  mode_mismatch: "critical",
  order_status_mismatch: "warn",
  supplier_state_ahead: "warn",
};

type Plain = Record<string, string | number | boolean | null>;
export interface Mismatch {
  kind: MismatchKind;
  severity: Severity;
  provider: "payment" | "supplier";
  dedupe_key: string;
  order_id: string | null;
  job_id: string | null;
  provider_ref: string | null;
  expected: Plain | null;
  actual: Plain | null;
  object_at: number | null;
}

const mk = (kind: MismatchKind, provider: "payment" | "supplier", ref: string, m: Partial<Mismatch>): Mismatch => ({
  kind,
  severity: SEVERITY[kind],
  provider,
  dedupe_key: `${kind}:${provider}:${ref}`,
  order_id: null,
  job_id: null,
  provider_ref: null,
  expected: null,
  actual: null,
  object_at: null,
  ...m,
});

export interface D1Order {
  id: string;
  status: string;
  payment_intent_id: string | null;
  captured_minor: number;
  currency: string;
}
export interface D1Refund {
  id: string;
  order_id: string;
  provider_refund_id: string | null;
  state: string;
  amount_minor: number;
}
export interface D1Job {
  id: string;
  order_id: string;
  state: string;
  supplier_order_id: string | null;
  created_at: number;
}

// Payments: their side to ours, plus amount, currency and mode. `givenBack` is
// what our own refund rows return on this payment: a surplus payment is
// refunded in full without ever becoming an order's payment (#60).
export function checkPayment(p: ProviderPayment, byPi: D1Order | null, byOrderId: D1Order | null, live: boolean, givenBack = 0): Mismatch[] {
  const out: Mismatch[] = [];
  const at = p.created;
  if (p.livemode !== live) out.push(mk("mode_mismatch", "payment", p.id, { provider_ref: p.id, expected: { livemode: live }, actual: { livemode: p.livemode }, object_at: at }));
  if (p.status !== "succeeded") return out;
  if (!byPi) {
    if (givenBack >= p.amountMinor) return out;
    if (byOrderId && byOrderId.payment_intent_id && byOrderId.payment_intent_id !== p.id)
      out.push(mk("duplicate_charge", "payment", p.id, { order_id: byOrderId.id, provider_ref: p.id, expected: { payment_intent: byOrderId.payment_intent_id }, actual: { payment_intent: p.id, amount_minor: p.amountMinor }, object_at: at }));
    else out.push(mk("orphan_charge", "payment", p.id, { order_id: byOrderId?.id ?? null, provider_ref: p.id, actual: { amount_minor: p.amountMinor, currency: p.currency }, object_at: at }));
    return out;
  }
  if (byPi.captured_minor !== p.amountMinor || byPi.currency.toUpperCase() !== p.currency.toUpperCase())
    out.push(mk("amount_or_currency_mismatch", "payment", p.id, { order_id: byPi.id, provider_ref: p.id, expected: { amount_minor: byPi.captured_minor, currency: byPi.currency }, actual: { amount_minor: p.amountMinor, currency: p.currency }, object_at: at }));
  if (byPi.status === "awaiting_payment")
    out.push(mk("order_status_mismatch", "payment", p.id, { order_id: byPi.id, provider_ref: p.id, expected: { status: "paid" }, actual: { status: byPi.status }, object_at: at }));
  return out;
}

const REFUND_MAP: Record<string, string> = { succeeded: "succeeded", failed: "failed", canceled: "failed", pending: "pending", requires_action: "pending" };
const D1_REFUND_MAP: Record<string, string> = { succeeded: "succeeded", failed: "failed", cancelled: "failed", pending: "pending", created: "pending" };

export function checkRefund(r: ListedRefund, row: D1Refund | null, live: boolean): Mismatch[] {
  const out: Mismatch[] = [];
  if (r.livemode !== live) out.push(mk("mode_mismatch", "payment", r.id, { provider_ref: r.id, expected: { livemode: live }, actual: { livemode: r.livemode }, object_at: r.created }));
  if (!row) {
    if (r.status === "succeeded" || r.status === "pending")
      out.push(mk("orphan_refund", "payment", r.id, { provider_ref: r.id, actual: { amount_minor: r.amountMinor, status: r.status }, object_at: r.created }));
    return out;
  }
  if (REFUND_MAP[r.status] !== D1_REFUND_MAP[row.state] || r.amountMinor !== row.amount_minor)
    out.push(mk("refund_state_mismatch", "payment", r.id, { order_id: row.order_id, provider_ref: r.id, expected: { state: row.state, amount_minor: row.amount_minor }, actual: { status: r.status, amount_minor: r.amountMinor }, object_at: r.created }));
  return out;
}

export function checkRefundSum(order: D1Order, providerSucceededMinor: number, at: number | null): Mismatch[] {
  return providerSucceededMinor > order.captured_minor
    ? [mk("refund_sum_exceeds_captured", "payment", order.payment_intent_id ?? order.id, { order_id: order.id, provider_ref: order.payment_intent_id, expected: { max_minor: order.captured_minor }, actual: { refunded_minor: providerSucceededMinor }, object_at: at })]
    : [];
}

export function checkDispute(d: ListedDispute, flagged: boolean, order: D1Order | null, live: boolean): Mismatch[] {
  const out: Mismatch[] = [];
  if (d.livemode !== live) out.push(mk("mode_mismatch", "payment", d.id, { provider_ref: d.id, expected: { livemode: live }, actual: { livemode: d.livemode }, object_at: d.created }));
  if (!flagged) out.push(mk("dispute_unflagged", "payment", d.id, { order_id: order?.id ?? null, provider_ref: d.id, actual: { status: d.status, amount_minor: d.amountMinor }, object_at: d.created }));
  return out;
}

// Payments, refunds and disputes: our side to theirs. The provider does not
// know an id we store, or did not take the money we think it took.
export function checkOurPayment(o: D1Order & { paid_at: number }, p: ProviderPayment | null): Mismatch[] {
  if (p?.status === "succeeded") return []; // its amount is compared from the other side
  return [mk("missing_payment", "payment", o.payment_intent_id!, { order_id: o.id, provider_ref: o.payment_intent_id, expected: { amount_minor: o.captured_minor, currency: o.currency }, actual: { status: p?.status ?? "not_found" }, object_at: o.paid_at })];
}
export function checkOurRefund(r: D1Refund & { created_at: number }, found: boolean): Mismatch[] {
  if (found) return [];
  return [mk("missing_refund", "payment", r.provider_refund_id!, { order_id: r.order_id, provider_ref: r.provider_refund_id, expected: { state: r.state, amount_minor: r.amount_minor }, actual: { status: "not_found" }, object_at: r.created_at })];
}
export function checkOurDispute(d: { id: string; order_id: string; status: string; opened_at: number }, p: ProviderDispute | null): Mismatch[] {
  if (p && !CLOSED_DISPUTE.has(p.status)) return [];
  return [mk("dispute_state_mismatch", "payment", d.id, { order_id: d.order_id, provider_ref: d.id, expected: { status: d.status }, actual: { status: p?.status ?? "not_found" }, object_at: d.opened_at })];
}

const JOB_RANK: Record<string, number> = { submitted: 10, in_production: 20, shipped: 30, delivered: 40 };
const STAGE: Record<SupplierStage, number> = { none: 0, accepted: 10, in_production: 20, shipped: 30, delivered: 40 };
const SUBMITTED = new Set(["submitted", "in_production", "shipped", "delivered"]);

// Ours to theirs: every job we submitted maps to exactly one supplier order.
export function checkJob(job: D1Job, found: SupplierOrder[]): Mismatch[] {
  const live = found.filter((o) => !o.cancelled);
  if (live.length > 1)
    return [mk("duplicate_supplier_order", "supplier", job.id, { order_id: job.order_id, job_id: job.id, provider_ref: live.map((o) => o.id).join(","), expected: { orders: 1 }, actual: { orders: live.length }, object_at: job.created_at })];
  if (SUBMITTED.has(job.state) && found.length === 0)
    return [mk("missing_supplier_order", "supplier", job.id, { order_id: job.order_id, job_id: job.id, provider_ref: job.supplier_order_id, expected: { state: job.state }, actual: { orders: 0 }, object_at: job.created_at })];
  const o = live[0];
  // We closed the job, yet a print is under way for it (e.g. lost in a restore).
  if (o && (job.state === "cancelled" || job.state === "failed"))
    return [mk("orphan_supplier_order", "supplier", o.id, { order_id: job.order_id, job_id: job.id, provider_ref: o.id, expected: { state: job.state }, actual: { stage: o.stage }, object_at: job.created_at })];
  if (o && JOB_RANK[job.state] !== undefined && STAGE[o.stage] > JOB_RANK[job.state])
    return [mk("supplier_state_ahead", "supplier", job.id, { order_id: job.order_id, job_id: job.id, provider_ref: o.id, expected: { state: job.state }, actual: { stage: o.stage }, object_at: job.created_at })];
  return [];
}

// Theirs to ours: every supplier order carries a job id we issued.
export function checkSupplierOrder(o: SupplierOrder & { created: number }, knownJob: boolean): Mismatch[] {
  return knownJob ? [] : [mk("orphan_supplier_order", "supplier", o.id, { provider_ref: o.id, actual: { reference: o.reference, stage: o.stage }, object_at: o.created })];
}
