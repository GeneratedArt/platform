/**
 * REL-305 (#46): recipe objects, AES-256-GCM with Web Crypto.
 *
 * Object layout: 1 byte format version (1) · 1 byte key version · 12 byte
 * random IV · ciphertext and 16 byte tag. AAD is `ga-recipe-v1|{piece_id}`,
 * so an object copied to another piece id fails to decrypt.
 * Plaintext: JSON {schema_version, engine_version, style_id, capture_t_ms, points_q16}.
 */
export const RECIPE_FORMAT = 1;

export interface RecipePlaintext {
  schema_version: number;
  engine_version: string;
  style_id: string;
  capture_t_ms: number;
  points_q16: number[];
}

export class PieceCryptoError extends Error {
  constructor(public code: "key_unconfigured" | "bad_object" | "decrypt_failed") {
    super(code);
    this.name = "PieceCryptoError";
  }
}

export interface PieceKeys { [version: number]: string | undefined }
export const pieceKeys = (env: { PIECE_KEY_V1?: string; PIECE_KEY_V2?: string }): PieceKeys => ({ 1: env.PIECE_KEY_V1, 2: env.PIECE_KEY_V2 });

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function importKey(b64: string | undefined): Promise<CryptoKey> {
  if (!b64) throw new PieceCryptoError("key_unconfigured");
  let raw: Uint8Array;
  try { raw = b64decode(b64); } catch { throw new PieceCryptoError("key_unconfigured"); }
  if (raw.length !== 32) throw new PieceCryptoError("key_unconfigured");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

const aad = (pieceId: string) => new TextEncoder().encode(`ga-recipe-v1|${pieceId}`);

export async function encryptRecipe(keyB64: string | undefined, keyVersion: number, pieceId: string, plain: RecipePlaintext): Promise<Uint8Array> {
  const key = await importKey(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new TextEncoder().encode(JSON.stringify({
    schema_version: plain.schema_version, engine_version: plain.engine_version, style_id: plain.style_id,
    capture_t_ms: plain.capture_t_ms, points_q16: plain.points_q16,
  }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(pieceId) }, key, body));
  const out = new Uint8Array(2 + 12 + ct.length);
  out[0] = RECIPE_FORMAT;
  out[1] = keyVersion;
  out.set(iv, 2);
  out.set(ct, 14);
  return out;
}

export function keyVersionOf(obj: Uint8Array): number {
  if (obj.length < 2 + 12 + 16 || obj[0] !== RECIPE_FORMAT) throw new PieceCryptoError("bad_object");
  return obj[1];
}

export async function decryptRecipe(keys: PieceKeys, pieceId: string, obj: Uint8Array): Promise<RecipePlaintext> {
  const v = keyVersionOf(obj);
  const key = await importKey(keys[v]);
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: obj.subarray(2, 14), additionalData: aad(pieceId) }, key, obj.subarray(14));
    return JSON.parse(new TextDecoder().decode(pt)) as RecipePlaintext;
  } catch {
    throw new PieceCryptoError("decrypt_failed");
  }
}
