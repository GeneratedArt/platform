import type { KVNamespace } from "@cloudflare/workers-types";

export interface RateLimitOptions {
  key: string;
  limit: number;
  windowSeconds: number;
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
  const raw = await kv.get(bucket);
  const used = raw ? parseInt(raw, 10) : 0;
  if (used >= opts.limit) {
    return {
      ok: false,
      remaining: 0,
      resetAt: (Math.floor(now / opts.windowSeconds) + 1) * opts.windowSeconds,
    };
  }
  await kv.put(bucket, String(used + 1), { expirationTtl: Math.max(KV_MIN_TTL_S, opts.windowSeconds) });
  return {
    ok: true,
    remaining: opts.limit - used - 1,
    resetAt: (Math.floor(now / opts.windowSeconds) + 1) * opts.windowSeconds,
  };
}

/** Forgets a window that `checkRateLimit` opened, when the work it admitted failed. */
export async function releaseRateLimit(kv: KVNamespace, opts: RateLimitOptions, taken: RateLimitResult): Promise<void> {
  await kv.delete(`rl:${opts.key}:${taken.resetAt / opts.windowSeconds - 1}`);
}
