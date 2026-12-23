import type { KVNamespace } from "@cloudflare/workers-types";
import { errorCode, logEvent } from "./log";

export interface RateLimitOptions {
  key: string;
  limit: number;
  windowSeconds: number;
  /**
   * What to answer when KV cannot count the request. Workers KV takes one
   * write a second to one key and throws on more, so two quick requests are
   * enough, not only an outage.
   *   - "refuse" (default): over the limit, try again in a second. For anything
   *     the limit protects: sign-in, codes, mail, money.
   *   - "allow": let it through uncounted. Only for throttles on public data
   *     or on callers whose access is already proven.
   */
  onStoreError?: "refuse" | "allow";
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  resetAt: number;
}

// Workers KV refuses an expirationTtl below 60 s (400 "Expiration TTL must
// be at least 60"). The bucket key already rotates every window, so a TTL
// longer than the window only keeps a finished bucket a little longer; it
// never extends the window itself.
export const KV_MIN_TTL_S = 60;

export async function checkRateLimit(
  kv: KVNamespace,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  const now = Math.floor(Date.now() / 1000);
  const bucket = `rl:${opts.key}:${Math.floor(now / opts.windowSeconds)}`;
  const resetAt = (Math.floor(now / opts.windowSeconds) + 1) * opts.windowSeconds;
  let used = 0;
  try {
    const raw = await kv.get(bucket);
    used = raw ? parseInt(raw, 10) : 0;
    if (used >= opts.limit) return { ok: false, remaining: 0, resetAt };
    await kv.put(bucket, String(used + 1), { expirationTtl: Math.max(KV_MIN_TTL_S, opts.windowSeconds) });
  } catch (e) {
    // The rest of the key can hold an address or an account id: name only.
    logEvent("rate_limit_store", { name: opts.key.split(":")[0], error_code: errorCode(e) }, "warn");
    if (opts.onStoreError !== "allow") return { ok: false, remaining: 0, resetAt: now + 1 };
  }
  return { ok: true, remaining: opts.limit - used - 1, resetAt };
}

/** Forgets a window that `checkRateLimit` opened, when the work it admitted failed. */
export async function releaseRateLimit(kv: KVNamespace, opts: RateLimitOptions, taken: RateLimitResult): Promise<void> {
  await kv.delete(`rl:${opts.key}:${taken.resetAt / opts.windowSeconds - 1}`);
}
