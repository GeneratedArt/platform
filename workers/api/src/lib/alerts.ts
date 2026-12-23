// alert(env, {key, severity, summary, fields}) (REL-604a #41).
//
// One place for operational alerts: the Slack post lifted from uptime.ts, a
// per-key mute in RATE_LIMIT KV (`alert:mute:{sha256(key) first 16 hex}`,
// 5 minutes), and a mock sink under ALERT_MOCK=1. `summary` is a template id,
// not text; `fields` pass the `alert_fields` log allow-list, so no email,
// address, artwork input or request text can reach the webhook.
//
// Returns "sent", "muted" or "unrouted". Unrouted (no webhook, or the post
// failed) is logged at error level as `alert_unrouted`: loud, never silent.

import type { Env } from "../types";
import { allowFields, errorCode, logEvent } from "./log";

export const ALERT_MUTE_SECONDS = 5 * 60;
const ALERT_POST_TIMEOUT_MS = 10_000;

export const SUMMARIES = {
  uptime_failed: "Uptime probe failed",
  cron_failed: "Scheduled job failed",
  cron_unknown: "Cron trigger with no jobs; nothing ran",
  drill: "Alert drill (expected)",
  // REL-213 (#87): `count` is days left on the provider security assessment.
  provider_renewal_due: "Provider security assessment renewal due",
  provider_assessment_expired: "Provider security assessment expired",
  provider_open_unverified: "Live connect open without a verification record",
  rule_firing: "Ops rule firing",
  rule_reminder: "Ops rule still firing",
  rule_resolved: "Ops rule resolved",
  // REL-407a (#64) sweeper; runbook docs/release/runbooks/sweeper.md.
  sweeper_repaired_claim: "Sweeper claimed a paid order the webhook missed",
  paid_without_job: "Paid order has no production job",
  job_not_started: "Order workflow not started",
  supplier_cost_drift: "Supplier cost moved since the order was priced", // #63; runbook order-exceptions.md
  supplier_duplicate_order: "More than one supplier order for one job",
  master_hash_mismatch: "Print file differs from the one the customer approved",
  supplier_check_stale: "Supplier availability not checked for 48 hours",
  refund_stuck: "Refund still pending",
  refund_failed: "Refund failed at the payment provider",
  sweeper_failed: "Sweeper check failed",
  // REL-506a (#67); runbook docs/release/runbooks/order-exceptions.md.
  order_needs_attention: "Order needs an action",
  attention_deadline_blocked: "Attention deadline passed but the supplier refused the cancel",
  // REL-504 (#68): a customer reported a problem; never carries the text.
  order_issue_reported: "Customer reported a problem with an order",
  // REL-407b (#79); runbook docs/release/runbooks/reconciliation.md.
  ledger_mismatch: "Ledger match found a difference with a provider",
  ledger_match_stale: "No successful ledger match for 26 hours",
  ledger_match_failed: "Ledger match run failed; it resumes on the next tick",
  // REL-505 (#84)
  notification_failed: "Order notice failed after 5 attempts",
} as const;
export type SummaryId = keyof typeof SUMMARIES;

export interface AlertInput {
  key: string;
  severity: "page" | "warn";
  summary: SummaryId;
  fields?: Record<string, unknown>;
  /** false: the caller dedupes (alert_state, REL-604b #81); skip the per-key KV mute. */
  autoMute?: boolean;
}
export type AlertResult = "sent" | "muted" | "unrouted";

export interface AlertDeps {
  fetch?: typeof fetch;
}

export const mockAlerts: Array<{ key: string; severity: string; summary: string; fields: Record<string, unknown> }> = [];

const KEY_RE = /^[a-z0-9_:./-]{1,80}$/;

export async function muteKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `alert:mute:${hex.slice(0, 16)}`;
}

export function alertText(a: { key: string; severity: string; summary: SummaryId; fields: Record<string, unknown> }, env: Env): string {
  const lines = [
    `${a.severity === "page" ? ":rotating_light:" : ":warning:"} *generatedart ${env.ENVIRONMENT ?? "api"}: ${SUMMARIES[a.summary]}*`,
    `Key: \`${a.key}\``,
    ...Object.entries(a.fields).map(([k, v]) => `${k}: \`${typeof v === "string" ? v : JSON.stringify(v)}\``),
  ];
  if (a.summary.startsWith("rule_")) lines.push(`Runbook: docs/release/alert-runbook.md#${String(a.fields.rule ?? "")}`);
  else lines.push(`Muted for ${ALERT_MUTE_SECONDS / 60} minutes.`);
  return lines.join("\n");
}

export async function alert(env: Env, input: AlertInput, deps: AlertDeps = {}): Promise<AlertResult> {
  const key = KEY_RE.test(input.key) ? input.key : "invalid_key";
  const summary: SummaryId = input.summary in SUMMARIES ? input.summary : "cron_failed";
  const { request_id: _r, msg: _m, ts: _t, level: _l, dropped_fields: _d, ...fields } = allowFields("alert_fields", { ...(input.fields ?? {}) });

  // Muted before the post, so two runs at once send one message. A post that
  // does not arrive lifts the mute, or the next five minutes would stay quiet.
  let mk: string | null = null;
  if (input.autoMute !== false) {
    try {
      mk = await muteKey(key);
      if (await env.RATE_LIMIT.get(mk)) {
        logEvent("alert", { alert: key, severity: input.severity, result: "muted" });
        return "muted";
      }
      await env.RATE_LIMIT.put(mk, "1", { expirationTtl: ALERT_MUTE_SECONDS });
    } catch {
      // KV outage: send rather than stay quiet.
    }
  }

  if (env.ALERT_MOCK === "1") {
    mockAlerts.push({ key, severity: input.severity, summary, fields });
    logEvent("alert", { alert: key, severity: input.severity, result: "sent", sink: "mock" });
    return "sent";
  }

  const url = env.ALERT_WEBHOOK_URL || env.SLACK_WEBHOOK_URL;
  const unmute = async () => {
    if (!mk) return;
    try {
      await env.RATE_LIMIT.delete(mk);
    } catch {
      // KV outage or no binding: the mute runs out by itself.
    }
  };
  if (!url) {
    await unmute();
    logEvent("alert_unrouted", { alert: key, severity: input.severity, reason: "no_webhook" }, "error");
    return "unrouted";
  }
  const f = deps.fetch ?? fetch;
  try {
    const res = await f(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: alertText({ key, severity: input.severity, summary, fields }, env) }),
      signal: AbortSignal.timeout(ALERT_POST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`status_${res.status}`);
  } catch (err) {
    await unmute();
    // Never the message: a fetch error can quote the webhook URL, which is a secret.
    const m = /^status_\d{3}$/.exec((err as Error)?.message ?? "");
    logEvent("alert_unrouted", { alert: key, severity: input.severity, reason: "post_failed", error_code: m ? m[0] : errorCode(err) }, "error");
    return "unrouted";
  }
  logEvent("alert", { alert: key, severity: input.severity, result: "sent" });
  return "sent";
}
