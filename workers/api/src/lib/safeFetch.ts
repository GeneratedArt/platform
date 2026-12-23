/**
 * Server-side fetch of a user-supplied media URL (REL-606 #97, used by
 * POST /v1/datasets/:slug/items/import-urls).
 *
 * - https only, default port, no userinfo
 * - no IP-literal host, no localhost / .local / .internal / single-label
 *   names, no generatedart.com host (no request back into our own zone)
 * - redirects handled by hand: at most 3 hops, each hop re-checked
 * - content-type allow-list checked before any body is read
 * - Content-Length checked, then the body is streamed with a byte cap:
 *   nothing past the cap is ever buffered
 * - one timeout for the whole exchange
 */
export type SafeFetchFailure =
  | "invalid_url"
  | "blocked_host"
  | "too_many_redirects"
  | "unsupported_type"
  | "too_large"
  | "timeout"
  | `fetch_failed_${number}`
  | "fetch_failed";

export type SafeFetchResult = { ok: true; mime: string; bytes: Uint8Array } | { ok: false; status: SafeFetchFailure };

export interface SafeFetchOptions {
  /** mime → byte cap for that type; anything else is unsupported_type. */
  caps: Record<string, number>;
  maxRedirects?: number;
  timeoutMs?: number;
  blockedSuffixes?: string[];
}

const DEFAULT_BLOCKED = ["generatedart.com"];

// Public names that resolve to whatever address is written in them, loopback
// and private ranges included. Other names can do the same: a Worker cannot
// see the resolved address, so this list is a filter, not a guarantee.
const ADDRESS_NAMES = ["nip.io", "sslip.io", "xip.io", "localtest.me", "lvh.me", "vcap.me", "lacolhost.com", "traefik.me"];

export function checkUrl(raw: string, blockedSuffixes = DEFAULT_BLOCKED): { ok: true; url: URL } | { ok: false; status: "invalid_url" | "blocked_host" } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, status: "invalid_url" };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, status: "invalid_url" };
  if (url.port && url.port !== "443") return { ok: false, status: "blocked_host" };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || /^[0-9.]+$/.test(host) || /^0x/i.test(host) || host.includes(":")) return { ok: false, status: "blocked_host" };
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) return { ok: false, status: "blocked_host" };
  if ([...blockedSuffixes, ...ADDRESS_NAMES].some((s) => host === s || host.endsWith("." + s))) return { ok: false, status: "blocked_host" };
  return { ok: true, url };
}

export async function safeFetchMedia(raw: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const maxRedirects = opts.maxRedirects ?? 3;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000);
  try {
    let current = raw;
    for (let hop = 0; ; hop++) {
      const checked = checkUrl(current, opts.blockedSuffixes ?? DEFAULT_BLOCKED);
      if (!checked.ok) return checked;
      let res: Response;
      try {
        res = await fetch(checked.url.toString(), { redirect: "manual", signal: ctrl.signal, headers: { accept: Object.keys(opts.caps).join(", ") } });
      } catch {
        return { ok: false, status: ctrl.signal.aborted ? "timeout" : "fetch_failed" };
      }
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        const loc = res.headers.get("location");
        if (!loc) return { ok: false, status: `fetch_failed_${res.status}` };
        if (hop + 1 > maxRedirects) return { ok: false, status: "too_many_redirects" };
        try {
          current = new URL(loc, checked.url).toString();
        } catch {
          return { ok: false, status: "invalid_url" };
        }
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, status: `fetch_failed_${res.status}` };
      }
      const mime = (res.headers.get("content-type") || "").split(";")[0]!.trim().toLowerCase();
      const cap = opts.caps[mime];
      if (cap === undefined) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, status: "unsupported_type" };
      }
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > cap) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, status: "too_large" };
      }
      if (!res.body) return { ok: true, mime, bytes: new Uint8Array(0) };
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        let r: ReadableStreamReadResult<Uint8Array>;
        try {
          r = await reader.read();
        } catch {
          return { ok: false, status: ctrl.signal.aborted ? "timeout" : "fetch_failed" };
        }
        if (r.done) break;
        total += r.value.byteLength;
        if (total > cap) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, status: "too_large" };
        }
        chunks.push(r.value);
      }
      const bytes = new Uint8Array(total);
      let off = 0;
      for (const ch of chunks) {
        bytes.set(ch, off);
        off += ch.byteLength;
      }
      return { ok: true, mime, bytes };
    }
  } finally {
    clearTimeout(timer);
  }
}
