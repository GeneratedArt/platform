// Webhook signature verification (REL-404 #60). The provider signs
// `${timestamp}.${raw body}` with HMAC-SHA256; the header carries `t=` and
// one or more `v1=` values. Verified over the raw bytes as received: the
// body is never re-serialised before checking. Constant-time comparison.

export const TOLERANCE_S = 300;

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
}

export type VerifyResult = { ok: true; timestamp: number } | { ok: false; reason: "missing" | "malformed" | "stale" | "mismatch" };

export async function verifySignature(raw: string, header: string | null | undefined, secrets: string[], now: number, tolerance = TOLERANCE_S): Promise<VerifyResult> {
  if (!header) return { ok: false, reason: "missing" };
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && /^\d{1,12}$/.test(v ?? "")) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/.test(v ?? "")) v1.push(v!);
  }
  if (t === null || v1.length === 0) return { ok: false, reason: "malformed" };
  if (Math.abs(now - t) > tolerance) return { ok: false, reason: "stale" };
  for (const secret of secrets) {
    if (!secret) continue;
    const expected = await hmacHex(secret, `${t}.${raw}`);
    if (v1.some((s) => safeEqual(s, expected))) return { ok: true, timestamp: t };
  }
  return { ok: false, reason: "mismatch" };
}
