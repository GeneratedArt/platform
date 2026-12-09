// Nightly consumer D1 export to the EU backup bucket (REL-605 #80 part 2).
//
// Follows Cloudflare's D1 export API (polling): POST .../d1/database/{id}/export
// with {output_format:"polling"} returns at_bookmark; the same call with
// {current_bookmark} reports status until "complete" with a signed_url.
// NOT yet exercised against a live account (needs the scoped token, #80).
//
// Writes d1/consumer/{yyyy-mm-dd}/export.sql and manifest.json to
// CONSUMER_BACKUPS. The signed URL and the dump never leave the one step that
// downloads and stores them: step outputs (persisted by Workflows) carry the
// bookmark, the status and the manifest only. Nothing logs a row.

import type { Env } from "../types";
import { buildManifest, type BackupManifest } from "./manifest";
import { logEvent, errorCode } from "../lib/log";
import { beat } from "../db/ops";

export const BACKUP_PREFIX = "d1/consumer";
export const MAX_POLLS = 40;
export const POLL_SECONDS = 15;
export const MAX_EXPORT_BYTES = 512 * 1024 * 1024; // above this, stream instead (alert, do not truncate)

export interface StepLike {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, seconds: number): Promise<void>;
}

export interface BackupDeps {
  fetch: typeof fetch;
  step: StepLike;
  now: () => number; // ms
}

export type BackupResult = { status: "disabled" } | { status: "stored"; key: string; manifest: BackupManifest };

export class BackupConfigError extends Error {
  constructor(public missing: string[]) {
    super(`backup_unconfigured:${missing.join(",")}`);
  }
}

/** Names (never values) of what an enabled backup still lacks. */
export function missingConfig(env: Env): string[] {
  const need: Array<[string, unknown]> = [
    ["CONSUMER_BACKUPS", env.CONSUMER_BACKUPS],
    ["CF_ACCOUNT_ID", env.CF_ACCOUNT_ID],
    ["CF_API_TOKEN_D1_EXPORT", env.CF_API_TOKEN_D1_EXPORT],
    ["BACKUP_D1_DATABASE_ID", env.BACKUP_D1_DATABASE_ID],
  ];
  return need.filter(([, v]) => !v).map(([n]) => n);
}

export const backupKey = (startedMs: number) => `${BACKUP_PREFIX}/${new Date(startedMs).toISOString().slice(0, 10)}`;

interface ExportStatus {
  at_bookmark?: string;
  status?: "active" | "complete" | "error";
  error?: string;
  result?: { filename?: string; signed_url?: string };
}

async function exportCall(env: Env, f: typeof fetch, body: Record<string, unknown>): Promise<ExportStatus> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database/${env.BACKUP_D1_DATABASE_ID}/export`;
  const res = await f(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.CF_API_TOKEN_D1_EXPORT}`, "Content-Type": "application/json" },
    body: JSON.stringify({ output_format: "polling", ...body }),
  });
  const json = (await res.json().catch(() => null)) as { success?: boolean; result?: ExportStatus } | null;
  if (!res.ok || !json?.success || !json.result) throw new Error(`d1_export_http_${res.status}`);
  if (json.result.status === "error") throw new Error("d1_export_failed");
  return json.result;
}

export async function runBackup(env: Env, deps: BackupDeps): Promise<BackupResult> {
  if (env.BACKUP_ENABLED !== "1") return { status: "disabled" };
  const missing = missingConfig(env);
  if (missing.length) throw new BackupConfigError(missing);

  const started = await deps.step.do("start", async () => deps.now());
  const bookmark = await deps.step.do("start export", async () => {
    const r = await exportCall(env, deps.fetch, {});
    if (!r.at_bookmark) throw new Error("d1_export_no_bookmark");
    return r.at_bookmark;
  });

  let done = false;
  for (let i = 0; i < MAX_POLLS && !done; i++) {
    done = await deps.step.do(`poll ${i}`, async () => (await exportCall(env, deps.fetch, { current_bookmark: bookmark })).status === "complete");
    if (!done) await deps.step.sleep(`wait ${i}`, POLL_SECONDS);
  }
  if (!done) throw new Error("d1_export_timeout");

  const prefix = backupKey(started);
  const manifest = await deps.step.do("download and store", async () => {
    const r = await exportCall(env, deps.fetch, { current_bookmark: bookmark });
    const signed = r.result?.signed_url;
    if (!signed) throw new Error("d1_export_no_url");
    const dump = await deps.fetch(signed);
    if (!dump.ok) throw new Error(`d1_dump_http_${dump.status}`);
    const len = Number(dump.headers.get("content-length") ?? 0);
    if (len > MAX_EXPORT_BYTES) throw new Error("d1_export_too_large");
    const bytes = new Uint8Array(await dump.arrayBuffer());
    if (bytes.byteLength > MAX_EXPORT_BYTES) throw new Error("d1_export_too_large");
    const m = await buildManifest(bytes, {
      started_at: new Date(started).toISOString(),
      finished_at: new Date(deps.now()).toISOString(),
      database: "consumer",
      environment: env.ENVIRONMENT ?? "dev",
    });
    const bucket = env.CONSUMER_BACKUPS!;
    await bucket.put(`${prefix}/export.sql`, bytes, { httpMetadata: { contentType: "application/sql" }, sha256: m.sha256 });
    await bucket.put(`${prefix}/manifest.json`, JSON.stringify(m, null, 2), { httpMetadata: { contentType: "application/json" } });
    return m;
  });

  await deps.step.do("heartbeat", async () => {
    if (env.CONSUMER_DB) await beat(env.CONSUMER_DB, "backup", Math.floor(deps.now() / 1000));
    return true;
  });
  logEvent("backup", { ok: true, bytes: manifest.bytes, tables: manifest.tables.length, ms: deps.now() - started });
  return { status: "stored", key: prefix, manifest };
}

/** The daily cron job: start today's instance (id per date, so a retry is a no-op). */
export async function startBackup(env: Env, nowMs = Date.now()): Promise<"disabled" | "unbound" | "started" | "exists"> {
  if (env.BACKUP_ENABLED !== "1") return "disabled";
  if (!env.BACKUP_WORKFLOW) {
    logEvent("backup", { ok: false, reason: "no_workflow_binding" }, "error");
    return "unbound";
  }
  const id = `backup-${new Date(nowMs).toISOString().slice(0, 10)}`;
  try {
    await env.BACKUP_WORKFLOW.create({ id });
    return "started";
  } catch (err) {
    if (/already exists|duplicate/i.test((err as Error).message)) return "exists";
    logEvent("backup", { ok: false, reason: "create_failed", error_code: errorCode(err) }, "error");
    throw err;
  }
}
