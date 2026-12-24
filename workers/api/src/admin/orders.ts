// REL-509 (#76): workbench queue, order detail, audited order actions and
// the audit list. Actions call the existing order functions (#61 refunds,
// #65 receipt mail, #66 cancel, #67 reprint/resubmit, #68 issues); nothing
// here re-implements them.
//
// Audit model: a money or supplier action first writes a `requested` row
// under the scoped key admin:{action}:{order}:{client_key} (a refund writes
// it in the same D1 batch as its refunds row), then an outcome row
// (`applied` or `failed`) under {key}:outcome. A replay returns the outcome,
// or `pending` while only the requested row exists. Single-step actions
// (note, open_issue, resolve_issue) write one `applied` row in the same batch
// as their change. before/after carry statuses, amounts, ids and field names.

import { NOTICE_KINDS, type NoticeKind } from "../notify/kinds";
import { notificationStatement, drainOutbox } from "../notify/outbox";
import { findOrder, findSnapshot, FAILED_REFUND_OWED_SQL, REFUND_FAILED_OPEN_SQL, type OrderRow } from "../db/orders";
import { auditStatement, auditByKey, newAuditId, type AuditRow } from "../db/audit";
import { refundableMinor, requestRefund, RefundError } from "../orders/refunds";
import { JOB_NOT_SHIPPED, requestCancel, sendCancelledMail } from "../orders/cancel";
import { AttentionError, createReprintJob, lineToRefund, resubmit } from "../orders/attention";
import { orderLines } from "../db/orderLines";
import { sendReceiptMail } from "../orders/receipt";
import { isErasedShipTo } from "../orders/contact";
import { normaliseShipTo, maskPostalCode, type ShipTo } from "../quotes/address";
import { loadCatalog } from "../db/catalog";
import { normaliseOrderNumber } from "../orders/mask";
import { canonicalPublicNumber } from "../orders/lookupAdapters";
import { allowedActions, can, ORDER_ACTIONS, type OrderAction } from "./permissions";
import { type AdminCtx, NO_STORE, denied, gate, keyOk, nowS, primaryRole, readJson, reasonOk } from "./handlers";

const ORDER_RE = /^ord_[0-9a-f]{32}$/;
const NOT_FOUND = { error: "not_found" };
const QUEUES = ["needs_attention", "issues", "refund_failed", "disputed", "stuck", "reconciliation", "all"] as const;
type Queue = (typeof QUEUES)[number];
const STUCK_AFTER_S = 2 * 3600;

const QUEUE_SQL: Record<Exclude<Queue, "reconciliation">, string> = {
  needs_attention: `(o.status = 'needs_attention' OR EXISTS (SELECT 1 FROM order_attention a WHERE a.order_id = o.id AND a.resolved_at IS NULL))`,
  issues: `EXISTS (SELECT 1 FROM order_issues i WHERE i.order_id = o.id AND i.state = 'open')`,
  refund_failed: REFUND_FAILED_OPEN_SQL,
  disputed: `(o.status = 'disputed' OR EXISTS (SELECT 1 FROM disputes d WHERE d.order_id = o.id AND d.closed_at IS NULL))`,
  // Also a refund the provider has not received: the customer was promised
  // money that nobody has sent. An open dispute holds refunds back on purpose.
  stuck: `((o.status IN ('paid', 'in_hold', 'submitting', 'cancel_requested') AND o.updated_at < ?)
           OR (EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.state = 'created' AND r.created_at < ?)
               AND NOT EXISTS (SELECT 1 FROM disputes d WHERE d.order_id = o.id AND d.closed_at IS NULL)))`,
  all: `1 = 1`,
};

function cursorOf(at: number, id: string) {
  return btoa(`${at}:${id}`).replace(/=+$/, "");
}
function parseCursor(c: string | undefined): { at: number; id: string } | null | "bad" {
  if (c === undefined) return null;
  try {
    const m = /^(\d{1,12}):(ord_[0-9a-f]{32})$/.exec(atob(c));
    return m ? { at: Number(m[1]), id: m[2] } : "bad";
  } catch {
    return "bad";
  }
}
// What put an order in its queue: codes, amounts and times, and no typed text.
const DETAIL_SQL: Partial<Record<Queue, { key: string; sql: string }>> = {
  needs_attention: {
    key: "attention",
    sql: `(SELECT json_group_array(json_object('reason', a.reason, 'detail_code', a.detail_code, 'deadline_at', a.deadline_at, 'blocked_at', a.blocked_at)) FROM order_attention a WHERE a.order_id = o.id AND a.resolved_at IS NULL)`,
  },
  issues: {
    key: "issues",
    sql: `(SELECT json_group_array(json_object('type', i.type, 'source', i.source, 'support_ref', i.ref, 'photos', i.photos))
             FROM (SELECT i.type, i.source, r.ref, (SELECT COUNT(*) FROM support_photos p WHERE p.request_id = r.id AND p.deleted_at IS NULL) AS photos
                     FROM order_issues i LEFT JOIN support_requests r ON r.id = (SELECT x.id FROM support_requests x WHERE x.order_id = i.order_id AND x.order_issue_id = i.id ORDER BY x.created_at, x.id LIMIT 1)
                    WHERE i.order_id = o.id AND i.state = 'open' ORDER BY i.created_at, i.id) i)`,
  },
  stuck: {
    key: "refunds_waiting",
    sql: `(SELECT json_group_array(json_object('amount_minor', r.amount_minor, 'currency', r.currency)) FROM refunds r WHERE r.order_id = o.id AND r.state = 'created')`,
  },
  refund_failed: {
    key: "refunds_failed",
    sql: `(SELECT json_group_array(json_object('amount_minor', r.amount_minor, 'currency', r.currency, 'failure_code', r.failure_code, 'failed_at', r.updated_at, 'second_payment', json(iif(r.payment_intent_id IS o.payment_intent_id, 'false', 'true')))) FROM refunds r WHERE ${FAILED_REFUND_OWED_SQL})`,
  },
  disputed: {
    key: "disputes",
    sql: `(SELECT json_group_array(json_object('amount_minor', d.amount_minor, 'currency', d.currency, 'reason_code', d.reason_code, 'status', d.status, 'due_by', d.due_by)) FROM disputes d WHERE d.order_id = o.id AND d.closed_at IS NULL)`,
  },
};
// When the wait began that each queue is about. Those lists are read longest wait first.
const STATUS_SINCE_SQL = `COALESCE((SELECT MAX(e.created_at) FROM order_events e WHERE e.order_id = o.id AND e.to_status = o.status), o.created_at)`;
const SINCE_SQL: Record<Exclude<Queue, "reconciliation">, string> = {
  needs_attention: `COALESCE((SELECT a.opened_at FROM order_attention a WHERE a.order_id = o.id AND a.resolved_at IS NULL), ${STATUS_SINCE_SQL})`,
  issues: `(SELECT MIN(i.created_at) FROM order_issues i WHERE i.order_id = o.id AND i.state = 'open')`,
  refund_failed: `COALESCE((SELECT MIN(r.updated_at) FROM refunds r WHERE ${FAILED_REFUND_OWED_SQL}), ${STATUS_SINCE_SQL})`,
  disputed: `COALESCE((SELECT MIN(d.opened_at) FROM disputes d WHERE d.order_id = o.id AND d.closed_at IS NULL), ${STATUS_SINCE_SQL})`,
  stuck: `MIN(iif(o.status IN ('paid', 'in_hold', 'submitting', 'cancel_requested'), o.updated_at, 9999999999),
              COALESCE((SELECT MIN(r.created_at) FROM refunds r WHERE r.order_id = o.id AND r.state = 'created'), 9999999999))`,
  all: `o.created_at`,
};
/** Part of an order number as typed: no dash or space, O and I read as 0 and 1. At least 4 characters. */
function numberPart(typed: string): string | null {
  const p = typed.replace(/[\s-]/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
  return /^[0-9A-Z]{4,12}$/.test(p) ? p : null;
}
const mask = (name: string) => (name ? `${name.trim()[0] ?? ""}•••` : "•••");

// ── GET /v1/admin/orders ─────────────────────────────────────────────────
export async function adminQueueHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  // A search looks through all orders. It comes in a header, so an order number stays out of every address and access log.
  const typed = c.req.header("x-order-ref");
  const part = typed === undefined ? null : numberPart(typed);
  if (typed !== undefined && !part) return c.json({ error: "invalid_query" }, 400, NO_STORE);
  const queue = (part ? "all" : (c.req.query("queue") ?? "all")) as Queue;
  const limit = Number(c.req.query("limit") ?? 25);
  const cur = parseCursor(c.req.query("cursor"));
  if (!(QUEUES as readonly string[]).includes(queue) || !Number.isInteger(limit) || limit < 1 || limit > 50 || cur === "bad") return c.json({ error: "invalid_query" }, 400, NO_STORE);
  if (queue === "reconciliation") {
    // REL-407b (#79): orders with an open ledger mismatch.
    const rows = await db
      .prepare(
        `SELECT o.id, o.public_number, o.status, o.created_at, s.ship_to_json, MAX(m.severity = 'critical') AS crit
           FROM ledger_mismatches m JOIN orders o ON o.id = m.order_id JOIN order_snapshots s ON s.order_id = o.id
          WHERE m.state = 'open' AND (? IS NULL OR o.created_at < ? OR (o.created_at = ? AND o.id < ?))
          GROUP BY o.id ORDER BY o.created_at DESC, o.id DESC LIMIT ?`,
      )
      .bind(cur?.at ?? null, cur?.at ?? null, cur?.at ?? null, cur?.id ?? null, limit + 1)
      .all<{ id: string; public_number: string; status: string; created_at: number; ship_to_json: string; crit: number }>();
    const now = nowS();
    const list = rows.results ?? [];
    const page = list.slice(0, limit);
    const last = page[page.length - 1];
    return c.json(
      {
        items: page.map((r) => {
          const ship = JSON.parse(r.ship_to_json) as ShipTo;
          return { id: r.id, order_ref: r.public_number, status: r.status, queue, age_minutes: Math.floor((now - r.created_at) / 60), country: ship.country, recipient_masked: mask(ship.name), flags: [r.crit ? "ledger_critical" : "ledger_warn"] };
        }),
        next_cursor: list.length > limit && last ? cursorOf(last.created_at, last.id) : null,
      },
      200,
      NO_STORE,
    );
  }
  const now = nowS();
  const where = QUEUE_SQL[queue];
  const detail = DETAIL_SQL[queue];
  const [after, dir] = queue === "all" ? ["<", "DESC"] : [">", "ASC"];
  const binds: unknown[] = queue === "stuck" ? [now - STUCK_AFTER_S, now - STUCK_AFTER_S] : [];
  const rows = await db
    .prepare(
      `SELECT * FROM (
       SELECT o.id, o.public_number, o.status, o.created_at, s.ship_to_json, ${SINCE_SQL[queue]} AS since,
              (SELECT MIN(d.due_by) FROM disputes d WHERE d.order_id = o.id AND d.closed_at IS NULL) AS due_by,
              EXISTS (SELECT 1 FROM order_attention a WHERE a.order_id = o.id AND a.resolved_at IS NULL) AS f_att,
              EXISTS (SELECT 1 FROM order_issues i WHERE i.order_id = o.id AND i.state = 'open') AS f_issue,
              ${REFUND_FAILED_OPEN_SQL} AS f_rfail,
              EXISTS (SELECT 1 FROM production_jobs j WHERE j.order_id = o.id) AS has_job,
              ${detail?.sql ?? "NULL"} AS detail
         FROM orders o JOIN order_snapshots s ON s.order_id = o.id
        WHERE o.status <> 'awaiting_payment' AND ${where}
          AND (? IS NULL OR instr(replace(o.public_number, '-', ''), ?) > 0))
        WHERE (? IS NULL OR since ${after} ? OR (since = ? AND id ${after} ?))
        ORDER BY since ${dir}, id ${dir} LIMIT ?`,
    )
    .bind(...binds, part, part, cur?.at ?? null, cur?.at ?? null, cur?.at ?? null, cur?.id ?? null, limit + 1)
    .all<{ id: string; public_number: string; status: string; created_at: number; ship_to_json: string; due_by: number | null; f_att: number; f_issue: number; f_rfail: number; since: number; has_job: number; detail: string | null }>();
  const list = rows.results ?? [];
  const page = list.slice(0, limit);
  const last = page[page.length - 1];
  return c.json(
    {
      items: page.map((r) => {
        const ship = JSON.parse(r.ship_to_json) as ShipTo;
        const flags = [r.f_att && "needs_attention", r.f_issue && "issue_open", r.f_rfail && "refund_failed", r.due_by !== null && "dispute_open"].filter(Boolean);
        return {
          id: r.id,
          order_ref: r.public_number,
          status: r.status,
          queue,
          age_minutes: Math.floor((now - r.created_at) / 60),
          country: ship.country,
          recipient_masked: mask(ship.name),
          flags,
          ...(r.due_by !== null ? { dispute_due_by: r.due_by } : {}),
          ...(queue !== "all" ? { waiting_since: r.since } : {}),
          ...(queue === "stuck" ? { has_print_job: !!r.has_job } : {}),
          ...(detail ? { [detail.key]: JSON.parse(r.detail ?? "[]") } : {}),
        };
      }),
      next_cursor: list.length > limit && last ? cursorOf(last.since, last.id) : null,
    },
    200,
    NO_STORE,
  );
}

// The support role reads the notes of the support role only: an admin sees the
// full address and may have typed it. In those, the known details are blanked
// too, in the spellings people use. This cannot find an address we do not know.
const APOSTROPHE = "['\u2018\u2019\u02bc`\u00b4]?";
function spellings(value: string): string {
  return [...value.normalize("NFC").replace(/stra(?:ß|ss)e|str\.|str(?!\p{L})/giu, "\u0001").replace(/ß/g, "ss").replace(/ss/gi, "\u0002").replace(/[\s-]+/g, " ")]
    .map((ch) => {
      if (ch === "\u0001") return "str(?:a(?:ß|ss)e|\\.)?";
      if (ch === "\u0002") return "(?:ß|ss)";
      if (ch === " ") return "[\\s-]*";
      if (/['\u2018\u2019\u02bc`\u00b4]/.test(ch)) return APOSTROPHE;
      const plain = ch.normalize("NFD")[0];
      return plain === ch ? ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : `(?:${ch}|${plain}e?)`;
    })
    .join("");
}
function hideContact(email: string | null, ships: ShipTo[]): (text: string) => string {
  const street = (line = "") => line.replace(/^\d\S*\s+|\s+\d.*$/g, ""); // without the house number, wherever that stands
  const own = ships.flatMap((s) => [s.name, s.line1, street(s.line1), s.line2, ...(s.name ?? "").split(/\s+/)]);
  const parts = [...new Set([email, ...own])].filter((v): v is string => (v?.match(/[\p{L}\p{N}]/gu)?.length ?? 0) > 1).sort((a, b) => b.length - a.length);
  const codes = ships.filter((s) => s.postal_code).map((s) => [...s.postal_code.replace(/[\s-]/g, "")].join("[\\s-]*"));
  const known = [...parts.map(spellings), ...codes].join("|");
  const re = new RegExp(`[^\\s@<>,;:()]+@[^\\s@<>,;:()]+${known ? `|(?<![\\p{L}\\p{N}])(?:${known})(?![\\p{L}\\p{N}])` : ""}`, "giu");
  return (text) => text.normalize("NFC").replace(re, "•••");
}

// ── GET /v1/admin/orders/:id ─────────────────────────────────────────────
export async function adminOrderHandler(c: AdminCtx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const id = c.req.param("id") ?? "";
  if (!ORDER_RE.test(id)) return c.json(NOT_FOUND, 404, NO_STORE);
  const o = await findOrder(db, id);
  if (!o) return c.json(NOT_FOUND, 404, NO_STORE);
  const snap = (await findSnapshot(db, id))!;
  const op = c.get("operator");
  const isAdmin = op.roles.includes("admin");
  const [events, refunds, dispute, jobs, issues, addrs, attention, support, notes, refundable] = await Promise.all([
    db.prepare(`SELECT seq, kind, from_status, to_status, actor_kind, created_at FROM order_events WHERE order_id = ? ORDER BY seq`).bind(id).all(),
    db.prepare(`SELECT id, amount_minor, state, reason, created_at FROM refunds WHERE order_id = ? ORDER BY created_at, id`).bind(id).all(),
    db.prepare(`SELECT status, due_by FROM disputes WHERE order_id = ? ORDER BY closed_at IS NULL DESC, rowid DESC LIMIT 1`).bind(id).first(),
    db
      .prepare(
        `SELECT j.seq, j.kind, j.state, j.supplier_order_id AS supplier_ref,
                (SELECT json_object('carrier', s.carrier, 'tracking_number', s.tracking_number, 'shipped_at', s.shipped_at)
                   FROM shipments s WHERE s.job_id = j.id ORDER BY s.created_at LIMIT 1) AS tracking
           FROM production_jobs j WHERE j.order_id = ? ORDER BY j.seq`,
      )
      .bind(id)
      .all<{ seq: number; kind: string; state: string; supplier_ref: string | null; tracking: string | null }>(),
    db.prepare(`SELECT id, type, state, source, description, created_at, closed_at FROM order_issues WHERE order_id = ? ORDER BY created_at, id`).bind(id).all(),
    db.prepare(`SELECT ship_to_json FROM order_addresses WHERE order_id = ? ORDER BY seq DESC`).bind(id).all<{ ship_to_json: string }>(),
    db.prepare(`SELECT reason, detail_code, opened_at, deadline_at, blocked_at FROM order_attention WHERE order_id = ? AND resolved_at IS NULL`).bind(id).first(),
    // Text and photo numbers; a contact email is on the support detail only (#85).
    db
      .prepare(
        `SELECT r.ref, r.category, r.state, r.description, r.created_at,
                (SELECT json_group_array(p.seq) FROM (SELECT seq FROM support_photos WHERE request_id = r.id AND deleted_at IS NULL ORDER BY seq) p) AS photos
           FROM support_requests r WHERE r.order_id = ? ORDER BY r.created_at, r.ref`,
      )
      .bind(id)
      .all<{ photos: string }>(),
    // The text of a note is the reason in its audit row. Who wrote it stays in the audit log.
    db.prepare(`SELECT reason AS text, actor_role AS role, at FROM audit_log WHERE target_kind = 'order' AND target_id = ? AND action = 'note' AND outcome = 'applied' ORDER BY at, rowid`).bind(id).all<{ text: string; role: string; at: number }>(),
    refundableMinor(db, o),
  ]);
  let masterState: "present" | "missing" | "deleted" = "deleted";
  const lines = await orderLines(db, id);
  const keys = lines.map((l) => l.ordered_master_key ?? l.master_key).filter((k): k is string => !!k);
  // "missing" when any print of the order has no file.
  if (keys.length) masterState = env.CONSUMER_BUCKET && !(await Promise.all(keys.map((k) => env.CONSUMER_BUCKET!.head(k)))).includes(null) ? "present" : "missing";
  const ships = [...(addrs.results ?? []), snap].map((a) => JSON.parse(a.ship_to_json) as ShipTo);
  const ship = ships[0];
  const hide = hideContact(snap.contact_email, ships);
  // Once the contact is erased there is nothing left to blank by.
  const erased = [...(addrs.results ?? []), snap].some((a) => isErasedShipTo(a.ship_to_json));
  const noteText = (n: { text: string; role: string }) => (isAdmin ? n.text : n.role === "support" && !erased ? hide(n.text) : null);
  const contact = isAdmin
    ? { email: snap.contact_email, name: ship.name, line1: ship.line1, line2: ship.line2, city: ship.city, region: ship.region, postal_code: ship.postal_code, country: ship.country }
    : { email: null, name: mask(ship.name), city: ship.city, postal_code: ship.postal_code ? maskPostalCode(ship.postal_code) : null, country: ship.country };
  return c.json(
    {
      id: o.id,
      order_ref: o.public_number,
      status: o.status,
      snapshot: {
        product: snap.product_title,
        size_label: snap.size_label,
        amounts_minor: { item: snap.item_minor, shipping: snap.shipping_minor, total: snap.total_minor },
        currency: snap.currency,
        master_state: masterState,
      },
      lines: lines.map((l) => ({ line_no: l.line_no, product: l.product_title, size_label: l.size_label, quantity: l.quantity, unit_minor: l.unit_amount_minor })),
      events: events.results ?? [],
      payment: {
        captured_minor: o.captured_minor,
        refunded_minor: o.refunded_minor,
        refundable_minor: refundable,
        refunds: refunds.results ?? [],
        ...(dispute ? { dispute } : {}),
      },
      jobs: (jobs.results ?? []).map((j) => ({ seq: j.seq, kind: j.kind, state: j.state, supplier_ref: j.supplier_ref, ...(j.tracking ? { tracking: JSON.parse(j.tracking) } : {}) })),
      attention,
      issues: issues.results ?? [],
      notes: (notes.results ?? []).map((n) => ({ ...n, text: noteText(n) })),
      support: can(op.roles, "view_support") ? (support.results ?? []).map((r) => ({ ...r, photos: JSON.parse(r.photos) })) : [],
      contact,
      allowed_actions: allowedActions(op.roles).filter((a) => (ORDER_ACTIONS as readonly string[]).includes(a)),
    },
    200,
    NO_STORE,
  );
}

// ── POST /v1/admin/orders/:id/actions ────────────────────────────────────
type Params = { amount_minor?: unknown; address?: unknown; mail_kind?: unknown; issue_id?: unknown; type?: unknown; without_supplier_cancel?: unknown; line_no?: unknown; line_nos?: unknown };
type Done = { status: 200 | 404 | 409; body: Record<string, unknown> };

function outcomeBody(row: AuditRow | null, requested: AuditRow): Record<string, unknown> {
  if (!row) return { audit_id: requested.id, result: "pending", order_status: null };
  const a = JSON.parse(row.after_json ?? "{}") as Record<string, unknown>;
  return { audit_id: requested.id, result: a.result ?? null, order_status: a.order_status ?? null, ...(a.amount_minor !== undefined ? { amount_minor: a.amount_minor } : {}), ...(row.outcome === "failed" ? { error: a.error ?? "failed" } : {}) };
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  return v;
}
async function requestFingerprint(actor: string, reason: string, params: Params): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([actor, reason, canonical(params)])));
  return [...new Uint8Array(d).slice(0, 12)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function adminActionHandler(c: AdminCtx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const op = c.get("operator");
  const id = c.req.param("id") ?? "";
  if (!ORDER_RE.test(id)) return c.json(NOT_FOUND, 404, NO_STORE);
  const body = await readJson(c);
  if (!body) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const action = body.action as OrderAction;
  if (!(ORDER_ACTIONS as readonly string[]).includes(action)) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const order = await findOrder(db, id);
  if (!order) return c.json(NOT_FOUND, 404, NO_STORE);
  if (!gate(c, action)) return denied(c, action, "order", id, body.reason);
  if (!reasonOk(body.reason)) return c.json({ error: "reason_required" }, 422, NO_STORE);
  if (!keyOk(body.idempotency_key)) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const reason = (body.reason as string).trim();
  const params = (body.params && typeof body.params === "object" && !Array.isArray(body.params) ? body.params : {}) as Params;
  const key = `admin:${action}:${id}:${body.idempotency_key}`;

  // The same key must mean the same request: one operator, reason and params.
  const fp = await requestFingerprint(op.accountId, reason, params);
  const prior = await auditByKey(db, key);
  if (prior && (prior.actor_account_id !== op.accountId || (JSON.parse(prior.before_json ?? "{}") as { request_fp?: string }).request_fp !== fp))
    return c.json({ error: "idempotency_key_reused" }, 409, NO_STORE);
  if (prior) return c.json(prior.outcome === "applied" && ["note", "open_issue", "resolve_issue"].includes(action) ? outcomeBody(prior, prior) : outcomeBody(await auditByKey(db, `${key}:outcome`), prior), 200, NO_STORE);

  const now = nowS();
  const base = { at: now, actorAccountId: op.accountId, actorRole: primaryRole(op.roles), action, targetKind: "order" as const, targetId: id, reason, requestId: c.req.header("cf-ray") ?? null };
  const before = { status: order.status, request_fp: fp };

  // Single-batch actions.
  if (action === "note" || action === "open_issue" || action === "resolve_issue") {
    const r = await singleStep(c, order, action, params, key, base, before);
    return c.json(r.body, r.status, NO_STORE);
  }

  // Validate before the write-ahead row.
  let address: ShipTo | undefined;
  if (action === "resubmit" && params.address !== undefined) {
    const catalog = await loadCatalog(db);
    const rules = new Map(catalog.countries.map((r) => [r.country, r]));
    const a = normaliseShipTo(params.address, (cc) => rules.get(cc) ?? null);
    const snap = (await findSnapshot(db, id))!;
    // Field names and codes only, never the submitted values (#40).
    if (!a.ok) return c.json({ error: "invalid_params", field: "address", fields: a.unknownField ? [{ field: a.unknownField, code: "unknown_field" }] : a.fields }, 422, NO_STORE);
    if (a.value.country !== (JSON.parse(snap.ship_to_json) as ShipTo).country)
      return c.json({ error: "invalid_params", field: "address", fields: [{ field: "country", code: "country_change_not_allowed" }] }, 422, NO_STORE);
    address = a.value;
  }
  if (action === "refund" && params.amount_minor !== undefined && (!Number.isInteger(params.amount_minor) || (params.amount_minor as number) <= 0)) return c.json({ error: "invalid_params", field: "amount_minor" }, 422, NO_STORE);
  const badLine = (v: unknown) => !Number.isInteger(v) || (v as number) < 1;
  if (params.line_no !== undefined && (action !== "refund" || params.amount_minor !== undefined || badLine(params.line_no))) return c.json({ error: "invalid_params", field: "line_no" }, 422, NO_STORE);
  if (params.line_nos !== undefined && (action !== "reprint" || !Array.isArray(params.line_nos) || !params.line_nos.length || params.line_nos.some(badLine))) return c.json({ error: "invalid_params", field: "line_nos" }, 422, NO_STORE);
  if (params.line_no !== undefined && !(await orderLines(db, id)).some((l) => l.line_no === params.line_no)) return c.json({ error: "invalid_params", field: "line_no" }, 422, NO_STORE);
  if (action === "resend_mail" && params.mail_kind !== "receipt" && params.mail_kind !== "cancelled" && !(NOTICE_KINDS as readonly unknown[]).includes(params.mail_kind)) return c.json({ error: "invalid_params", field: "mail_kind" }, 422, NO_STORE);

  const auditId = newAuditId();
  const requestedRow = (extraBefore: Record<string, string | number | null | boolean> = {}) =>
    auditStatement(db, { ...base, id: auditId, before: { ...before, ...extraBefore }, after: null, outcome: "requested", idempotencyKey: key }).stmt;
  const finish = async (outcome: "applied" | "failed", after: Record<string, string | number | null | boolean>, status: Done["status"], extra: Record<string, unknown> = {}): Promise<Done> => {
    const o = (await findOrder(db, id))!;
    const a = { ...after, order_status: o.status };
    await auditStatement(db, { ...base, at: nowS(), before, after: a, outcome, idempotencyKey: `${key}:outcome` }).stmt.run();
    return { status, body: { audit_id: auditId, result: after.result ?? null, order_status: o.status, ...(after.amount_minor !== undefined ? { amount_minor: after.amount_minor } : {}), ...extra } };
  };

  let amount = 0;
  let lineId: string | null = null;
  let cancelFirst = false;
  if (action === "refund") {
    if (order.status === "disputed") return c.json({ error: "dispute_open" }, 409, NO_STORE);
    const remaining = await refundableMinor(db, order);
    // One line of the order (#89). A second request answers with the refund that stands.
    const line = params.line_no === undefined ? null : await lineToRefund(db, id, params.line_no as number);
    if (line?.prior) return c.json({ error: "line_already_refunded" }, 409, NO_STORE);
    lineId = line?.lineId ?? null;
    amount = line?.amountMinor ?? (params.amount_minor as number | undefined) ?? remaining;
    if (amount <= 0 || amount > remaining) return c.json({ error: "invalid_params", field: "amount_minor" }, 422, NO_STORE);
    // A full refund of a print that has not left yet goes through the cancel
    // (#66), so the order is never both refunded and printed. An operator can
    // refund past a known supplier order with without_supplier_cancel.
    const job = await db.prepare(`SELECT state, supplier_order_id FROM production_jobs WHERE order_id = ? ORDER BY seq DESC LIMIT 1`).bind(id).first<{ state: string; supplier_order_id: string | null }>();
    cancelFirst = amount === remaining && !!job && JOB_NOT_SHIPPED.has(job.state) && !(job.supplier_order_id && params.without_supplier_cancel === true);
  }
  // Refund: the requested row commits with the refunds row.
  if (action === "refund" && !cancelFirst) {
    let refund;
    try {
      refund = await requestRefund(env, {
        orderId: id,
        amountMinor: amount,
        reason: "ops",
        requestedBy: `ops:${op.accountId}`.slice(0, 60),
        dedupeKey: key,
        orderLineId: lineId,
        withStatements: (refundId) => [
          db
            .prepare(
              `INSERT INTO audit_log (id, at, actor_account_id, actor_role, action, target_kind, target_id, reason, before_json, after_json, outcome, idempotency_key, request_id)
               SELECT ?, ?, ?, ?, 'refund', 'order', ?, ?, ?, ?, 'requested', ?, ? WHERE EXISTS (SELECT 1 FROM refunds WHERE id = ?)`,
            )
            .bind(auditId, now, op.accountId, base.actorRole, id, reason, JSON.stringify({ ...before, refunded_minor: order.refunded_minor }), JSON.stringify({ refund_id: refundId, amount_minor: amount }), key, base.requestId, refundId),
        ],
      });
    } catch (e) {
      if (e instanceof RefundError) {
        const code = e.code === "dispute_open" ? "dispute_open" : "invalid_state";
        return c.json({ error: code, detail: e.code }, 409, NO_STORE);
      }
      if (/UNIQUE/i.test(String((e as Error).message))) {
        const p = await auditByKey(db, key);
        if (p) return c.json(outcomeBody(await auditByKey(db, `${key}:outcome`), p), 200, NO_STORE);
      }
      throw e;
    }
    // A parallel duplicate got the same refunds row back from the dedupe key.
    const mine = await auditByKey(db, key);
    if (mine && mine.id !== auditId) return c.json(outcomeBody(await auditByKey(db, `${key}:outcome`), mine), 200, NO_STORE);
    if (refund.state === "created") return c.json({ error: "provider_error", audit_id: auditId }, 502, NO_STORE);
    if (refund.state === "failed") {
      // Stopped (the provider had refunded something we did not know) or refused.
      const f = await finish("failed", { result: "refund_failed", refund_id: refund.id, error: refund.failure_code ?? "refund_failed" }, 409, { error: "invalid_state", detail: refund.failure_code ?? "refund_failed" });
      return c.json(f.body, f.status, NO_STORE);
    }
    const r = await finish("applied", { result: "refund_requested", refund_id: refund.id, amount_minor: amount }, 200);
    return c.json(r.body, r.status, NO_STORE);
  }

  // Write-ahead for the rest.
  try {
    await requestedRow().run();
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error).message))) {
      const p = await auditByKey(db, key);
      if (p) return c.json(outcomeBody(await auditByKey(db, `${key}:outcome`), p), 200, NO_STORE);
    }
    throw e;
  }

  let r: Done;
  try {
    switch (action) {
      case "refund":
      case "cancel": {
        const x = await requestCancel(env, id, "ops", key, "ops", now);
        if (x.outcome === "cancelled" && x.refund?.state === "refund_failed") r = await finish("failed", { result: "refund_failed", error: "refund_failed" }, 409, { error: "invalid_state", detail: "refund_failed" });
        else if (x.outcome === "cancelled") r = await finish("applied", { result: action === "refund" ? "refund_requested" : "cancelled", ...(x.refund ? { amount_minor: x.refund.amount_minor } : {}) }, 200);
        else if (x.outcome === "cancel_pending") r = await finish("applied", { result: "cancel_pending" }, 200);
        else if (x.outcome === "refused") r = await finish("failed", { result: "refused", error: x.reason }, 409, { error: x.reason === "dispute_open" ? "dispute_open" : "cancel_refused", detail: x.reason });
        else r = await finish("failed", { result: x.outcome, error: "invalid_state" }, 409, { error: "invalid_state" });
        break;
      }
      case "reprint": {
        const job = await createReprintJob(env, id, key, now, params.line_nos as number[] | undefined);
        r = await finish("applied", { result: "reprinted", job_seq: job.seq }, 200);
        break;
      }
      case "resubmit": {
        await resubmit(env, id, { address, by: "ops", actionId: auditId, ...(address ? { addressKey: key } : {}) }, now);
        r = await finish("applied", { result: "resubmitted", address_changed: !!address }, 200);
        break;
      }
      default: {
        // resend_mail: re-drive undelivered mail; the adapter dedupes.
        if ((NOTICE_KINDS as readonly unknown[]).includes(params.mail_kind)) {
          // #84: a fresh outbox row per audited resend; the drain sends it.
          const kind = params.mail_kind as NoticeKind;
          await db.batch([notificationStatement(db, { orderId: id, kind, dedupeKey: `${id}:${kind}:resend:${auditId}`, now })]);
          await drainOutbox(env, now);
          const row = await db.prepare(`SELECT state FROM notifications WHERE dedupe_key = ?`).bind(`${id}:${kind}:resend:${auditId}`).first<{ state: string }>();
          const st = row?.state ?? "pending";
          r = await finish(st === "failed" ? "failed" : "applied", { result: `${kind}_${st}` }, 200);
        } else if (params.mail_kind === "receipt") {
          await db.prepare(`UPDATE order_mail SET state = 'pending', attempts = 0, last_attempt_at = NULL WHERE order_id = ? AND kind = 'receipt' AND state <> 'sent'`).bind(id).run();
          const s = await sendReceiptMail(env, id, now);
          r = await finish(s === "sent" || s === "already" ? "applied" : "failed", { result: `receipt_${s}` }, s === "not_paid" ? 409 : 200, s === "not_paid" ? { error: "invalid_state" } : {});
        } else {
          const cx = await db.prepare(`SELECT id FROM order_cancellations WHERE order_id = ? AND state = 'confirmed' ORDER BY created_at DESC LIMIT 1`).bind(id).first<{ id: string }>();
          if (!cx) {
            r = await finish("failed", { result: "no_cancellation", error: "invalid_state" }, 409, { error: "invalid_state" });
          } else {
            await db.prepare(`UPDATE order_cancellations SET mail_state = 'pending', mail_attempts = 0 WHERE id = ? AND mail_state <> 'sent'`).bind(cx.id).run();
            const s = await sendCancelledMail(env, cx.id, now);
            r = await finish(s === "sent" || s === "skipped" ? "applied" : "failed", { result: `cancelled_${s}` }, 200);
          }
        }
      }
    }
  } catch (e) {
    if (e instanceof AttentionError) {
      const detail = e.detail ?? e.code;
      const code = detail === "dispute_open" ? "dispute_open" : detail === "already_submitted" ? "already_submitted" : "invalid_state";
      r = await finish("failed", { result: "refused", error: detail }, e.code === "not_found" ? 404 : 409, { error: code, detail });
    } else throw e;
  }
  return c.json(r.body, r.status, NO_STORE);
}

async function singleStep(c: AdminCtx, order: OrderRow, action: "note" | "open_issue" | "resolve_issue", params: Params, key: string, base: Record<string, unknown>, before: Record<string, string>): Promise<Done> {
  const db = c.env.CONSUMER_DB!;
  const now = nowS();
  const auditId = newAuditId();
  const ins = (after: Record<string, string | number | null>, guard: string, guardBinds: unknown[]) =>
    db
      .prepare(
        `INSERT INTO audit_log (id, at, actor_account_id, actor_role, action, target_kind, target_id, reason, before_json, after_json, outcome, idempotency_key, request_id)
         SELECT ?, ?, ?, ?, ?, 'order', ?, ?, ?, ?, 'applied', ?, ? WHERE ${guard}`,
      )
      .bind(auditId, now, base.actorAccountId, base.actorRole, action, order.id, base.reason, JSON.stringify(before), JSON.stringify({ ...after, order_status: order.status }), key, base.requestId, ...guardBinds);
  try {
    if (action === "note") {
      await ins({ result: "noted" }, "1 = 1", []).run();
      return { status: 200, body: { audit_id: auditId, result: "noted", order_status: order.status } };
    }
    if (action === "open_issue") {
      const type = ["damage", "not_received", "address", "other"].includes(params.type as string) ? (params.type as string) : "other";
      const issueId = "iss_" + [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
      await db.batch([
        db
          .prepare(`INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES (?, ?, 'ops', ?, ?, 'open', ?, ?)`)
          .bind(issueId, order.id, type, (base.reason as string).slice(0, 1000), `ops:${key}`, now),
        ins({ result: "issue_opened", issue_id: issueId }, "EXISTS (SELECT 1 FROM order_issues WHERE id = ?)", [issueId]),
      ]);
      return { status: 200, body: { audit_id: auditId, result: "issue_opened", issue_id: issueId, order_status: order.status } };
    }
    const issueId = typeof params.issue_id === "string" ? params.issue_id : "";
    const res = await db.batch([
      db.prepare(`UPDATE order_issues SET state = 'closed', closed_reason = 'resolved', closed_at = ? WHERE id = ? AND order_id = ? AND state = 'open'`).bind(now, issueId, order.id),
      ins({ result: "issue_resolved", issue_id: issueId }, "changes() = 1", []),
    ]);
    if ((res[0].meta.changes ?? 0) === 0) return { status: 409, body: { error: "invalid_state", detail: "issue_not_open" } };
    return { status: 200, body: { audit_id: auditId, result: "issue_resolved", order_status: order.status } };
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error).message))) {
      const p = await auditByKey(db, key);
      if (p) return { status: 200, body: outcomeBody(p, p) };
    }
    throw e;
  }
}

// ── GET /v1/admin/audit ──────────────────────────────────────────────────
export async function adminAuditHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  // The page sends what was typed in a header: an order number stays out of every address and access log.
  const typed = (c.req.header("x-order-ref") ?? c.req.query("target_id"))?.trim();
  const number = typed ? canonicalPublicNumber(normaliseOrderNumber(typed) ?? "") : null;
  const target = number ? ((await db.prepare(`SELECT id FROM orders WHERE public_number = ?`).bind(number).first<{ id: string }>())?.id ?? number) : typed || null;
  const actor = c.req.query("actor");
  const action = c.req.query("action");
  const limit = Number(c.req.query("limit") ?? 50);
  const before = c.req.query("cursor");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (before !== undefined && !/^\d{1,12}:aud_[0-9a-f]{32}$/.test(atobSafe(before)))) return c.json({ error: "invalid_query" }, 400, NO_STORE);
  const [cAt, cId] = before ? atobSafe(before).split(":") : [null, null];
  const rows = await db
    .prepare(
      // A certificate's target is its order's id too.
      `SELECT a.*, o.id AS order_id, o.public_number, o.currency,
              (SELECT i.subject FROM identities i WHERE i.account_id = a.actor_account_id AND i.type = 'email' AND i.verified_at IS NOT NULL ORDER BY i.verified_at, i.id LIMIT 1) AS actor_email,
              (SELECT i.subject FROM roles g JOIN identities i ON i.account_id = g.account_id WHERE a.target_kind = 'role' AND g.id = a.target_id AND i.type = 'email' AND i.verified_at IS NOT NULL ORDER BY i.verified_at, i.id LIMIT 1) AS target_email
         FROM audit_log a LEFT JOIN orders o ON o.id = a.target_id
        WHERE (? IS NULL OR a.target_id = ?) AND (? IS NULL OR a.actor_account_id = ?) AND (? IS NULL OR a.action = ?)
          AND (? IS NULL OR a.at < ? OR (a.at = ? AND a.id < ?))
        ORDER BY a.at DESC, a.id DESC LIMIT ?`,
    )
    .bind(target, target, actor ?? null, actor ?? null, action ?? null, action ?? null, cAt ? Number(cAt) : null, cAt ? Number(cAt) : null, cAt ? Number(cAt) : null, cId, limit + 1)
    .all<AuditRow & { order_id: string | null; public_number: string | null; currency: string | null; actor_email: string | null; target_email: string | null }>();
  const list = rows.results ?? [];
  const page = list.slice(0, limit);
  const last = page[page.length - 1];
  return c.json(
    {
      items: page.map((r) => ({
        id: r.id,
        at: r.at,
        actor_account_id: r.actor_account_id,
        actor_email: r.actor_email,
        actor_role: r.actor_role,
        action: r.action,
        target_kind: r.target_kind,
        target_id: r.target_id,
        target_email: r.target_email,
        order_id: r.order_id,
        order_ref: r.public_number,
        currency: r.currency,
        reason: r.reason,
        before: r.before_json ? { ...JSON.parse(r.before_json), request_fp: undefined } : null,
        after: r.after_json ? JSON.parse(r.after_json) : null,
        outcome: r.outcome,
      })),
      next_cursor: list.length > limit && last ? btoa(`${last.at}:${last.id}`) : null,
    },
    200,
    NO_STORE,
  );
}
function atobSafe(s: string): string {
  try {
    return atob(s);
  } catch {
    return "";
  }
}
