/**
 * REL-303 (#45): the kept number, computed on the server at Keep.
 *
 *   kept_number = hex(HMAC-SHA-256(SIGNAL_SALT, message))
 *   message = ASCII "ga-keep-number-v1" · 0x00
 *           · schema_version uint16 BE
 *           · engine_version (uint8 length + UTF-8)
 *           · style_id       (uint8 length + UTF-8)
 *           · point count uint16 BE · points uint16 BE
 *
 * The number is shown to the owner only, in the body of their own piece
 * responses. It is never a path, header, filename, R2 key, log field or
 * analytics value. The engine does not read it, so a lost salt loses the
 * numbers but not the pictures.
 */

export const NUMBER_VERSION = 1;
/** Bump with a new SIGNAL_SALT; keep the old secret readable for recomputation. */
export const SALT_VERSION = 1;
export const MIN_SALT_LENGTH = 32;
const DOMAIN = "ga-keep-number-v1";

export class NumberError extends Error {
  constructor(public code: "salt_unconfigured" | "invalid_input") {
    super(code);
    this.name = "NumberError";
  }
}

export interface NumberInput {
  schema_version: number;
  engine_version: string;
  style_id: string;
  points_q16: readonly number[];
}

function lp(s: string): Uint8Array {
  const b = new TextEncoder().encode(s);
  if (b.length > 255) throw new NumberError("invalid_input");
  const out = new Uint8Array(1 + b.length);
  out[0] = b.length;
  out.set(b, 1);
  return out;
}

export function canonicalRecipeBytes(input: NumberInput): Uint8Array {
  const { schema_version, engine_version, style_id, points_q16 } = input;
  if (!Number.isInteger(schema_version) || schema_version < 0 || schema_version > 0xffff) throw new NumberError("invalid_input");
  if (points_q16.length < 2 || points_q16.length > 600) throw new NumberError("invalid_input");
  const head = new TextEncoder().encode(DOMAIN);
  const ev = lp(engine_version), st = lp(style_id);
  const out = new Uint8Array(head.length + 1 + 2 + ev.length + st.length + 2 + points_q16.length * 2);
  let o = 0;
  out.set(head, o); o += head.length;
  out[o++] = 0;
  out[o++] = schema_version >>> 8; out[o++] = schema_version & 0xff;
  out.set(ev, o); o += ev.length;
  out.set(st, o); o += st.length;
  out[o++] = points_q16.length >>> 8; out[o++] = points_q16.length & 0xff;
  for (const p of points_q16) {
    if (!Number.isInteger(p) || p < 0 || p > 0xffff) throw new NumberError("invalid_input");
    out[o++] = p >>> 8; out[o++] = p & 0xff;
  }
  return out;
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

export interface KeptNumber { kept_number: string; number_version: number; salt_version: number }

/** Fails closed: a missing or short salt throws `salt_unconfigured`. */
export async function deriveKeptNumber(salt: string | undefined, input: NumberInput): Promise<KeptNumber> {
  if (typeof salt !== "string" || salt.length < MIN_SALT_LENGTH) throw new NumberError("salt_unconfigured");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, canonicalRecipeBytes(input));
  return { kept_number: hex(mac), number_version: NUMBER_VERSION, salt_version: SALT_VERSION };
}
