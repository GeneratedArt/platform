/**
 * Engine v1 randomness. Every random number an engine-v1 painter uses comes
 * from `prng(seed)`; `Math.random` is forbidden under client/engine/.
 *
 * FROZEN once 1.0.0 ships: a change here changes every kept piece.
 */

/** mulberry32: 32-bit state, identical to the generator in client/art/bioart.ts. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit over bytes. */
export function fnv1a(bytes: Uint8Array, h = 0x811c9dc5): number {
  h >>>= 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** ASCII bytes of a short identifier (style ids, version tags). */
export function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0x7f;
  return out;
}
