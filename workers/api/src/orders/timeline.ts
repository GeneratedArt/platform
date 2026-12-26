// Order timeline (REL-504 #68). `buildTimeline` is pure: every entry has a
// text label, and exactly one entry is `current`. `loadTimeline` reads the
// server state it needs. Never returns a supplier name, supplier order id,
// job id, token or recipe.

import type { Env } from "../types";
import type { OrderRow } from "../db/orders";
import type { OrderStatus } from "./state";

export type TimelineKey = "placed" | "paid" | "production" | "shipped" | "delivered" | "issue" | "cancelled" | "refund";
export type TimelineState = "done" | "current" | "upcoming" | "problem";
export interface TimelineEntry {
  key: TimelineKey;
  state: TimelineState;
  at: number | null;
  label: string;
  detail: string | null;
  until?: number | null; // paid: production starts / cancel possible until
}

export type DeliveryBasis = "carrier" | "supplier" | "estimate";

export interface TimelineInput {
  status: OrderStatus;
  created_at: number;
  paid_at: number | null;
  hold_until: number | null;
  reprint?: boolean;
  production_at: number | null;
  shipment: { carrier: string | null; shipped_at: number | null } | null;
  delivered_at: number | null;
  delivered_basis: DeliveryBasis | null;
  attention: { reason: string; at: number } | null;
  issues_open: { at: number } | null;
  under_review: boolean;
  cancellation: { state: string; at: number } | null;
  refund: { state: "pending" | "done" | "failed"; at: number } | null;
}

export const ESTIMATE_SENTENCE = "Based on the usual delivery time, not on a carrier scan.";
const PRODUCTION_STATUSES = new Set<OrderStatus>(["in_production", "shipped", "delivered"]);
const ENDED = new Set<OrderStatus>(["cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"]);

export function buildTimeline(i: TimelineInput): TimelineEntry[] {
  const paid = i.paid_at !== null;
  const production = paid && (i.production_at !== null || PRODUCTION_STATUSES.has(i.status) || !!i.shipment || i.delivered_at !== null);
  const shipped = !!i.shipment || i.delivered_at !== null || i.status === "shipped" || i.status === "delivered";
  const delivered = i.delivered_at !== null || i.status === "delivered";
  const estimate = i.delivered_basis === "estimate";

  const main: TimelineEntry[] = [
    { key: "placed", state: "done", at: i.created_at, label: "Order placed", detail: null },
    {
      key: "paid",
      state: paid ? "done" : "upcoming",
      at: i.paid_at,
      label: paid ? "Paid" : "Payment",
      detail: paid && i.hold_until !== null && !production ? "Production starts after the cancellation window." : null,
      until: paid ? i.hold_until : null,
    },
    { key: "production", state: production ? "done" : "upcoming", at: i.production_at, label: production ? "In production" : "Production", detail: i.reprint && !shipped ? "We are printing this one again for you." : null },
    {
      key: "shipped",
      state: shipped ? "done" : "upcoming",
      at: i.shipment?.shipped_at ?? null,
      label: shipped ? "Shipped" : "Shipping",
      detail: shipped && i.shipment?.carrier ? `Carrier: ${i.shipment.carrier}` : null,
    },
    {
      key: "delivered",
      state: delivered ? "done" : "upcoming",
      at: i.delivered_at,
      label: delivered ? (estimate ? "Estimated delivered" : "Delivered") : "Delivery",
      detail: delivered && estimate ? ESTIMATE_SENTENCE : null,
    },
  ];

  // An ended order shows only the steps it reached.
  const ended = ENDED.has(i.status) || i.cancellation?.state === "confirmed";
  const steps = ended ? main.filter((e) => e.state === "done") : main;

  const extra: TimelineEntry[] = [];
  if (i.cancellation && i.cancellation.state !== "refused") {
    const done = i.cancellation.state === "confirmed";
    extra.push({ key: "cancelled", state: done ? "done" : "problem", at: i.cancellation.at, label: done ? "Cancelled" : "Cancellation requested", detail: null });
  } else if (i.cancellation?.state === "refused") {
    extra.push({ key: "cancelled", state: "done", at: i.cancellation.at, label: "Cancellation not possible", detail: "Your print was already in production." });
  }
  if (i.status === "paid_unfulfillable") {
    extra.push({ key: "issue", state: "problem", at: i.paid_at, label: "We're looking into it", detail: "We could not start your print. A refund follows." });
  }
  if (i.attention) {
    extra.push({
      key: "issue",
      state: "problem",
      at: i.attention.at,
      label: i.attention.reason === "address" ? "Needs your attention" : "We're looking into it",
      detail: i.attention.reason === "address" ? "Please check your delivery address." : null,
    });
  }
  if (i.issues_open) extra.push({ key: "issue", state: "problem", at: i.issues_open.at, label: "Problem reported", detail: null });
  if (i.under_review) extra.push({ key: "issue", state: "problem", at: null, label: "Under review", detail: null });
  if (i.refund) {
    const label = i.refund.state === "done" ? "Refunded" : i.refund.state === "failed" ? "Refund failed" : "Refund pending";
    extra.push({ key: "refund", state: i.refund.state === "failed" ? "problem" : "done", at: i.refund.at, label, detail: null });
  }

  const all = [...steps, ...extra];
  // Exactly one current: the latest ended-state entry (cancelled or refund)
  // when the order has ended there, else the last reached main step.
  const terminal = ended ? [...extra].reverse().find((e) => (e.key === "refund" || e.key === "cancelled") && e.state === "done") : undefined;
  const target = terminal ?? [...steps].reverse().find((e) => e.state === "done")!;
  target.state = "current";
  return all;
}

// ── loader ─────────────────────────────────────────────────────────────────

export interface ShipmentView {
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null; // https only; otherwise null and show text
  shipped_at: number | null;
}
export interface DeliveryView {
  estimate: { from: number; to: number } | null;
  delivered_at: number | null;
  basis: DeliveryBasis | null;
}

export function safeTrackingUrl(u: string | null): string | null {
  if (!u) return null;
  try {
    const p = new URL(u);
    return p.protocol === "https:" && !p.username && !p.password ? p.toString() : null;
  } catch {
    return null;
  }
}

const DAY = 86_400;

export async function loadTimeline(
  env: Env,
  o: OrderRow,
  extra: { issues_open?: number | null; under_review: boolean; refunds: { state: "pending" | "done" | "failed"; created_at: number }[]; delivery_days: { min: number | null; max: number | null } },
): Promise<{ timeline: TimelineEntry[]; shipments: ShipmentView[]; delivery: DeliveryView; reprint: { since: number } | null }> {
  const db = env.CONSUMER_DB!;
  // After a reprint the steps are those of the new print, from its start. One
  // that was closed or refused is not being printed: the print before it counts.
  const job = await db
    .prepare(`SELECT id, seq, state, created_at FROM production_jobs WHERE order_id = ? ORDER BY state IN ('cancelled', 'failed'), seq DESC LIMIT 1`)
    .bind(o.id)
    .first<{ id: string; seq: number; state: string; created_at: number }>();
  const reprint = !!job && job.seq > 1 && !["cancelled", "failed"].includes(job.state);
  const [f, prod, ships, att, cx] = await Promise.all([
    db
      .prepare(`SELECT hold_until, delivered_at, delivered_basis FROM job_fulfilment WHERE job_id = ?`)
      .bind(job?.id ?? "")
      .first<{ hold_until: number; delivered_at: number | null; delivered_basis: DeliveryBasis | null }>(),
    db
      .prepare(`SELECT MIN(created_at) AS at FROM order_events WHERE order_id = ? AND kind = 'status_changed' AND to_status = 'in_production' AND created_at >= ?`)
      .bind(o.id, reprint ? job.created_at : 0)
      .first<{ at: number | null }>(),
    db
      .prepare(
        `SELECT s.job_id, s.carrier, s.tracking_number, s.tracking_url, s.shipped_at
           FROM shipments s JOIN production_jobs j ON j.id = s.job_id
          WHERE j.order_id = ? ORDER BY COALESCE(s.shipped_at, s.created_at), s.id`,
      )
      .bind(o.id)
      .all<{ job_id: string; carrier: string | null; tracking_number: string | null; tracking_url: string | null; shipped_at: number | null }>(),
    db
      .prepare(`SELECT reason, opened_at FROM order_attention WHERE order_id = ? AND resolved_at IS NULL ORDER BY opened_at DESC LIMIT 1`)
      .bind(o.id)
      .first<{ reason: string; opened_at: number }>(),
    db
      .prepare(`SELECT state, COALESCE(resolved_at, created_at) AS at FROM order_cancellations WHERE order_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`)
      .bind(o.id)
      .first<{ state: string; at: number }>(),
  ]);
  // The parcel that is on its way; the first print's is no longer awaited.
  const shipments: ShipmentView[] = (ships.results ?? []).filter((s) => s.job_id === job?.id).map((s) => ({
    carrier: s.carrier,
    tracking_number: s.tracking_number,
    tracking_url: safeTrackingUrl(s.tracking_url),
    shipped_at: s.shipped_at,
  }));
  const lastRefund = extra.refunds.length ? extra.refunds[extra.refunds.length - 1] : null;
  const timeline = buildTimeline({
    status: o.status,
    created_at: o.created_at,
    paid_at: o.paid_at ?? null,
    hold_until: reprint ? null : (f?.hold_until ?? null),
    reprint,
    production_at: prod?.at ?? null,
    shipment: shipments[0] ? { carrier: shipments[0].carrier, shipped_at: shipments[0].shipped_at } : null,
    delivered_at: f?.delivered_at ?? null,
    delivered_basis: f?.delivered_basis ?? null,
    attention: att ? { reason: att.reason, at: att.opened_at } : null,
    issues_open: extra.issues_open != null ? { at: extra.issues_open } : null,
    under_review: extra.under_review,
    cancellation: cx ? { state: cx.state, at: cx.at } : null,
    refund: lastRefund ? { state: lastRefund.state, at: lastRefund.created_at } : null,
  });
  const shippedAt = shipments[0]?.shipped_at ?? null;
  const { min, max } = extra.delivery_days;
  const delivery: DeliveryView = {
    estimate: shippedAt !== null && min !== null && max !== null ? { from: shippedAt + min * DAY, to: shippedAt + max * DAY } : null,
    delivered_at: f?.delivered_at ?? null,
    basis: f?.delivered_basis ?? null,
  };
  return { timeline, shipments, delivery, reprint: reprint ? { since: job.created_at } : null };
}
