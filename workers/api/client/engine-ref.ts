/**
 * /engine/ref/ harness (REL-304 #35, adopted from the REL-005 #29 spike).
 * Input only through a script call, never through the URL. Exposes
 * `window.__engineRef` for Playwright and the render spike.
 */
import { ENGINE_VERSION, advance, createPlayer, createScene, decodeRecipeV1, encodeRecipeV1, frameIndex, render, type RecipeV1, type StyleId } from "./engine/v1/index";
import { boxDownscale, diffMetrics, type Rgba } from "./engine/compare";

interface Job { recipe: RecipeV1; style: StyleId; captureT: number; width: number; height: number }

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (u8: Uint8Array | Uint8ClampedArray) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000))); return btoa(s); };

function canvasFor(w: number, h: number): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  return cv;
}
function pixels(cv: HTMLCanvasElement): Rgba {
  const c = cv.getContext("2d")!;
  const img = c.getImageData(0, 0, cv.width, cv.height);
  return { width: cv.width, height: cv.height, data: img.data };
}
async function sha256(data: Uint8Array | Uint8ClampedArray): Promise<string> {
  const view = new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
  return hex(await crypto.subtle.digest("SHA-256", view));
}
function toPng(cv: HTMLCanvasElement): Promise<Blob> {
  return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("toBlob returned null"))), "image/png"));
}

let last: HTMLCanvasElement | null = null;

const api = {
  ENGINE_VERSION,
  frameIndex,
  /** Render; returns hash of decoded RGBA, timings, and keeps the canvas for follow-up calls. */
  async render(job: Job) {
    const t0 = performance.now();
    const cv = canvasFor(job.width, job.height);
    render(cv.getContext("2d")!, job, job);
    const t1 = performance.now();
    const px = pixels(cv);
    const sha256_pixels = await sha256(px.data);
    last = cv;
    return { engine_version: ENGINE_VERSION, ms_render: t1 - t0, ms_total: performance.now() - t0, sha256_pixels, width: job.width, height: job.height };
  },
  /** PNG of the last render: sha256 of the file, byte length, and base64 when asked. */
  async lastPng(opts: { withBytes?: boolean } = {}) {
    if (!last) throw new Error("nothing rendered");
    const blob = await toPng(last);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { bytes: bytes.length, sha256_file: await sha256(bytes), png_b64: opts.withBytes ? b64(bytes) : undefined };
  },
  /**
   * PUT the last render's PNG to `url` (presigned R2 URL or the spike Worker's
   * upload route). The bytes go page → storage, never through the browser
   * control connection (32 MiB message cap).
   */
  async uploadLast(url: string, headers: Record<string, string> = {}) {
    if (!last) throw new Error("nothing rendered");
    const blob = await toPng(last);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const res = await fetch(url, { method: "PUT", headers: { "content-type": "image/png", ...headers }, body: bytes });
    return { status: res.status, bytes: bytes.length, sha256_file: await sha256(bytes) };
  },
  /** Box-downscaled RGBA of the last render, base64. */
  lastDownscaled(w: number, h: number) {
    if (!last) throw new Error("nothing rendered");
    const d = boxDownscale(pixels(last), w, h);
    return { width: w, height: h, rgba_b64: b64(d.data) };
  },
  compare(a: { width: number; height: number; rgba_b64: string }, b: { width: number; height: number; rgba_b64: string }, channel = 16) {
    const dec = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
    return diffMetrics({ width: a.width, height: a.height, data: dec(a.rgba_b64) }, { width: b.width, height: b.height, data: dec(b.rgba_b64) }, channel);
  },
  /** Live player on a visible canvas; resolves when it reaches `untilT` ms. */
  playUntil(job: Omit<Job, "captureT">, untilT: number, opts: { attach?: boolean } = {}) {
    const cv = canvasFor(job.width, job.height);
    if (opts.attach !== false) document.body.appendChild(cv);
    return new Promise<{ frame: number; captureT: number; sha256_pixels: string }>((resolve) => {
      const target = frameIndex(untilT);
      const player = createPlayer(cv, job, { maxFrame: target });
      const poll = () => {
        if (player.frame >= target) {
          player.stop();
          last = cv;
          sha256(pixels(cv).data).then((h) => resolve({ frame: player.frame, captureT: player.captureT, sha256_pixels: h }));
        } else requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    });
  },
  /**
   * Divergence probe (REL-005 #29). Hashes the canvas at each checkpoint
   * frame for one drawing pattern, so live and direct can be compared frame
   * by frame with identical input and canvas size:
   * - direct: a fresh render() per checkpoint (one call, save/restore)
   * - sync: one scene, advance(0) then one frame per advance() call, no yield (the player's call pattern)
   * - yield: as sync, awaiting a frame between calls; `attach` adds the canvas to the page
   * `readback: false` hashes only the last checkpoint, so no read happens mid-run.
   */
  async probe(job: Omit<Job, "captureT">, checkpoints: number[], mode: "direct" | "sync" | "yield", opts: { attach?: boolean; readback?: boolean; ground?: "player" | "once" } = {}) {
    const out: Array<{ frame: number; sha: string }> = [];
    const size = { width: job.width, height: job.height };
    if (mode === "direct") {
      for (const f of checkpoints) {
        const cv = canvasFor(job.width, job.height);
        render(cv.getContext("2d")!, { ...job, captureT: Math.round((f * 1000) / 30) }, size);
        out.push({ frame: f, sha: await sha256(pixels(cv).data) });
      }
      return out;
    }
    const cv = canvasFor(job.width, job.height);
    if (opts.attach) document.body.appendChild(cv);
    const c = cv.getContext("2d")!;
    const scene = createScene({ ...job, captureT: 0 });
    // the player paints the ground in createPlayer and again on its first advance (scene.frame is still 0)
    advance(c, scene, 0, size);
    const last = checkpoints[checkpoints.length - 1];
    const want = new Set(opts.readback === false ? [last] : checkpoints);
    for (let f = 1; f <= last; f++) {
      if (mode === "yield") await new Promise((r) => requestAnimationFrame(() => r(null)));
      advance(c, scene, f, size);
      if (want.has(f)) out.push({ frame: f, sha: await sha256(pixels(cv).data) });
    }
    cv.remove();
    return out;
  },
  /**
   * Fade micro-repro (REL-005 #29): fill a small canvas with `from`, then
   * paint rgba(250,250,247,alpha) over it n times (yielding a frame between
   * paints when `attach`), and return the red channel after each checkpoint.
   * Shows where 8-bit rounding stops a low-alpha fade on this backend.
   */
  async fadeProbe(from: number, alpha: number, checkpoints: number[], opts: { attach?: boolean } = {}) {
    const cv = canvasFor(64, 64);
    if (opts.attach) document.body.appendChild(cv);
    const c = cv.getContext("2d")!;
    c.fillStyle = `rgb(${from},${from},${from})`; c.fillRect(0, 0, 64, 64);
    const out: Array<{ n: number; r: number }> = [];
    const last = checkpoints[checkpoints.length - 1];
    for (let i = 1; i <= last; i++) {
      if (opts.attach) await new Promise((r) => requestAnimationFrame(() => r(null)));
      c.fillStyle = `rgba(250,250,247,${alpha})`; c.fillRect(0, 0, 64, 64);
      if (checkpoints.includes(i)) out.push({ n: i, r: c.getImageData(32, 32, 1, 1).data[0] });
    }
    cv.remove();
    return out;
  },
  /** Player capture at `captureT` with a record, then re-render the record. */
  async captureAndReplay(job: Omit<Job, "captureT">, captureT: number) {
    const cv = canvasFor(job.width, job.height);
    const player = createPlayer(cv, job, { raf: () => 0, caf: () => undefined });
    player.seek(captureT);
    const rec = player.record("sample");
    const shot = await sha256(pixels(cv).data);
    const again = await api.render({ recipe: decodeRecipeV1(rec.recipe), style: rec.style, captureT: rec.capture_t_ms, width: job.width, height: job.height });
    return { record: { ...rec, recipe: Array.from(rec.recipe) }, sha_capture: shot, sha_replay: again.sha256_pixels };
  },
  encode: (r: RecipeV1) => Array.from(encodeRecipeV1(r)),
};

declare global { interface Window { __engineRef: typeof api } }
window.__engineRef = api;
document.documentElement.dataset.engineRef = ENGINE_VERSION;
