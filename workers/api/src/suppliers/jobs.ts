// submitJob and refreshJob (REL-502b #62).
//
// submitJob is the only path that may call the supplier's create. Write-ahead:
// queued -> submitting (one conditional UPDATE) before any supplier call;
// every attempt looks the job up by reference before it creates; the
// supplier id is persisted with submitting -> submitted. A Worker killed
// between the supplier's answer and the persist leaves `submitting`, and the
// next attempt finds the order by reference instead of creating a second.
//
// refreshJob is the only path that writes supplier-observed progress. It
// never trusts a callback body: it re-fetches the order.
//
// Job states use the REL-400 (#58) set: `held` stands for the issue's
// `on_hold` and `delivered` for `complete`.
//
// Never logged: tokens, asset URL, recipient, supplier bodies.

import type { Env } from "../types";
import { getSupplierClient } from "./index";
import { SupplierError, type SupplierClient, type SupplierOrder, type SupplierStage } from "./types";
import { buildOrderPayload } from "./payload";
import { jobTokens, lineAsset } from "./tokens";
import { NO_REFUNDED_LINE, fixJobLines, jobLines, type OrderLineRow } from "../db/orderLines";
import { alert as opsAlert } from "../lib/alerts";
import { faultPoint } from "../lib/faults";
import { findOrder, findSnapshot, newId, type ProductionJobRow } from "../db/orders";
import { fullyRefunded } from "../orders/refunds";
import { PaymentError, type PaymentClient } from "../payments/types";
import type { ShipTo } from "../quotes/address";
import { commerceAlert, commerceLog } from "../lib/commerceLog";

export const STAGE_RANK: Record<SupplierStage, number> = { none: 0, accepted: 10, in_production: 20, shipped: 30, delivered: 40 };
const JOB_STATE_FOR_STAGE: Partial<Record<SupplierStage, ProductionJobRow["state"]>> = {
  accepted: "submitted",
  in_production: "in_production",
  shipped: "shipped",
  delivered: "delivered",
};
const JOB_RANK: Record<string, number> = { submitted: 10, in_production: 20, shipped: 30, delivered: 40 };

export class SubmitError extends Error {
  constructor(readonly code: "supplier_unavailable" | "master_unavailable" | "supplier_submit_disabled" | "job_not_found") {
    super(code);
    this.name = "SubmitError";
  }
}

export type SubmitResult =
  | { state: "submitted"; supplier_order_id: string }
  | { state: "cancelled"; failure_code?: "refunded" | "dispute_lost" }
  | { state: "on_hold" | "failed"; failure_class: string | null; failure_code?: string };

export interface SupplierJobRow {
  job_id: string;
  supplier: string;
  api_version: string;
  reference: string;
  supplier_order_id: string | null;
  submit_attempts: number;
  master_key: string;
  master_sha256: string;
  token_version: number;
  stage: SupplierStage;
  stage_rank: number;
  supplier_cancelled: number;
  has_issue: number;
  failure_class: string | null;
  failure_code: string | null;
}

const log = commerceLog;
const alert = commerceAlert;
const nowS = () => Math.floor(Date.now() / 1000);

async function readJob(db: D1Database, jobId: string) {
  return db.prepare(`SELECT * FROM production_jobs WHERE id = ?`).bind(jobId).first<ProductionJobRow>();
}
export async function readSupplierJob(db: D1Database, jobId: string) {
  return db.prepare(`SELECT * FROM supplier_jobs WHERE job_id = ?`).bind(jobId).first<SupplierJobRow>();
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The stored object's SHA-256, from the R2 checksum or the custom metadata
// the copy step (#63) writes.
export function objectSha256(obj: { checksums?: { sha256?: ArrayBuffer }; customMetadata?: Record<string, string> }): string | null {
  if (obj.checksums?.sha256) return hex(obj.checksums.sha256);
  return obj.customMetadata?.sha256 ?? null;
}

async function masterReady(env: Env, key: string, sha: string): Promise<boolean> {
  if (!env.CONSUMER_BUCKET || !key.startsWith("masters/ordered/")) return false;
  const head = await env.CONSUMER_BUCKET.head(key);
  return !!head && objectSha256(head as never) === sha;
}

/**
 * The job's prints, each with its file address. The first uses the job's own
 * asset token, so an order of one print looks as it always did.
 */
async function jobItems(env: Env, jobId: string, version: number, firstUrl: string) {
  const lines = await jobLines(env.CONSUMER_DB!, jobId);
  return Promise.all(lines.map(async (l: OrderLineRow, i) => ({ line: l, asset: i === 0 ? { url: firstUrl, hash: null } : await lineAsset(env, jobId, l.id, version) })));
}
const fixItems = (db: D1Database, jobId: string, items: Awaited<ReturnType<typeof jobItems>>) => fixJobLines(db, jobId, items.map((i) => ({ id: i.line.id, asset_hash: i.asset.hash })));

function followStored(job: ProductionJobRow, sj: SupplierJobRow | null): SubmitResult | null {
  if (["submitted", "in_production", "shipped", "delivered"].includes(job.state) && sj?.supplier_order_id) {
    return { state: "submitted", supplier_order_id: sj.supplier_order_id };
  }
  if (job.state === "cancel_requested" || job.state === "cancelled") return { state: "cancelled" };
  if (job.state === "held") return { state: "on_hold", failure_class: sj?.failure_class ?? null };
  if (job.state === "failed") return { state: "failed", failure_class: sj?.failure_class ?? null };
  return null;
}

export interface SubmitHooks {
  // Extra statements for the queued -> submitting batch (e.g. the order's
  // in_hold -> submitting transition, #63). They run only with this batch.
  onSubmitting?: (db: D1Database, job: ProductionJobRow) => Promise<D1PreparedStatement[]>;
  // A job already in `submitting` is resumed only when its lease is older
  // than this (default 120 s), so two live actors never both create.
  leaseSeconds?: number;
  // Clock seam (#62/#69): epoch seconds used for the lease and the
  // write-ahead timestamps. Defaults to the wall clock; the inline driver
  // and the sweeper pass their own `now` so a test can age the lease.
  now?: number;
  // The payment client asked for refunds before a create; defaults to the configured one.
  payments?: PaymentClient;
}

export const SUBMIT_LEASE_S = 120;

/**
 * Asked right before every create, a resumed one included: the order may have
 * been refunded or disputed since it was claimed. Takes the job back and says
 * why, or returns null when the print is still owed.
 */
async function noLongerOwed(env: Env, job: ProductionJobRow, now: number, payments?: PaymentClient): Promise<SubmitResult | null> {
  const db = env.CONSUMER_DB!;
  const o = await findOrder(db, job.order_id);
  if (!o?.payment_intent_id) return null;
  const take = async (state: "held" | "cancelled", code: string) => {
    const r = await db.prepare(`UPDATE production_jobs SET state = ?, last_error_code = ?, updated_at = ? WHERE id = ? AND state = 'submitting' AND supplier_order_id IS NULL`).bind(state, code, now, job.id).run();
    if ((r.meta.changes ?? 0) !== 1) throw new SubmitError("supplier_unavailable"); // moved meanwhile: look again
  };
  const d = await db
    .prepare(`SELECT COALESCE(SUM(closed_at IS NULL), 0) AS open, COALESCE(SUM(outcome = 'lost'), 0) AS lost FROM disputes WHERE order_id = ? AND payment_intent_id = ?`)
    .bind(o.id, o.payment_intent_id)
    .first<{ open: number; lost: number }>();
  if (d!.lost > 0) {
    await take("cancelled", "dispute_lost");
    return { state: "cancelled", failure_code: "dispute_lost" };
  }
  if (d!.open > 0) {
    await take("held", "dispute_open");
    return { state: "on_hold", failure_class: null, failure_code: "dispute_open" };
  }
  let refunded: boolean;
  try {
    refunded = await fullyRefunded(env, o, payments);
  } catch (e) {
    if (!(e instanceof PaymentError)) throw e;
    log("supplier_job_submit_error", { job_id: job.id, state: "submitting", code: `payment_${e.code}` });
    throw new SubmitError("supplier_unavailable");
  }
  if (!refunded) return null;
  await take("cancelled", "refunded");
  return { state: "cancelled", failure_code: "refunded" };
}

/** Takes a `submitting` job back when a cancellation waits for it. */
async function cancelledWhileSubmitting(db: D1Database, jobId: string, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE production_jobs SET state = 'cancel_requested', updated_at = ? WHERE id = ? AND state = 'submitting' AND supplier_order_id IS NULL
         AND EXISTS (SELECT 1 FROM order_cancellations c WHERE c.job_id = production_jobs.id AND c.state = 'requested')`,
    )
    .bind(now, jobId)
    .run();
  return (r.meta.changes ?? 0) === 1;
}

/**
 * A job left in `submitting` with nobody working on it: ask the supplier what
 * became of the create. `live`: one order, now stored on the job. `none`: no
 * order, and the job is cancelled so none can follow. `unknown`: no answer,
 * several orders, or a submit still at work.
 */
export async function reconcileSubmitting(env: Env, jobId: string, now = nowS(), client?: SupplierClient): Promise<"live" | "none" | "unknown"> {
  const db = env.CONSUMER_DB!;
  // The submit lease: no create may start while this looks.
  const lease = await db
    .prepare(`UPDATE supplier_jobs SET submitting_at = ?, updated_at = ? WHERE job_id = ? AND supplier_order_id IS NULL AND (submitting_at IS NULL OR submitting_at <= ?)`)
    .bind(now, now, jobId, now - SUBMIT_LEASE_S)
    .run();
  if ((lease.meta.changes ?? 0) === 0) return "unknown";
  let found: SupplierOrder[];
  try {
    found = await (client ?? getSupplierClient(env)).findOrdersByReference(jobId);
  } catch (e) {
    if (!(e instanceof SupplierError)) throw e;
    return "unknown";
  }
  if (found.length > 1) return "unknown";
  if (found.length === 1) {
    await persistSubmitted(db, jobId, found[0].id, now);
    return "live";
  }
  const r = await db.prepare(`UPDATE production_jobs SET state = 'cancelled', updated_at = ? WHERE id = ? AND state = 'submitting' AND supplier_order_id IS NULL`).bind(now, jobId).run();
  return (r.meta.changes ?? 0) === 1 ? "none" : "unknown";
}

/** Stores the supplier order that carries this queued or held job's reference, if there is one. */
export async function attachLostOrder(env: Env, jobId: string, now: number, client?: SupplierClient): Promise<"none" | "live" | "unknown"> {
  const db = env.CONSUMER_DB!;
  let supplier: SupplierClient;
  let found: SupplierOrder[];
  try {
    supplier = client ?? getSupplierClient(env);
    found = await supplier.findOrdersByReference(jobId);
  } catch (e) {
    if (!(e instanceof SupplierError)) throw e;
    return "unknown";
  }
  if (found.length === 0) return "none";
  if (found.length > 1) {
    alert("supplier_duplicate_order", { job_id: jobId, count: found.length });
    return "unknown";
  }
  const tokens = await jobTokens(env, jobId, 1);
  const items = await jobItems(env, jobId, 1, tokens.assetUrl);
  await db.batch([
    ...fixItems(db, jobId, items),
    db.prepare(`UPDATE production_jobs SET state = 'submitting', updated_at = ? WHERE id = ? AND state IN ('queued', 'held')`).bind(now, jobId),
    db
      .prepare(
        `INSERT INTO supplier_jobs (job_id, supplier, api_version, reference, master_key, master_sha256, asset_token_hash, callback_token_hash, submit_attempts, submitting_at, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE EXISTS (SELECT 1 FROM production_jobs WHERE id = ? AND state = 'submitting') ON CONFLICT (job_id) DO NOTHING`,
      )
      .bind(jobId, supplier.name, supplier.apiVersion, jobId, items[0].line.ordered_master_key ?? "", items[0].line.master_sha256 ?? "", tokens.assetHash, tokens.callbackHash, now, now, now, jobId),
  ]);
  await persistSubmitted(db, jobId, found[0].id, now);
  return (await readJob(db, jobId))!.supplier_order_id ? "live" : "unknown";
}

async function persistSubmitted(db: D1Database, jobId: string, supplierOrderId: string, t: number): Promise<void> {
  await db.batch([
    db.prepare(`UPDATE production_jobs SET state = 'submitted', supplier_order_id = ?, updated_at = ? WHERE id = ? AND state = 'submitting'`).bind(supplierOrderId, t, jobId),
    db.prepare(`UPDATE supplier_jobs SET supplier_order_id = ?, submitted_at = COALESCE(submitted_at, ?), stage = CASE WHEN stage_rank < 10 THEN 'accepted' ELSE stage END, stage_rank = MAX(stage_rank, 10), updated_at = ? WHERE job_id = ?`).bind(supplierOrderId, t, t, jobId),
    db.prepare(`INSERT OR IGNORE INTO supplier_events (job_id, stage, shipment_id, source, observed_at, applied) VALUES (?, 'accepted', '', 'submit', ?, 1)`).bind(jobId, t),
  ]);
}

export async function submitJob(env: Env, jobId: string, hooks: SubmitHooks = {}, client?: SupplierClient): Promise<SubmitResult> {
  const db = env.CONSUMER_DB!;
  let job = await readJob(db, jobId);
  if (!job) throw new SubmitError("job_not_found");
  let sj = await readSupplierJob(db, jobId);
  const stored = followStored(job, sj);
  if (stored) return stored;
  if (env.SUPPLIER_SUBMIT_ENABLED === "0") throw new SubmitError("supplier_submit_disabled");

  const snap = (await findSnapshot(db, job.order_id))!;
  const lines = await jobLines(db, jobId);
  const masterKey = lines[0]?.ordered_master_key ?? "";
  const masterSha = lines[0]?.master_sha256 ?? "";
  if (!lines.length || (await Promise.all(lines.map((l) => masterReady(env, l.ordered_master_key ?? "", l.master_sha256 ?? "")))).includes(false)) {
    alert("master_unavailable", { job_id: jobId });
    throw new SubmitError("master_unavailable");
  }
  let supplier: SupplierClient;
  try {
    supplier = client ?? getSupplierClient(env);
  } catch {
    throw new SubmitError("supplier_unavailable");
  }
  const tokens = await jobTokens(env, jobId, sj?.token_version ?? 1);
  const items = await jobItems(env, jobId, sj?.token_version ?? 1, tokens.assetUrl);
  const clock = hooks.now === undefined ? nowS : () => hooks.now!;
  const now = clock();

  if (job.state === "queued") {
    const extra = hooks.onSubmitting ? await hooks.onSubmitting(db, job) : [];
    const fixed = fixItems(db, jobId, items);
    const res = await db.batch([
      ...fixed,
      db.prepare(`UPDATE production_jobs SET state = 'submitting', attempt = attempt + 1, updated_at = ? WHERE id = ? AND state = 'queued' AND ${NO_REFUNDED_LINE}`).bind(now, jobId),
      db
        .prepare(
          `INSERT INTO supplier_jobs (job_id, supplier, api_version, reference, master_key, master_sha256, asset_token_hash, callback_token_hash, submit_attempts, submitting_at, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE EXISTS (SELECT 1 FROM production_jobs WHERE id = ? AND state = 'submitting')
           ON CONFLICT (job_id) DO UPDATE SET master_key = excluded.master_key, master_sha256 = excluded.master_sha256, asset_token_hash = excluded.asset_token_hash, callback_token_hash = excluded.callback_token_hash, submit_attempts = submit_attempts + 1, submitting_at = excluded.submitting_at, updated_at = excluded.updated_at`,
        )
        .bind(jobId, supplier.name, supplier.apiVersion, jobId, masterKey, masterSha, tokens.assetHash, tokens.callbackHash, now, now, now, jobId),
      ...extra,
    ]);
    if (res[fixed.length].meta.changes === 0) {
      // Another actor moved the job: follow what it did; if it is still
      // submitting, it holds the lease.
      job = (await readJob(db, jobId))!;
      sj = await readSupplierJob(db, jobId);
      const s = followStored(job, sj);
      if (s) return s;
      throw new SubmitError("supplier_unavailable");
    }
  } else if (job.state === "submitting") {
    // Resume a write-ahead job (crash, timeout): take the lease only when stale.
    const lease = hooks.leaseSeconds ?? SUBMIT_LEASE_S;
    const r = await db
      .prepare(
        // The hashes too: links revoked since then would make the supplier fetch a 404.
        `UPDATE supplier_jobs SET submit_attempts = submit_attempts + 1, submitting_at = ?, asset_token_hash = ?, callback_token_hash = ?, updated_at = ?
          WHERE job_id = ? AND (submitting_at IS NULL OR submitting_at <= ?)`,
      )
      .bind(now, tokens.assetHash, tokens.callbackHash, now, jobId, now - lease)
      .run();
    if ((r.meta.changes ?? 0) === 0) throw new SubmitError("supplier_unavailable");
  } else {
    throw new SubmitError("supplier_unavailable");
  }

  let order: SupplierOrder;
  try {
    faultPoint(env, "supplier_lookup_error");
    const found = await supplier.findOrdersByReference(jobId);
    if (found.length > 1) {
      await opsAlert(env, { key: `supplier_duplicate_order:${jobId}`, severity: "page", summary: "supplier_duplicate_order", fields: { order_id: job.order_id, job_id: jobId } });
      return { state: "failed", failure_class: "other", failure_code: "supplier_duplicate_order" };
    }
    if (found.length === 1) {
      order = found[0];
    } else if (await cancelledWhileSubmitting(db, jobId, clock())) {
      // Resumed after a lost create and nothing is at the supplier: a waiting
      // cancellation (#66) wins, instead of ordering a print to cancel it.
      return { state: "cancelled" };
    } else {
      const stop = await noLongerOwed(env, job, clock(), hooks.payments);
      if (stop) {
        log("supplier_job_taken_back", { job_id: jobId, state: stop.state });
        return stop;
      }
      const addr = await db
        .prepare(`SELECT ship_to_json FROM order_addresses WHERE order_id = ? AND seq = ?`)
        .bind(job.order_id, job.address_seq)
        .first<{ ship_to_json: string }>();
      const payload = buildOrderPayload(
        job,
        snap,
        items.map((i) => ({ sku: i.line.supplier_sku, copies: i.line.quantity, asset_url: i.asset.url })),
        JSON.parse(addr!.ship_to_json) as ShipTo,
        tokens.callbackUrl,
      );
      faultPoint(env, "supplier_create_timeout");
      try {
        order = await supplier.createOrder(payload, { idempotencyKey: jobId });
      } catch (e) {
        if (e instanceof SupplierError && e.code === "already_exists") {
          const again = await supplier.findOrdersByReference(jobId);
          if (again.length !== 1) throw new SupplierError("unavailable", "reference lookup after conflict");
          order = again[0];
        } else if (e instanceof SupplierError && e.code === "rejected") {
          const cls = ["address", "asset", "sku"].includes(e.message) ? e.message : "other";
          // An address or asset problem can be fixed and resubmitted (#67):
          // the job is held; a SKU or other refusal is failed for good.
          const to = cls === "address" || cls === "asset" ? "held" : "failed";
          await db.batch([
            db.prepare(`UPDATE production_jobs SET state = ?, last_error_code = ?, updated_at = ? WHERE id = ? AND state = 'submitting'`).bind(to, `rejected_${cls}`, clock(), jobId),
            db.prepare(`UPDATE supplier_jobs SET failure_class = ?, failure_code = 'rejected', updated_at = ? WHERE job_id = ?`).bind(cls, clock(), jobId),
          ]);
          log("supplier_job_rejected", { job_id: jobId, failure_class: cls });
          return { state: to === "held" ? "on_hold" : "failed", failure_class: cls };
        } else throw e;
      }
      faultPoint(env, "after_supplier_create_before_persist");
    }
  } catch (e) {
    if (e instanceof SupplierError || (e as Error)?.name === "InjectedFault") {
      log("supplier_job_submit_error", { job_id: jobId, state: "submitting", code: (e as SupplierError).code ?? (e as Error).message });
      throw new SubmitError("supplier_unavailable");
    }
    throw e;
  }

  await persistSubmitted(db, jobId, order.id, clock());
  log("supplier_job_submitted", { job_id: jobId, state: "submitted" });
  return { state: "submitted", supplier_order_id: order.id };
}

export interface RefreshResult {
  stage: SupplierStage;
  changed: boolean;
  shipments: number;
  supplier_cancelled: boolean;
  has_issue: boolean;
}

export async function refreshJob(env: Env, jobId: string, source: "callback" | "poll" | "sweeper", client?: SupplierClient): Promise<RefreshResult> {
  const db = env.CONSUMER_DB!;
  const sj = await readSupplierJob(db, jobId);
  if (!sj?.supplier_order_id) return { stage: sj?.stage ?? "none", changed: false, shipments: 0, supplier_cancelled: false, has_issue: false };
  let order: SupplierOrder;
  try {
    order = await (client ?? getSupplierClient(env)).getOrder(sj.supplier_order_id);
  } catch (e) {
    if (e instanceof SupplierError) {
      log("supplier_job_refresh_error", { job_id: jobId, code: e.code });
      throw new SubmitError("supplier_unavailable");
    }
    throw e;
  }
  const now = nowS();
  const rank = STAGE_RANK[order.stage];
  const stmts: D1PreparedStatement[] = [];
  const applied = rank > sj.stage_rank ? 1 : 0;
  stmts.push(
    db.prepare(`INSERT OR IGNORE INTO supplier_events (job_id, stage, shipment_id, source, observed_at, applied) VALUES (?, ?, '', ?, ?, ?)`).bind(jobId, order.stage, source, now, applied),
    db
      .prepare(`UPDATE supplier_jobs SET stage = ?, stage_rank = ?, updated_at = ? WHERE job_id = ? AND stage_rank < ?`)
      .bind(order.stage, rank, now, jobId, rank),
    db
      .prepare(`UPDATE supplier_jobs SET supplier_cancelled = ?, has_issue = ?, last_refreshed_at = ?, updated_at = ? WHERE job_id = ?`)
      .bind(order.cancelled ? 1 : 0, order.has_issue ? 1 : 0, now, now, jobId),
  );
  const jobState = JOB_STATE_FOR_STAGE[order.stage];
  if (jobState && JOB_RANK[jobState]) {
    // The job moves forward only, and never out of a cancel or a failure.
    stmts.push(
      db
        .prepare(
          `UPDATE production_jobs SET state = ?, updated_at = ? WHERE id = ?
             AND state IN ('submitted', 'in_production', 'shipped')
             AND (CASE state WHEN 'submitted' THEN 10 WHEN 'in_production' THEN 20 WHEN 'shipped' THEN 30 ELSE 40 END) < ?`,
        )
        .bind(jobState, now, jobId, JOB_RANK[jobState]),
    );
  }
  for (const sh of order.shipments) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO shipments (id, job_id, supplier_shipment_id, carrier, tracking_number, tracking_url, shipped_at, delivered_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (job_id, supplier_shipment_id) DO UPDATE SET
             carrier = COALESCE(excluded.carrier, carrier), tracking_number = COALESCE(excluded.tracking_number, tracking_number),
             tracking_url = COALESCE(excluded.tracking_url, tracking_url), shipped_at = COALESCE(shipped_at, excluded.shipped_at),
             delivered_at = COALESCE(delivered_at, excluded.delivered_at)`,
        )
        .bind(newId("shp"), jobId, sh.id, sh.carrier, sh.tracking_number, sh.tracking_url, sh.shipped_at, sh.delivered_at, now),
      db
        .prepare(`INSERT OR IGNORE INTO supplier_events (job_id, stage, shipment_id, source, observed_at, applied) VALUES (?, 'shipped', ?, ?, ?, 1)`)
        .bind(jobId, sh.id, source, now),
    );
  }
  if (order.shipments.length) {
    const first = order.shipments[0];
    stmts.push(
      db
        .prepare(`UPDATE production_jobs SET tracking_json = ? WHERE id = ?`)
        .bind(JSON.stringify({ carrier: first.carrier, number: first.tracking_number, url: first.tracking_url, shipped_at: first.shipped_at }), jobId),
    );
  }
  const res = await db.batch(stmts);
  const changed = (res[1].meta.changes ?? 0) > 0;
  return { stage: changed ? order.stage : (await readSupplierJob(db, jobId))!.stage, changed, shipments: order.shipments.length, supplier_cancelled: order.cancelled, has_issue: order.has_issue };
}
