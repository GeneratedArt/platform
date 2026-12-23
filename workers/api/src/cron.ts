// Scheduled jobs (REL-604a #41). Each job runs on its own; a failure is
// logged as a `cron` line and raises one `cron_task_failed:{job}` alert
// (REL-604b #81), and never stops the other jobs of the same tick.

import type { Env } from "./types";
import { runUptimeProbe } from "./lib/uptime";
import { dispatchQueuedTrainingJobs, pollTrainingJobs } from "./ai/training";
import { runFrozenAudit } from "./jobs/frozenAudit";
import { pruneOldViewEvents } from "./db/events";
import { pruneOldMetrics } from "./lib/metrics";
import { runRetention } from "./jobs/retention";
import { runExportJobs } from "./account/export";
import { alert } from "./lib/alerts";
import { checkProviderRenewal } from "./connect/verification";
import { reapStuck as reapStuckMasters } from "./masters/service";
import { alertEvalTick } from "./jobs/alertRules";
import { beat, pruneCounters, type HeartbeatName } from "./db/ops";
import { startBackup } from "./backup/run";
import { errorCode, logEvent } from "./lib/log";
import { expireOpenAttempts } from "./db/connect";
import { RETURNED_TTL_S } from "./connect/state";
import { drainReceiptMail } from "./orders/receipt";
import { purgeQuotes } from "./db/quotes";
import { getSupplierClient } from "./suppliers";
import { alertStaleAvailability, refreshSupplierAvailability } from "./suppliers/availability";
import { runSweeper, pruneSweeperRuns } from "./orders/sweeper";
import { settleOpenCancellations } from "./orders/cancel";
import { sweepFailedJobs } from "./orders/failsafe";
import { expireAttention } from "./orders/attention";
import { drainOutbox } from "./notify/outbox";
import { drainSupportMail } from "./support/handlers";
import { purgeSupportPhotos } from "./support/purge";
import { runLedgerMatch, checkLedgerStale } from "./jobs/ledgerMatch";

// Commerce jobs (#55, #57, #65) are no-ops when the consumer database or
// the supplier is not configured, so preview and maker-only deploys are quiet.
const withConsumer = (f: (env: Env, db: D1Database) => Promise<unknown>): Job => async (env) => (env.CONSUMER_DB ? f(env, env.CONSUMER_DB) : "skipped");

export type Job = (env: Env, now?: number) => Promise<unknown>; // `now` is for tests; the cron passes none

// Heartbeats for S6 and /health/ops (#81): written on the real clock when the
// job really ran, so a job that is switched off or skipped goes stale.
const alive = (db: D1Database, name: HeartbeatName) => beat(db, name, Math.floor(Date.now() / 1000));
const ledgerMatch = (start: boolean): Job => withConsumer(async (env, db) => {
  const r = await runLedgerMatch(env, start ? { start } : {});
  if (typeof r === "object" && r.state === "ok") await alive(db, "ledger_match");
  return r;
});

export const JOBS: Record<string, Record<string, Job>> = {
  "* * * * *": {
    uptime_probe: runUptimeProbe,
    training_dispatch: dispatchQueuedTrainingJobs,
    training_poll: pollTrainingJobs,
    // REL-307 (#53): requeue or fail print-master renders stuck in `rendering`.
    master_reap: async (env) => { if (env.CONSUMER_DB) await reapStuckMasters(env.CONSUMER_DB, Math.floor(Date.now() / 1000)); },
    // REL-310 (#94): queued exports, stalled builds, expiry purge.
    consumer_exports: runExportJobs,
    // REL-608b (#74): no connect attempt stays started, returned or exchanging past its expiry.
    connect_expire: async (env) => (env.CONSUMER_DB ? expireOpenAttempts(env.CONSUMER_DB, Math.floor(Date.now() / 1000), RETURNED_TTL_S) : undefined),
    alert_eval: (env) => alertEvalTick(env), // every fifth minute (REL-604b #81)
    // REL-405 (#65): receipts a crash after the paid batch left unsent.
    receipt_drain: withConsumer((env) => drainReceiptMail(env)),
    // REL-505 (#84): order notices outbox.
    notify_drain: withConsumer(async (env) => ({ notices: await drainOutbox(env), support: await drainSupportMail(env) })),
  },
  // REL-407a (#64): the reconciliation sweeper. A check that throws is
  // recorded in sweeper_runs and pages `sweeper_failed`; the others still run.
  "*/5 * * * *": {
    sweeper: withConsumer(async (env, db) => {
      const r = await runSweeper(env);
      if (r !== "skipped") await alive(db, "sweeper"); // a failed check raises its own alert
      return r;
    }),
    cancel_settle: withConsumer((env) => settleOpenCancellations(env)), // #66
    failed_jobs: withConsumer((env) => sweepFailedJobs(env)), // #66
    attention_expiry: withConsumer((env) => expireAttention(env)), // #67
    // REL-407b (#79): resume a partial ledger run; page once a day when stale.
    ledger_resume: ledgerMatch(false),
    ledger_stale: withConsumer((env) => checkLedgerStale(env)),
  },
  "0 4 * * *": {
    frozen_audit: runFrozenAudit,
    prune_views: (env) => pruneOldViewEvents(env.DB),
    prune_metrics: (env) => pruneOldMetrics(env.DB),
    // REL-309 (#77): consumer retention, gated by RETENTION_ENABLED.
    consumer_retention: async (env, now) => {
      const r = await runRetention(env, now);
      // A dry run deletes nothing, so it does not count as retention running.
      if (r && !r.dry_run && r.errors === 0) await alive(env.CONSUMER_DB!, "retention");
      return r;
    },
    // REL-213 (#87): renewal 60 days ahead, expiry, and an open mode with no record.
    provider_renewal: (env) => checkProviderRenewal(env),
    // REL-502a (#55): some supplier check is older than 48 h.
    supplier_check_stale: withConsumer((env, db) => alertStaleAvailability(env, db)),
    backup_start: (env) => startBackup(env), // REL-605 #80: no-op unless BACKUP_ENABLED=1
    prune_ops_counters: async (env) => {
      if (env.CONSUMER_DB) await pruneCounters(env.CONSUMER_DB, Math.floor(Date.now() / 1000));
    },
    // REL-502a (#55): supplier SKU and availability check.
    supplier_availability: withConsumer(async (env, db) => (env.SUPPLIER ? refreshSupplierAvailability(db, getSupplierClient(env)) : "skipped")),
    // REL-402 (#57): expire lapsed quotes, drop unredeemed addresses after 24 h.
    quote_purge: withConsumer((_env, db) => purgeQuotes(db, Math.floor(Date.now() / 1000))),
    sweeper_prune: withConsumer((_env, db) => pruneSweeperRuns(db)),
    // REL-507 (#85): support photo retention.
    support_purge: withConsumer((env) => purgeSupportPhotos(env)),
    ledger_match: ledgerMatch(true), // #79
  },
};

export async function runJob(env: Env, cron: string, name: string, job: Job): Promise<boolean> {
  const t0 = Date.now();
  try {
    await job(env);
    logEvent("cron", { cron, job: name, ok: true, ms: Date.now() - t0 });
    return true;
  } catch (err) {
    logEvent("cron", { cron, job: name, ok: false, ms: Date.now() - t0, error_code: errorCode(err) }, "error");
    await alert(env, { key: `cron_task_failed:${name}`, severity: "page", summary: "cron_failed", fields: { job: name, error_code: errorCode(err) } });
    return false;
  }
}

/** Every job of `cron`, each under ctx.waitUntil; resolves when all settle. */
export function runScheduled(cron: string, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, jobs = JOBS): Promise<boolean[]> {
  const set = jobs[cron];
  if (!set) {
    // A trigger with no jobs: something scheduled is not running (#64).
    logEvent("cron", { cron, job: "(none)", ok: false }, "error");
    const sent = alert(env, { key: "cron_unknown", severity: "page", summary: "cron_unknown", fields: { error_code: "unknown_cron" } });
    ctx.waitUntil(sent);
    return sent.then(() => []);
  }
  const all = Object.entries(set).map(([name, job]) => runJob(env, cron, name, job));
  for (const p of all) ctx.waitUntil(p);
  return Promise.all(all);
}
