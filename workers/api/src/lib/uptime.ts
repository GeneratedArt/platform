// Per-minute uptime probe. Hits /health, /v1/me (expect 401), and
// UPTIME_PROJECT_PROBE_URL when set (a site page: /make/); each failing URL
// raises alert() (lib/alerts.ts: webhook, 5-min mute, loud when unrouted).
// No-op when UPTIME_PUBLIC_BASE is unset.

import { logEvent } from "./log";
import { alert } from "./alerts";
import type { Env } from "../types";

const PROBE_TIMEOUT_MS = 8000;

interface ProbeResult {
  url: string;
  expect: number | "any2xx";
  ok: boolean;
  status: number | null;
  ms: number;
  error: string | null;
}

export async function runUptimeProbe(env: Env): Promise<ProbeResult[]> {
  const base = (env.UPTIME_PUBLIC_BASE ?? "").replace(/\/$/, "");
  if (!base) {
    logEvent("uptime_skip", { reason: "no_base" });
    return [];
  }

  const targets: Array<{ url: string; expect: number | "any2xx" }> = [
    { url: `${base}/health`, expect: "any2xx" },
    { url: `${base}/v1/me`, expect: 401 },
  ];
  if (env.UPTIME_PROJECT_PROBE_URL) {
    targets.push({ url: env.UPTIME_PROJECT_PROBE_URL, expect: "any2xx" });
  }

  const results: ProbeResult[] = [];
  for (const t of targets) {
    results.push(await probeOne(t.url, t.expect));
  }

  logEvent("uptime", {
    checked: results.length,
    failed: results.filter((r) => !r.ok).length,
    results,
  });

  const failures = results.filter((r) => !r.ok);
  if (failures.length === 0) return results;

  // One alert per failing URL; alert() owns the 5-minute mute.
  for (const f of failures) {
    await alert(env, {
      key: `uptime:${new URL(f.url).host}${new URL(f.url).pathname}`.toLowerCase().slice(0, 80),
      severity: "page",
      summary: "uptime_failed",
      fields: { url: f.url, expect: String(f.expect), got: f.status === null ? "no-response" : String(f.status), ms: f.ms },
    });
  }
  return results;
}

async function probeOne(
  url: string,
  expect: number | "any2xx",
): Promise<ProbeResult> {
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: ac.signal,
    });
    const ms = Date.now() - t0;
    const ok =
      expect === "any2xx" ? res.status >= 200 && res.status < 300 : res.status === expect;
    return { url, expect, ok, status: res.status, ms, error: null };
  } catch (err) {
    return {
      url,
      expect,
      ok: false,
      status: null,
      ms: Date.now() - t0,
      error: (err as Error).message || "fetch_failed",
    };
  } finally {
    clearTimeout(timer);
  }
}
