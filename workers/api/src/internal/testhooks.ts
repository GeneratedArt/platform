// Test-only routes for the Slice A journey (REL-608a #69, part 2).
//
//   POST /v1/internal/test/payment/complete   drive the fake payment client, deliver signed webhooks
//   POST /v1/internal/test/supplier/script    schedule mock supplier stage changes for an order
//   POST /v1/internal/test/fault              arm a named fault point for `count` hits
//   POST /v1/internal/test/tick               run the background work now, with the clock advanced
//                                             (inline driver, receipt drain, and the "*/5" cron set:
//                                             sweeper, cancel settlement, failed jobs, attention expiry);
//                                             {driver:"inline"} runs the inline driver even with a
//                                             Workflow binding
//   GET  /v1/internal/test/captures           what the fakes sent out: payment calls, supplier
//                                             calls, order mail (leak scan rows 2a-2c, #82);
//                                             ?order_id= adds that order's job id
//
// SECURITY-RELEVANT. Three guards, all required:
//   1. never outside non-production: isProduction(env) → 404, whatever else is set;
//   2. TEST_HOOKS = "1" and a TEST_HOOKS_KEY of 24+ characters, else 404;
//   3. header X-Test-Key equal to TEST_HOOKS_KEY (constant time), else 401.
// Each route also needs its fake: payment routes 404 unless PAYMENT_PROVIDER =
// "fake", supplier routes 404 unless SUPPLIER = "mock". scripts/
// check_test_hooks_config.mjs refuses all of these in production vars.
//
// The webhook is delivered through the real router (signature check and
// re-fetch run as in production), signed with this environment's
// STRIPE_WEBHOOK_SECRET. Nothing here logs a body, a key or an address.

import { Hono, type Context, type ExecutionContext as HonoExecutionContext } from "hono";
import type { Env } from "../types";
import { isProduction, mockSupplier } from "../suppliers";
import { fakePayments } from "../payments";
import { hmacHex } from "../payments/webhook";
import { armFault, disarmAllFaults, FAULT_POINTS, WIRED_FAULT_POINTS } from "../lib/faults";
import { tick as driverTick } from "../orders/driver.inline";
import { drainReceiptMail } from "../orders/receipt";
import { runSweeper } from "../orders/sweeper";
import { settleOpenCancellations } from "../orders/cancel";
import { sweepFailedJobs } from "../orders/failsafe";
import { expireAttention } from "../orders/attention";
import { orderMailer, registerOrderMailer, type OrderMail, type OrderMailer } from "../orders/mailer";
import type { SupplierStage } from "../suppliers/types";
import { commerceAlert } from "../lib/commerceLog";

export const MIN_KEY_LENGTH = 24;
// Hono's ExecutionContext is the stub its Context exposes. workers-types v5
// made the runtime ExecutionContext generic and added required members, so the
// stub is no longer assignable to that type. Dispatch only needs what Hono
// hands back, and app.fetch accepts the same stub.
type Dispatch = (req: Request, env: Env, ctx: HonoExecutionContext) => Promise<Response>;
type C = Context<{ Bindings: Env }>;

export function hooksEnabled(env: Env): boolean {
  if (isProduction(env)) return false;
  return env.TEST_HOOKS === "1" && typeof env.TEST_HOOKS_KEY === "string" && env.TEST_HOOKS_KEY.length >= MIN_KEY_LENGTH;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const notFound = (c: C) => c.json({ error: "not_found" }, 404);

async function body(c: C): Promise<Record<string, unknown> | null> {
  try {
    const j = await c.req.json();
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ── payment ─────────────────────────────────────────────────────────────────
export const PAYMENT_OUTCOMES = ["paid", "unpaid", "declined", "expired", "amount_mismatch"] as const;
type PaymentOutcome = (typeof PAYMENT_OUTCOMES)[number];
let eventSeq = 0;

export function webhookEventsFor(outcome: PaymentOutcome, sessionId: string): Array<{ id: string; type: string; livemode: false; data: { object: { id: string } } }> {
  const ev = (type: string) => ({ id: `evt_test_${Date.now().toString(36)}_${++eventSeq}`, type, livemode: false as const, data: { object: { id: sessionId } } });
  if (outcome === "declined") return []; // a decline leaves the session open: no webhook
  if (outcome === "expired") return [ev("checkout.session.expired")];
  return [ev("checkout.session.completed")];
}

/** Every delivery in order: each event `times` times (same id, as a provider retry), reversed if asked. */
export function deliveryPlan<T>(events: T[], times: number, order: "normal" | "reversed"): T[] {
  const plan = events.flatMap((e) => Array.from({ length: times }, () => e));
  return order === "reversed" ? plan.reverse() : plan;
}

async function paymentComplete(c: C, dispatch: Dispatch) {
  if (c.env.PAYMENT_PROVIDER !== "fake") return notFound(c);
  const b = await body(c);
  const orderId = typeof b?.order_id === "string" ? b.order_id : null;
  const outcome = b?.outcome as PaymentOutcome;
  const d = (b?.deliver ?? {}) as { times?: unknown; order?: unknown; concurrent?: unknown };
  const times = d.times === undefined ? 1 : Number(d.times);
  const order = d.order === "reversed" ? "reversed" : "normal";
  if (!orderId || !PAYMENT_OUTCOMES.includes(outcome) || !Number.isInteger(times) || times < 1 || times > 20) return c.json({ error: "invalid_request" }, 400);
  if (!c.env.CONSUMER_DB || !c.env.STRIPE_WEBHOOK_SECRET) return c.json({ error: "unconfigured" }, 503);

  const attemptNo = b?.attempt_no === undefined ? null : Number(b.attempt_no);
  const att = await c.env.CONSUMER_DB.prepare(
    `SELECT session_id FROM checkout_attempts WHERE order_id = ? ${attemptNo !== null ? "AND attempt_no = ?" : ""} AND session_id IS NOT NULL ORDER BY attempt_no DESC LIMIT 1`,
  )
    .bind(...(attemptNo !== null ? [orderId, attemptNo] : [orderId]))
    .first<{ session_id: string }>();
  const pay = fakePayments();
  const sid = att?.session_id;
  if (!sid || !pay.sessions.has(sid)) return notFound(c);

  const s = pay.sessions.get(sid)!;
  if (outcome === "paid") pay.complete(sid);
  else if (outcome === "unpaid") pay.complete(sid, { paymentStatus: "unpaid" });
  else if (outcome === "amount_mismatch") pay.complete(sid, { amount: (s.amountTotalMinor ?? 0) + 1 });
  else if (outcome === "declined") pay.decline(sid);
  else if (s.status === "open") await pay.expireSession(sid);

  const plan = deliveryPlan(webhookEventsFor(outcome, sid), times, order);
  const origin = new URL(c.req.url).origin;
  const send = async (evt: object): Promise<number> => {
    const raw = JSON.stringify(evt);
    const t = Math.floor(Date.now() / 1000);
    const sig = `t=${t},v1=${await hmacHex(c.env.STRIPE_WEBHOOK_SECRET!, `${t}.${raw}`)}`;
    const req = new Request(`${origin}/v1/webhooks/payments`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": sig }, body: raw });
    return (await dispatch(req, c.env, c.executionCtx)).status;
  };
  let statuses: number[];
  if (d.concurrent === true) statuses = await Promise.all(plan.map(send));
  else {
    statuses = [];
    for (const e of plan) statuses.push(await send(e));
  }
  return c.json({ delivered: statuses.filter((x) => x >= 200 && x < 300).length, statuses, session: sid });
}

// ── supplier ────────────────────────────────────────────────────────────────
export const SUPPLIER_EVENTS = ["accept", "in_production", "ship", "deliver", "issue_address", "hold", "cancel", "reject", "refuse_cancel", "reject_create"] as const;
type SupplierEvent = (typeof SUPPLIER_EVENTS)[number];
interface Pending {
  reference: string;
  due_ms: number;
  event: SupplierEvent;
}
// Per isolate, like the mock itself. Applied by /tick (and at once when due).
export const supplierQueue: Pending[] = [];

// reject_create: the supplier refuses this job's next create, the way a real
// supplier does (a 400 at create). The mock itself decides the refusal: the
// create it receives names a SKU it does not stock ("sku", failed for good) or
// a country it does not ship to ("address", held and recoverable, #67). One
// create per arming; the call is recorded by the mock as usual.
export type RejectClass = "sku" | "address";
export const createRejections = new Map<string, RejectClass>();
const REJECTED_SKU = "TEST-NOT-STOCKED";
const wrapped = new WeakSet<object>(); // per mock instance (tests swap the instance)
function wrapMockCreate(): void {
  const m = mockSupplier();
  if (wrapped.has(m)) return;
  const create = m.createOrder.bind(m);
  m.createOrder = (payload, opts) => {
    const cls = createRejections.get(payload.reference);
    if (!cls) return create(payload, opts);
    createRejections.delete(payload.reference);
    return create(cls === "sku" ? { ...payload, sku: REJECTED_SKU } : { ...payload, recipient: { ...payload.recipient, country: "ZZ" } }, opts);
  };
  wrapped.add(m);
}

/** Applies one scripted event to the mock order for `reference`; false while that order does not exist yet. */
export function applySupplierEvent(reference: string, event: SupplierEvent, nowS: number): boolean | "unsupported" {
  const m = mockSupplier();
  const o = [...m.orders.values()].find((x) => x.reference === reference);
  if (!o) return false;
  const stage = (s: SupplierStage, shipment?: Parameters<typeof m.advance>[2]) => m.advance(o.id, s, shipment);
  switch (event) {
    case "accept":
      stage("accepted");
      break;
    case "in_production":
      stage("in_production");
      break;
    case "ship":
      stage("shipped", { id: "shp_1", shipped_at: nowS });
      break;
    case "deliver":
      stage("delivered", { id: "shp_1", shipped_at: o.shipments[0]?.shipped_at ?? nowS, delivered_at: nowS });
      break;
    case "hold":
      m.flag(o.id, { has_issue: true });
      break;
    case "issue_address":
      m.flag(o.id, { has_issue: true, failure: { class: "address", code: "address_invalid" } });
      break;
    case "cancel":
      m.flag(o.id, { cancelled: true });
      break;
    case "reject":
      m.flag(o.id, { failure: { class: "other", code: "rejected" } });
      break;
    case "reject_create":
      return "unsupported"; // armed at once by supplierScript, never queued
    case "refuse_cancel":
      // The SupplierClient has no cancel operation yet (#62); nothing to refuse.
      return "unsupported";
  }
  return true;
}

export function drainSupplierQueue(nowMs: number): { applied: number; waiting: number; unsupported: number } {
  let applied = 0, unsupported = 0;
  const keep: Pending[] = [];
  const due = supplierQueue.splice(0).sort((a, b) => a.due_ms - b.due_ms);
  const blocked = new Set<string>(); // keep each order's steps in order
  for (const p of due) {
    if (p.due_ms > nowMs || blocked.has(p.reference)) {
      keep.push(p);
      continue;
    }
    const r = applySupplierEvent(p.reference, p.event, Math.floor(nowMs / 1000));
    if (r === true) applied++;
    else if (r === "unsupported") unsupported++;
    else {
      keep.push(p);
      blocked.add(p.reference);
    }
  }
  supplierQueue.push(...keep);
  return { applied, waiting: supplierQueue.length, unsupported };
}

async function supplierScript(c: C) {
  if (c.env.SUPPLIER !== "mock") return notFound(c);
  const b = await body(c);
  const orderId = typeof b?.order_id === "string" ? b.order_id : null;
  const steps = Array.isArray(b?.steps) ? (b!.steps as Array<{ after_ms?: unknown; event?: unknown; class?: unknown }>) : null;
  if (!orderId || !steps || steps.length === 0 || steps.length > 20) return c.json({ error: "invalid_request" }, 400);
  for (const s of steps) {
    if (!SUPPLIER_EVENTS.includes(s.event as SupplierEvent)) return c.json({ error: "unknown_event" }, 400);
    const ms = s.after_ms === undefined ? 0 : Number(s.after_ms);
    if (!Number.isInteger(ms) || ms < 0 || ms > 86_400_000) return c.json({ error: "invalid_request" }, 400);
    if (s.event === "reject_create" && s.class !== undefined && s.class !== "sku" && s.class !== "address") return c.json({ error: "invalid_request" }, 400);
  }
  if (!c.env.CONSUMER_DB) return c.json({ error: "unconfigured" }, 503);
  const job = await c.env.CONSUMER_DB.prepare(`SELECT id FROM production_jobs WHERE order_id = ? ORDER BY seq DESC LIMIT 1`).bind(orderId).first<{ id: string }>();
  if (!job) return notFound(c);
  const now = Date.now();
  let armed = 0;
  for (const s of steps.filter((x) => x.event === "reject_create")) {
    wrapMockCreate();
    createRejections.set(job.id, (s.class as RejectClass | undefined) ?? "sku");
    armed++;
  }
  for (const s of steps.filter((x) => x.event !== "reject_create")) supplierQueue.push({ reference: job.id, due_ms: now + Number(s.after_ms ?? 0), event: s.event as SupplierEvent });
  const r = drainSupplierQueue(now);
  return c.json({ scheduled: steps.length - armed, armed_create_rejections: armed, applied_now: r.applied, unsupported: r.unsupported });
}

// ── fault ───────────────────────────────────────────────────────────────────
async function fault(c: C) {
  const b = await body(c);
  const point = typeof b?.point === "string" ? b.point : "";
  const count = b?.count === undefined ? 1 : Number(b.count);
  if (!FAULT_POINTS.includes(point)) return c.json({ error: "unknown_point" }, 400);
  if (!Number.isInteger(count) || count < 1 || count > 100) return c.json({ error: "invalid_request" }, 400);
  await armFault(c.env, point, count);
  return c.json({ armed: { point, count, wired: WIRED_FAULT_POINTS.includes(point) } });
}

// ── tick ────────────────────────────────────────────────────────────────────
async function tickRoute(c: C) {
  const b = (await body(c)) ?? {};
  const advance = b.advance_s === undefined ? 0 : Number(b.advance_s);
  if (!Number.isInteger(advance) || advance < 0 || advance > 90 * 86400) return c.json({ error: "invalid_request" }, 400);
  const db = c.env.CONSUMER_DB;
  if (!db) return c.json({ error: "unconfigured" }, 503);
  const nowMs = Date.now() + advance * 1000;
  const now = Math.floor(nowMs / 1000);
  const ran: Record<string, unknown> = {};

  if (c.env.SUPPLIER === "mock") ran.supplier_script = drainSupplierQueue(nowMs);

  // The inline driver stands in for the Workflow when no binding exists, or
  // when the caller asks for it ({driver: "inline"}): a Workflow instance
  // sleeps through the hold on the wall clock, which the tick cannot advance,
  // so a journey drives the same idempotent steps on the injected clock and
  // the sleeping instance stays a second actor for the exactly-once checks.
  if (b.driver !== undefined && b.driver !== "inline" && b.driver !== "auto") return c.json({ error: "invalid_request" }, 400);
  if (!c.env.ORDER_WORKFLOW || b.driver === "inline") {
    const { results } = await db
      .prepare(`SELECT job_id, order_id FROM job_fulfilment WHERE ended_at IS NULL ORDER BY job_id LIMIT 50`)
      .all<{ job_id: string; order_id: string }>();
    const jobs: Record<string, unknown> = {};
    for (const r of results) {
      try {
        jobs[r.job_id] = await driverTick(c.env, { order_id: r.order_id, job_id: r.job_id }, now);
      } catch (e) {
        // Enum codes only (InjectedFault point, SubmitError code); never a message.
        const err = e as Error & { code?: string };
        jobs[r.job_id] = { error: err.name === "InjectedFault" ? err.message : err.name === "SubmitError" ? `submit:${err.code}` : "error" };
      }
    }
    ran.inline_driver = jobs;
  } else ran.inline_driver = "workflow_binding_present";

  ran.receipt_drain = await drainReceiptMail(c.env, now);
  // The "*/5 * * * *" set from src/cron.ts, in its order, on the injected
  // clock (#198 contract). Each runs on its own: one failure is reported as
  // an enum and does not stop the others, as in runScheduled.
  const t0 = Date.now();
  const guard = async (fn: () => Promise<unknown>) => {
    try {
      return await fn();
    } catch (e) {
      return { error: (e as Error).name === "InjectedFault" ? (e as Error).message : "error" };
    }
  };
  ran.sweeper = await guard(() => runSweeper(c.env, { now, clock: () => nowMs + (Date.now() - t0) }));
  ran.cancel_settle = await guard(() => settleOpenCancellations(c.env, now));
  ran.failed_jobs = await guard(() => sweepFailedJobs(c.env));
  ran.attention_expiry = await guard(() => expireAttention(c.env, now));
  return c.json({ ran, now });
}

// ── captures (#82 rows 2a-2c) ───────────────────────────────────────────────
// With no mail adapter registered (REL-110 #33 / #189 not on this tree), the
// hooks register a capture mailer so the journey can scan order mail. Every
// captures answer says which transport ran: a journey cannot mistake it for
// the real adapter.
export const mailOutbox: OrderMail[] = [];
/** What the registered adapter answered for each captured mail (REL-110 #33). */
export const mailResults: Array<{ template: string; idempotencyKey: string; ok: boolean; code?: string }> = [];
// "capture": no adapter is registered, so the hook stands in for it and
// answers ok. "adapter": the registered adapter (src/mail/orderMail.ts) is
// wrapped: each mail is recorded, then sent through it, and its answer kept.
let captureMode: "capture" | "adapter" | null = null;
let innerMailer: OrderMailer | null = null;
function ensureCaptureMailer(): void {
  if (captureMode) return;
  const inner = orderMailer();
  innerMailer = inner;
  registerOrderMailer(async (m, env) => {
    mailOutbox.push(structuredClone(m));
    const r = inner ? await inner(m, env) : { ok: true };
    mailResults.push({ template: m.template, idempotencyKey: m.idempotencyKey, ok: r.ok, ...(r.code ? { code: r.code } : {}) });
    return r;
  });
  captureMode = inner ? "adapter" : "capture";
}

async function captures(c: C) {
  const pay = c.env.PAYMENT_PROVIDER === "fake" ? fakePayments().calls : null;
  const sup = c.env.SUPPLIER === "mock" ? mockSupplier().calls : null;
  // ?order_id=ord_… adds that order's production job ids (the supplier
  // reference), so a journey can count supplier calls per order.
  const orderId = c.req.query("order_id") ?? "";
  let jobIds: Record<string, string> | undefined;
  if (/^ord_[0-9a-f]{32}$/.test(orderId) && c.env.CONSUMER_DB) {
    const r = await c.env.CONSUMER_DB.prepare(`SELECT id FROM production_jobs WHERE order_id = ? ORDER BY seq DESC LIMIT 1`).bind(orderId).first<{ id: string }>();
    jobIds = r ? { [orderId]: r.id } : {};
  }
  return c.json(
    {
      ...(jobIds ? { job_ids: jobIds } : {}),
      payment: pay,
      supplier: sup ? { calls: sup } : null,
      mail: mailOutbox,
      mail_transport: captureMode === "adapter" ? "adapter (REL-110 #33), captured" : "capture (no mail adapter on this tree, #33)",
      mail_results: mailResults,
    },
    200,
    { "cache-control": "no-store" },
  );
}

/** Clears per-isolate hook state (scripted supplier steps, armed faults, captured mail). Tests only. */
export function resetTestHooks(): void {
  supplierQueue.splice(0);
  createRejections.clear();
  disarmAllFaults();
  mailOutbox.splice(0);
  mailResults.splice(0);
  if (captureMode) registerOrderMailer(innerMailer);
  captureMode = null;
  innerMailer = null;
}

/** The /v1/internal/test sub-app. `dispatch` is the Worker's own fetch, for webhook delivery. */
export function testHooks(dispatch: Dispatch) {
  const r = new Hono<{ Bindings: Env }>();
  r.use("*", async (c, next) => {
    if (!hooksEnabled(c.env)) {
      if (isProduction(c.env) && c.env.TEST_HOOKS) commerceAlert("test_hooks_in_production");
      return notFound(c);
    }
    const key = c.req.header("x-test-key") ?? "";
    if (!safeEqual(key, c.env.TEST_HOOKS_KEY!)) return c.json({ error: "unauthorized" }, 401);
    ensureCaptureMailer();
    await next();
  });
  r.post("/payment/complete", (c) => paymentComplete(c, dispatch));
  r.post("/supplier/script", supplierScript);
  r.post("/fault", fault);
  r.post("/tick", tickRoute);
  r.get("/captures", captures);
  r.all("*", notFound);
  return r;
}
