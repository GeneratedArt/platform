// REL-505 (#84): the notification outbox.
// `notificationStatement` returns the INSERT for the caller's own batch,
// guarded on the state change having applied (`guard`). `drainOutbox`
// claims a due row (pending -> sending), sends it through the registered
// order mailer (#33 adapter), and marks it. Delivery is at-least-once: a
// crash after the provider accepted and before `sent` can repeat one send;
// the adapter dedupes on the idempotency key (the dedupe key).

import type { Env } from "../types";
import { findOrder, findSnapshot } from "../db/orders";
import { orderMailer } from "../orders/mailer";
import { mintStatusLink } from "../orders/links";
import { alert } from "../lib/alerts";
import { commerceLog } from "../lib/commerceLog";
import { MAX_ATTEMPTS, SENDING_LEASE_S, STALE_AFTER_S, disabledKinds, type NoticeKind } from "./kinds";
import { validateNotice } from "./templates";

const newId = () => "ntf_" + [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");

export function notificationStatement(
  db: D1Database,
  n: { orderId: string; kind: NoticeKind; dedupeKey: string; now: number; sendAfter?: number | null },
  guard?: { sql: string; binds: unknown[] },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO notifications (id, order_id, kind, dedupe_key, state, send_after, created_at)
       SELECT ?, ?, ?, ?, 'pending', ?, ? WHERE ${guard?.sql ?? "1 = 1"}
       ON CONFLICT (dedupe_key) DO NOTHING`,
    )
    .bind(newId(), n.orderId, n.kind, n.dedupeKey, n.sendAfter ?? n.now, n.now, ...(guard?.binds ?? []));
}

interface Row {
  id: string;
  order_id: string;
  kind: NoticeKind;
  dedupe_key: string;
  state: string;
  attempts: number;
  send_after: number | null;
}

const BEYOND_PRODUCTION = new Set(["shipped", "delivered"]);
// No "your print is being made" after the order was, or is being, cancelled.
const NOT_PRINTING = new Set(["cancel_requested", "cancelled", "refund_pending", "refunded", "refund_failed", "paid_unfulfillable"]);
const ENDED = new Set(["cancelled", "refund_pending", "refunded", "refund_failed", "needs_attention", "disputed", "paid_unfulfillable", "cancel_requested"]);

// A reason not to send at all, decided at send time.
async function supersededBy(env: Env, r: Row): Promise<string | null> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, r.order_id);
  if (!o) return "no_order";
  if (r.kind === "order_in_production" && BEYOND_PRODUCTION.has(o.status)) return "superseded";
  if (r.kind === "order_in_production" && NOT_PRINTING.has(o.status)) return "cancelled";
  if (r.kind === "order_delivery_check") {
    if (ENDED.has(o.status)) return "cancelled";
    const seq = Number(/:order_delivery_check:(\d+)$/.exec(r.dedupe_key)?.[1] ?? 1);
    const f = await db
      .prepare(`SELECT 1 AS x FROM job_fulfilment f JOIN production_jobs j ON j.id = f.job_id WHERE f.order_id = ? AND j.seq = ? AND f.delivered_basis IN ('carrier', 'supplier') LIMIT 1`)
      .bind(r.order_id, seq)
      .first();
    if (f) return "delivered";
    // "Should have arrived by now" is about one print; a newer one is on its way.
    const again = await db.prepare(`SELECT 1 AS x FROM production_jobs WHERE order_id = ? AND seq > ? AND state NOT IN ('cancelled', 'failed') LIMIT 1`).bind(r.order_id, seq).first();
    if (again) return "reprinted";
  }
  if (r.kind === "order_issue_action_needed") {
    const open = await db.prepare(`SELECT 1 AS x FROM order_attention WHERE order_id = ? AND resolved_at IS NULL AND reason = 'address'`).bind(r.order_id).first();
    if (!open) return "resolved";
  }
  return null;
}

// Codes from the #33 adapter (S06, src/mail/orderMail.ts in #189).
const DEFER_CODES = new Set(["mail_unconfigured", "no_env"]);
const PERMANENT_CODES = new Set(["unknown_template", "bad_param", "unknown_param", "invalid_recipient"]);

export type DrainResult = { sent: number; failed: number; suppressed: number; retried: number; deferred: number };

export async function drainOutbox(env: Env, now = Math.floor(Date.now() / 1000), limit = 25): Promise<DrainResult> {
  const db = env.CONSUMER_DB!;
  const out: DrainResult = { sent: 0, failed: 0, suppressed: 0, retried: 0, deferred: 0 };
  // A row left `sending` by a crash returns to `pending`.
  await db.prepare(`UPDATE notifications SET state = 'pending' WHERE state = 'sending' AND claimed_at < ?`).bind(now - SENDING_LEASE_S).run();
  const due = await db
    .prepare(`SELECT id, order_id, kind, dedupe_key, state, attempts, send_after FROM notifications WHERE state = 'pending' AND COALESCE(send_after, 0) <= ? ORDER BY send_after, created_at LIMIT ?`)
    .bind(now, limit)
    .all<Row>();
  const send = orderMailer();
  const off = disabledKinds(env.NOTIFY_KINDS_DISABLED);
  const suppress = async (r: Row, why: string) => {
    await db.prepare(`UPDATE notifications SET state = 'suppressed', last_error = ? WHERE id = ? AND state IN ('pending', 'sending')`).bind(why, r.id).run();
    commerceLog("notice", { order_id: r.order_id, type: r.kind, state: "suppressed", reason: why }, "info");
    out.suppressed++;
  };
  for (const r of due.results ?? []) {
    if (off.has(r.kind)) {
      await suppress(r, "disabled");
      continue;
    }
    if (r.send_after !== null && now - r.send_after > STALE_AFTER_S) {
      await suppress(r, "stale");
      continue;
    }
    const why = await supersededBy(env, r);
    if (why) {
      await suppress(r, why);
      continue;
    }
    if (!send) {
      out.deferred++; // no adapter registered yet (#33): stays pending
      continue;
    }
    const claim = await db.prepare(`UPDATE notifications SET state = 'sending', attempts = attempts + 1, claimed_at = ? WHERE id = ? AND state = 'pending'`).bind(now, r.id).run();
    if ((claim.meta.changes ?? 0) === 0) continue; // someone else has it
    const o = (await findOrder(db, r.order_id))!;
    const s = (await findSnapshot(db, r.order_id))!;
    let result: { ok: boolean; code?: string; id?: string };
    try {
      const params = validateNotice({
        order_number: o.public_number,
        item_name: s.product_title,
        size_label: s.size_label,
        status_url: await mintStatusLink(env, o.id, now),
        support_url: `${(env.SITE_ORIGIN ?? "https://generatedart.com").replace(/\/+$/, "")}/support/`,
      });
      result = await send({ template: r.kind, idempotencyKey: r.dedupe_key, to: s.contact_email ?? "", params }, env);
    } catch {
      result = { ok: false, code: "send_error" };
    }
    if (result.ok) {
      await db.prepare(`UPDATE notifications SET state = 'sent', sent_at = ?, provider_message_id = ?, last_error = NULL WHERE id = ?`).bind(now, result.id ?? null, r.id).run();
      commerceLog("notice", { order_id: r.order_id, type: r.kind, state: "sent" }, "info");
      out.sent++;
    } else if (result.code === "suppressed") {
      await suppress(r, "recipient_suppressed");
    } else if (result.code && DEFER_CODES.has(result.code)) {
      // Mail not configured in this environment: not an attempt; stays pending
      // at its original time, so the stale rule still applies.
      await db.prepare(`UPDATE notifications SET state = 'pending', attempts = attempts - 1, last_error = ? WHERE id = ?`).bind(result.code, r.id).run();
      out.deferred++;
    } else if (result.code && PERMANENT_CODES.has(result.code)) {
      await db.prepare(`UPDATE notifications SET state = 'failed', last_error = ? WHERE id = ?`).bind(result.code, r.id).run();
      await alert(env, { key: `notification_failed:${r.kind}`, severity: "warn", summary: "notification_failed", fields: { order_id: r.order_id, check: r.kind, error_code: result.code } });
      commerceLog("notice", { order_id: r.order_id, type: r.kind, state: "failed", code: result.code }, "error");
      out.failed++;
    } else if (r.attempts + 1 >= MAX_ATTEMPTS) {
      await db.prepare(`UPDATE notifications SET state = 'failed', last_error = ? WHERE id = ?`).bind((result.code ?? "error").slice(0, 40), r.id).run();
      await alert(env, { key: `notification_failed:${r.kind}`, severity: "warn", summary: "notification_failed", fields: { order_id: r.order_id, check: r.kind } });
      commerceLog("notice", { order_id: r.order_id, type: r.kind, state: "failed" }, "error");
      out.failed++;
    } else {
      const backoff = 60 * 2 ** (r.attempts + 1);
      await db.prepare(`UPDATE notifications SET state = 'pending', send_after = ?, last_error = ? WHERE id = ?`).bind(now + backoff, (result.code ?? "error").slice(0, 40), r.id).run();
      out.retried++;
    }
  }
  return out;
}
