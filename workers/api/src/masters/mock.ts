/**
 * REL-307 (#53): deterministic mock master renderer. Never used in
 * production: the service refuses it unless MASTER_RENDER_MOCK === "1" and
 * ENVIRONMENT !== "production". Its output is a valid master (exact size,
 * 8-bit RGB, sRGB + pHYs 300 dpi, no metadata) whose pixels depend only on
 * (piece_id, variant_id, crop_hash, engine_version), so repeated renders
 * reproduce the same SHA-256, which the reproducibility fixtures rely on.
 */
import { PNG_SIG, chunk, concat, deflate, ihdr, physChunk, SRGB_CHUNK } from "./png";
import type { MasterJob, MasterRenderer, RenderedMaster } from "./types";

async function seedOf(job: MasterJob): Promise<Uint8Array> {
  const s = `${job.piece_id}|${job.variant_id}|${job.crop_hash}|${job.engine_version}`;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

/** Rows: bands whose colour comes from the seed, so the file compresses well. */
function* rows(w: number, h: number, seed: Uint8Array): Generator<Uint8Array> {
  const row = new Uint8Array(1 + w * 3);
  for (let y = 0; y < h; y++) {
    const band = Math.floor((y * 8) / h);
    const r = seed[band * 3 % 32], g = seed[(band * 3 + 1) % 32], b = seed[(band * 3 + 2) % 32];
    row[0] = 0;
    for (let x = 0; x < w; x++) { const o = 1 + x * 3; const k = x < w / 2 ? 0 : 32; row[o] = r ^ k; row[o + 1] = g; row[o + 2] = b; }
    yield row;
  }
}

export async function mockMasterPng(job: MasterJob, opts: { omitSrgb?: boolean; extra?: Uint8Array } = {}): Promise<Uint8Array> {
  const seed = await seedOf(job);
  const idat = await deflate(rows(job.width_px, job.height_px, seed));
  return concat([
    PNG_SIG, ihdr(job.width_px, job.height_px, 2),
    ...(opts.omitSrgb ? [] : [SRGB_CHUNK()]), physChunk(300),
    ...(opts.extra ? [opts.extra] : []),
    chunk("IDAT", idat), chunk("IEND", new Uint8Array(0)),
  ]);
}

/** The preview is a small mock too: ≤ 1200 px on the long side. */
export async function mockPreviewPng(job: MasterJob): Promise<Uint8Array> {
  const k = Math.min(1, 1200 / Math.max(job.width_px, job.height_px));
  const w = Math.max(1, Math.round(job.width_px * k)), h = Math.max(1, Math.round(job.height_px * k));
  return mockMasterPng({ ...job, width_px: w, height_px: h });
}

export const mockRenderer: MasterRenderer = {
  version: "mock-1",
  inline: true,
  async render(job: MasterJob): Promise<RenderedMaster> {
    return { master: await mockMasterPng(job), preview: await mockPreviewPng(job) };
  },
};
