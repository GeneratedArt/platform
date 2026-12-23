// Operational alert rules (REL-604b #81).
//
// Every 5 minutes `evaluateAlerts` asks each rule's collector for a sample
// (counts and ages, never rows), judges it with a pure function, and steps
// the rule's alert_state: clear → firing sends one alert; still firing after
// the rule's reminder interval sends one reminder; firing → clear sends one
// `resolved`. Table rules are read by alertCollectors.ts; a rule whose
// store or table does not exist yet reports `unavailable` and
// keeps its state; it never guesses.
//
// Silencing: list the rule in ALERT_RULES_DISABLED (no evaluation), or put
// KV `alert:mute:{rule}` in RATE_LIMIT with a TTL (evaluated, not sent).

import type { Env } from "../types";
import { alert, type SummaryId } from "../lib/alerts";
// Same bundle as alert(): tests read the mock sink through this module.
export { mockAlerts, alertText } from "../lib/alerts";
import { logEvent, errorCode } from "../lib/log";
import { alertStates, beat, counterSince, heartbeats, putAlertState, type AlertStateRow, type CounterKind } from "../db/ops";
import { tableCollector, type TableSource } from "./alertCollectors";
import { holdSeconds } from "../orders/steps";

export type Severity = "page" | "warn"; // page = critical in the issue text

export interface Sample {
  /** Count rules: matching items now (or events in the window). */
  count?: number;
  /** Age rules: age in seconds of each candidate item. */
  ages?: number[];
  /** R3 only: hours until the earliest dispute response is due. */
  due_in_h?: number;
}

export interface Judgement {
  firing: boolean;
  count: number;
  oldest_age_s?: number;
  due_in_h?: number;
}

export interface Thresholds {
  holdMinutes: number;
  productionSlaDays: number;
  refundPendingHours: number;
}

export interface Rule {
  id: string;
  code: string;
  severity: Severity;
  /** Reminder interval while firing; default by severity. */
  remindSeconds?: number;
  /** Admin queue the alert links to. */
  queue: string;
  /** Count rules fire at count >= threshold; age rules at any age > limit. */
  test: { kind: "count"; threshold: number } | { kind: "age"; limitSeconds: (t: Thresholds) => number };
  /** Where the sample comes from; `table` is read by alertCollectors.ts; `pending` names the issue that adds the store. */
  source: { counter: CounterKind; windowSeconds: number } | { heartbeats: true } | { heartbeat: string; enabledBy: keyof Env; unless?: keyof Env } | { table: TableSource } | { pending: string };
}

export const HEARTBEAT_LIMITS: Record<string, number> = {
  sweeper: 15 * 60,
  alert_eval: 15 * 60,
  ledger_match: 26 * 3600,
  backup: 26 * 3600,
  retention: 26 * 3600,
};

export const REMIND_SECONDS: Record<Severity, number> = { page: 15 * 60, warn: 60 * 60 };
/** For a condition that stays open for days while someone works on it. */
const DAILY = 24 * 3600;
export const EVAL_EVERY_MINUTES = 5;

// A queue the workbench has (QUEUES in client/admin.ts). `all` where none
// lists exactly these orders. Rules about a service link to /health/ops.
const Q = (q: "needs_attention" | "refund_failed" | "disputed" | "stuck" | "all") => `/admin/orders/?queue=${q}`;
const OPS = "/health/ops";

export const RULES: Rule[] = [
  { id: "webhook_signature_failures", code: "W1", severity: "warn", queue: OPS, test: { kind: "count", threshold: 3 }, source: { counter: "webhook_sig_fail", windowSeconds: 600 } },
  { id: "webhook_handler_errors", code: "W2", severity: "page", queue: OPS, test: { kind: "count", threshold: 1 }, source: { counter: "webhook_handler_error", windowSeconds: 600 } },
  { id: "sweeper_repaired_paid_claim", code: "W3", severity: "page", queue: OPS, test: { kind: "count", threshold: 1 }, source: { table: "sweeper_repaired" } },
  { id: "paid_unfulfillable", code: "W4", severity: "page", remindSeconds: DAILY, queue: Q("all"), test: { kind: "count", threshold: 1 }, source: { table: "paid_unfulfillable" } },
  { id: "supplier_callback_errors", code: "W5", severity: "warn", queue: OPS, test: { kind: "count", threshold: 3 }, source: { counter: "supplier_callback_error", windowSeconds: 1800 } },
  { id: "paid_without_job", code: "S1", severity: "page", queue: Q("stuck"), test: { kind: "age", limitSeconds: (t) => (t.holdMinutes + 15) * 60 }, source: { table: "paid_without_job" } },
  { id: "job_stuck_submitting", code: "S2", severity: "page", queue: Q("stuck"), test: { kind: "age", limitSeconds: () => 10 * 60 }, source: { table: "jobs_submitting" } },
  { id: "production_overdue", code: "S3", severity: "warn", queue: Q("all"), test: { kind: "age", limitSeconds: (t) => t.productionSlaDays * 86400 }, source: { table: "jobs_in_production" } },
  { id: "needs_attention_stale", code: "S4", severity: "warn", queue: Q("needs_attention"), test: { kind: "age", limitSeconds: () => 24 * 3600 }, source: { table: "attention_open" } },
  { id: "workflow_errored", code: "S5", severity: "page", queue: Q("all"), test: { kind: "count", threshold: 1 }, source: { table: "workflows_errored" } },
  { id: "heartbeat_stale", code: "S6", severity: "page", queue: OPS, test: { kind: "count", threshold: 1 }, source: { heartbeats: true } },
  { id: "refund_failed", code: "R1", severity: "page", queue: Q("refund_failed"), test: { kind: "count", threshold: 1 }, source: { table: "refunds_failed" } },
  { id: "refund_pending_long", code: "R2", severity: "warn", queue: Q("all"), test: { kind: "age", limitSeconds: (t) => t.refundPendingHours * 3600 }, source: { table: "refunds_pending" } },
  { id: "dispute_opened", code: "R3", severity: "page", remindSeconds: DAILY, queue: Q("disputed"), test: { kind: "count", threshold: 1 }, source: { table: "disputes_open" } },
  // Platform rules registered by other issues.
  { id: "backup_missing", code: "B1", severity: "page", queue: OPS, test: { kind: "age", limitSeconds: () => 26 * 3600 }, source: { heartbeat: "backup", enabledBy: "BACKUP_ENABLED" } },
  { id: "retention_missing", code: "T1", severity: "page", queue: OPS, test: { kind: "age", limitSeconds: () => 26 * 3600 }, source: { heartbeat: "retention", enabledBy: "RETENTION_ENABLED", unless: "RETENTION_DRY_RUN" } },
];

export function thresholds(env: Env): Thresholds {
  const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    holdMinutes: holdSeconds(env) / 60,
    productionSlaDays: num(env.PRODUCTION_SLA_DAYS, 10),
    refundPendingHours: num(env.REFUND_PENDING_HOURS, 48),
  };
}

/** Pure: does `sample` put `rule` in the firing state? */
export function judge(rule: Rule, sample: Sample, t: Thresholds): Judgement {
  if (rule.test.kind === "count") {
    const count = Math.max(0, Math.floor(sample.count ?? 0));
    const out: Judgement = { firing: count >= rule.test.threshold, count };
    if (sample.due_in_h !== undefined) out.due_in_h = sample.due_in_h;
    if (sample.ages?.length) out.oldest_age_s = Math.max(...sample.ages);
    return out;
  }
  const limit = rule.test.limitSeconds(t);
  const over = (sample.ages ?? []).filter((a) => a > limit);
  return { firing: over.length > 0, count: over.length, ...(over.length ? { oldest_age_s: Math.max(...over) } : {}) };
}

export type Action = "fire" | "remind" | "resolve" | null;

/** Pure: next alert_state and what to send. */
export function step(rule: Rule, prev: AlertStateRow | undefined, j: Judgement, now: number): { next: AlertStateRow; action: Action } {
  const base: AlertStateRow = prev ?? { rule: rule.id, state: "clear", first_seen_at: null, last_fired_at: null, last_count: null, last_cleared_at: null };
  if (j.firing && base.state === "clear") {
    return { next: { ...base, state: "firing", first_seen_at: now, last_fired_at: now, last_count: j.count }, action: "fire" };
  }
  if (j.firing) {
    const due = now - (base.last_fired_at ?? 0) >= (rule.remindSeconds ?? REMIND_SECONDS[rule.severity]);
    return { next: { ...base, last_count: j.count, last_fired_at: due ? now : base.last_fired_at }, action: due ? "remind" : null };
  }
  if (base.state === "firing") {
    return { next: { ...base, state: "clear", last_count: 0, last_cleared_at: now }, action: "resolve" };
  }
  return { next: base, action: null };
}

export type Collector = (env: Env, now: number) => Promise<Sample | null>;

/** The collector for a rule's source; null result means `unavailable`. */
export function collectorFor(rule: Rule): Collector {
  const src = rule.source;
  if ("counter" in src) {
    return async (env, now) => (env.CONSUMER_DB ? { count: await counterSince(env.CONSUMER_DB, src.counter, now, src.windowSeconds) } : null);
  }
  if ("heartbeats" in src) {
    return async (env, now) => {
      if (!env.CONSUMER_DB) return null;
      // Only producers that have reported at least once are held to their limit.
      const hb = await heartbeats(env.CONSUMER_DB);
      const overdue = Object.entries(hb)
        .filter(([name, at]) => now - at > (HEARTBEAT_LIMITS[name] ?? 15 * 60))
        .map(([, at]) => now - at);
      return { count: overdue.length, ages: overdue };
    };
  }
  if ("heartbeat" in src) {
    // Unlike S6, a producer that never reported counts as missing, but only
    // once its feature is switched on (e.g. BACKUP_ENABLED=1).
    return async (env, now) => {
      if (!env.CONSUMER_DB || env[src.enabledBy] !== "1" || (src.unless && env[src.unless] === "1")) return null;
      const at = (await heartbeats(env.CONSUMER_DB))[src.heartbeat];
      return { ages: [at === undefined ? Number.MAX_SAFE_INTEGER : now - at] };
    };
  }
  if ("table" in src) return tableCollector(src.table);
  return async () => null;
}

const SUMMARY_FOR: Record<Exclude<Action, null>, SummaryId> = { fire: "rule_firing", remind: "rule_reminder", resolve: "rule_resolved" };

export interface EvalResult {
  fired: string[];
  reminded: string[];
  resolved: string[];
  firing: string[];
  unavailable: string[];
  disabled: string[];
  failed: string[];
}

export function disabledRules(env: Env): Set<string> {
  return new Set((env.ALERT_RULES_DISABLED ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

/**
 * One evaluation pass. `collectors` overrides a rule's collector (tests, and
 * later issues before their table exists). Writes the alert_eval heartbeat.
 */
export async function evaluateAlerts(env: Env, now: number, collectors: Record<string, Collector> = {}): Promise<EvalResult | null> {
  const db = env.CONSUMER_DB;
  if (!db) {
    logEvent("alert_eval", { ok: false, reason: "no_consumer_db" }, "warn");
    return null;
  }
  const t0 = Date.now();
  const t = thresholds(env);
  const off = disabledRules(env);
  const states = await alertStates(db);
  const r: EvalResult = { fired: [], reminded: [], resolved: [], firing: [], unavailable: [], disabled: [], failed: [] };

  for (const rule of RULES) {
    if (off.has(rule.id)) {
      r.disabled.push(rule.id);
      continue;
    }
    let sample: Sample | null;
    try {
      sample = await (collectors[rule.id] ?? collectorFor(rule))(env, now);
    } catch (err) {
      r.failed.push(rule.id);
      logEvent("alert_eval", { ok: false, rule: rule.id, error_code: errorCode(err) }, "error");
      continue;
    }
    if (!sample) {
      r.unavailable.push(rule.id);
      continue;
    }
    const j = judge(rule, sample, t);
    const { next, action } = step(rule, states[rule.id], j, now);
    if (j.firing) r.firing.push(rule.id);
    if (next !== states[rule.id]) await putAlertState(db, next);
    if (!action) continue;
    ({ fire: r.fired, remind: r.reminded, resolve: r.resolved })[action].push(rule.id);

    let muted = false;
    try {
      muted = Boolean(await env.RATE_LIMIT.get(`alert:mute:${rule.id}`));
    } catch {
      // KV outage: send.
    }
    if (muted) {
      logEvent("alert", { alert: `rule:${rule.id}`, severity: rule.severity, result: "muted" });
      continue;
    }
    const fields: Record<string, unknown> = { rule: rule.id, code: rule.code, count: j.count, queue: rule.queue };
    if (j.oldest_age_s !== undefined) fields.oldest_age_s = j.oldest_age_s;
    if (j.due_in_h !== undefined) fields.due_in_h = j.due_in_h;
    if (action === "resolve" && next.first_seen_at) fields.firing_for_s = now - next.first_seen_at;
    await alert(env, { key: `rule:${rule.id}`, severity: action === "resolve" ? "warn" : rule.severity, summary: SUMMARY_FOR[action], fields, autoMute: false });
  }

  await beat(db, "alert_eval", now);
  logEvent("alert_eval", {
    ok: r.failed.length === 0,
    ms: Date.now() - t0,
    fired: r.fired.length,
    reminded: r.reminded.length,
    resolved: r.resolved.length,
    firing: r.firing.length,
    unavailable: r.unavailable.length,
    disabled: r.disabled.length,
  });
  return r;
}

/** The `* * * * *` job: evaluates on every fifth minute only. */
export async function alertEvalTick(env: Env, nowMs = Date.now()): Promise<EvalResult | null | "skipped"> {
  const minute = Math.floor(nowMs / 60000);
  if (minute % EVAL_EVERY_MINUTES !== 0) return "skipped";
  return evaluateAlerts(env, Math.floor(nowMs / 1000));
}
