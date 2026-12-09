/**
 * REL-303 (#45): recognise shipped example recipes on the server. A match
 * stamps the piece `sample` whatever the client sent. Exact match only;
 * no unsalted digest of a visitor's recipe is stored or logged.
 */
import { SAMPLE_RECIPE_DIGESTS } from "./sample-recipes";

export async function sampleDigest(points_q16: readonly number[]): Promise<string> {
  const b = new Uint8Array(points_q16.length * 2);
  points_q16.forEach((v, i) => { b[i * 2] = v >>> 8; b[i * 2 + 1] = v & 0xff; });
  const h = await crypto.subtle.digest("SHA-256", b);
  return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** 'sample' when the points equal a shipped example, else the client's class. */
export async function classifySource<T extends string>(points_q16: readonly number[], claimed: T): Promise<T | "sample"> {
  return SAMPLE_RECIPE_DIGESTS.has(await sampleDigest(points_q16)) ? "sample" : claimed;
}
