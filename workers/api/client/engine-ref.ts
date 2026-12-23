/**
 * /engine/ref/ harness (REL-304 #35, adopted from the REL-005 #29 spike).
 * Input only through a script call, never through the URL. Exposes
 * `window.__engineRef` for Playwright and the render spike.
 */
import { ENGINE_VERSION, advance, context2d, createPlayer, createScene, decodeRecipeV1, encodeRecipeV1, frameIndex, render, type RecipeV1, type StyleId } from "./engine/v1/index";
import { boxDownscale, diffMetrics, type Rgba } from "./engine/compare";
import { masterPart, renderMaster } from "./render-print";

interface Job { recipe: RecipeV1; style: StyleId; captureT: number; width: number; height: number; /** diagnostic only: the context as acquired before option B (getContext("2d") with no settings) */ legacyContext?: boolean }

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


/**
 * Op recorder (REL-005 #29 classification): a Proxy over a real 2D context
 * that logs every method call and property write, in order, with numbers in
 * their exact shortest form. Two browsers that log the same stream computed
 * the same drawing commands; any pixel difference left is the backend's
 * rasterisation. Gradients are logged by id so a stream can be replayed.
 */
type Op = [string, ...unknown[]];
function recorder(real: CanvasRenderingContext2D, ops: Op[]): CanvasRenderingContext2D {
  const grads = new Map<object, number>();
  const enc = (v: unknown): unknown => (typeof v === "number" ? String(v) : v && typeof v === "object" && grads.has(v) ? { g: grads.get(v) } : v);
  return new Proxy(real, {
    get(t, k) {
      const v = Reflect.get(t, k, t);
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        ops.push([String(k), ...args.map(enc)]);
        const out = (v as (...a: unknown[]) => unknown).apply(t, args);
        if (out && typeof out === "object" && /Gradient$/.test(String(k))) {
          const id = grads.size; grads.set(out, id);
          ops.push(["g.id", id]);
          const g = out as CanvasGradient;
          return { addColorStop: (o: number, c: string) => { ops.push(["g.addColorStop", id, String(o), c]); g.addColorStop(o, c); }, __real: g };
        }
        return out;
      };
    },
    set(t, k, v) {
      const real = v && typeof v === "object" && "__real" in (v as object) ? (v as { __real: CanvasGradient }).__real : v;
      if (real !== v) { const id = [...grads.entries()].find(([o]) => o === real)?.[1]; ops.push(["=", String(k), { g: id }]); }
      else ops.push(["=", String(k), enc(v)]);
      return Reflect.set(t, k, real, t);
    },
  });
}
/** Replays the first `n` ops of a recorded stream on `c`. */
function replay(c: CanvasRenderingContext2D, ops: Op[], n: number): void {
  const grads = new Map<number, CanvasGradient>();
  let made: CanvasGradient | null = null;
  const dec = (v: unknown): unknown => (typeof v === "string" && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v) ? Number(v) : v && typeof v === "object" && "g" in (v as object) ? grads.get((v as { g: number }).g) : v);
  for (let i = 0; i < n && i < ops.length; i++) {
    const [name, ...args] = ops[i];
    if (name === "=") { (c as unknown as Record<string, unknown>)[args[0] as string] = dec(args[1]); continue; }
    if (name === "g.id") { if (made) grads.set(args[0] as number, made); continue; }
    if (name === "g.addColorStop") { grads.get(args[0] as number)?.addColorStop(Number(args[1]), args[2] as string); continue; }
    const out = (c as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args.map(dec));
    if (/Gradient$/.test(name)) made = out as CanvasGradient;
  }
}
const STATE_KEYS = ["globalCompositeOperation", "globalAlpha", "fillStyle", "strokeStyle", "lineWidth", "lineCap", "lineJoin", "miterLimit", "imageSmoothingEnabled"] as const;
type CtxState = { t: DOMMatrix; p: Record<string, unknown> };
const stateOf = (c: CanvasRenderingContext2D): CtxState => ({ t: c.getTransform(), p: Object.fromEntries(STATE_KEYS.map((k) => [k, (c as unknown as Record<string, unknown>)[k]])) });
function setState(c: CanvasRenderingContext2D, s: CtxState): void {
  c.setTransform(s.t);
  for (const k of STATE_KEYS) (c as unknown as Record<string, unknown>)[k] = s.p[k];
}
let kept: { key: string; before: ImageData; state: CtxState; ops: Op[] } | null = null;

let last: HTMLCanvasElement | null = null;

const api = {
  ENGINE_VERSION,
  /** REL-307 (#53): the print master, driven by src/masters/browser.ts. */
  renderMaster,
  masterPart,
  frameIndex,
  /** Render; returns hash of decoded RGBA, timings, and keeps the canvas for follow-up calls. */
  async render(job: Job) {
    const t0 = performance.now();
    const cv = canvasFor(job.width, job.height);
    render((job.legacyContext ? cv.getContext("2d") : context2d(cv))!, job, job);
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
   * Live preview cost (REL-005 #29 option B): the player's pattern on an attached canvas (draw on
   * a detached canvas, copy each frame to the visible one), one frame per animation frame, timing
   * each frame's draw and copy. `legacyContext` acquires both contexts as before option B.
   */
  async liveCost(job: Omit<Job, "captureT">, frames: number, opts: { legacyContext?: boolean } = {}) {
    const size = { width: job.width, height: job.height };
    const vis = canvasFor(job.width, job.height), back = canvasFor(job.width, job.height);
    document.body.appendChild(vis);
    const get = (cv: HTMLCanvasElement) => (opts.legacyContext ? cv.getContext("2d") : context2d(cv))! as CanvasRenderingContext2D;
    const out = get(vis), c = get(back);
    const scene = createScene({ ...job, captureT: 0 });
    advance(c, scene, 0, size);
    const per: number[] = [];
    for (let f = 1; f <= frames; f++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const t = performance.now();
      advance(c, scene, f, size);
      out.save(); out.setTransform(1, 0, 0, 1, 0, 0); out.globalCompositeOperation = "copy"; out.drawImage(back, 0, 0); out.restore();
      per.push(performance.now() - t);
    }
    const sha = await sha256(out.getImageData(0, 0, job.width, job.height).data);
    vis.remove();
    const s = [...per].sort((a, b) => a - b), q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    return { frames, ms_median: q(0.5), ms_p95: q(0.95), ms_max: s[s.length - 1], ms_total: per.reduce((a, b) => a + b, 0), sha256_pixels: sha };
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
        render(context2d(cv)!, { ...job, captureT: Math.round((f * 1000) / 30) }, size);
        out.push({ frame: f, sha: await sha256(pixels(cv).data) });
      }
      return out;
    }
    const cv = canvasFor(job.width, job.height);
    if (opts.attach) document.body.appendChild(cv);
    const c = context2d(cv)!;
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
  /**
   * Op-stream probe (REL-005 #29 classification). The player's call pattern
   * without yielding (equal to direct, asserted in engine.probe), through the
   * recorder: for every frame 1..last, a 16-hex hash of that frame's ops and
   * of the canvas after it. Keeps frame `keep`'s ops, the canvas before it and
   * the context state, for opsSlice / rasterCuts.
   */
  async opsFrames(job: Omit<Job, "captureT">, last: number, keep = 0) {
    const cv = canvasFor(job.width, job.height), real = context2d(cv)! as CanvasRenderingContext2D;
    let ops: Op[] = [];
    const c = recorder(real, { push: (...o: Op[]) => ops.push(...o) } as unknown as Op[]);
    const size = { width: job.width, height: job.height };
    const scene = createScene({ ...job, captureT: 0 });
    const short = async (d: Uint8Array | Uint8ClampedArray) => (await sha256(d)).slice(0, 16);
    advance(c, scene, 0, size);
    const frames: Array<{ frame: number; n: number; ops: string; px: string }> = [];
    for (let f = 1; f <= last; f++) {
      if (f === keep) kept = { key: `${job.style}:${job.width}`, before: real.getImageData(0, 0, job.width, job.height), state: stateOf(real), ops: [] };
      ops = [];
      advance(c, scene, f, size);
      if (f === keep && kept) kept.ops = ops;
      frames.push({ frame: f, n: ops.length, ops: await short(new TextEncoder().encode(JSON.stringify(ops))), px: await short(real.getImageData(0, 0, job.width, job.height).data) });
    }
    return frames;
  },
  /** Ops [from, from+count) of the kept frame, as JSON strings. */
  opsSlice(from: number, count: number) {
    const ops = kept?.ops ?? [];
    return { n: ops.length, ops: ops.slice(from, from + count).map((o) => JSON.stringify(o)) };
  },
  /**
   * Raster bisection on the kept frame: from the canvas and state before it,
   * replay its first n ops for each n in `cuts` and hash the pixels. With the
   * same ops and the same starting pixels in two browsers, the first cut where
   * the hashes part brackets the first op the two backends rasterise apart.
   * `rgba: true` returns the RGBA (base64) of the last cut as well.
   */
  async rasterCuts(cuts: number[], opts: { rgba?: boolean } = {}) {
    if (!kept) throw new Error("no kept frame");
    const k = kept;
    const out: Array<{ n: number; sha: string }> = [];
    let rgba: string | undefined;
    for (const n of cuts) {
      const cv = canvasFor(k.before.width, k.before.height), c = context2d(cv)! as CanvasRenderingContext2D;
      c.putImageData(k.before, 0, 0);
      setState(c, k.state);
      replay(c, k.ops, n);
      const px = c.getImageData(0, 0, cv.width, cv.height).data;
      out.push({ n, sha: (await sha256(px)).slice(0, 16) });
      if (opts.rgba && n === cuts[cuts.length - 1]) rgba = b64(px);
    }
    return { cuts: out, rgba };
  },
  /**
   * Single-segment stroke micro-repro (REL-005 #29): one moveTo/lineTo/stroke
   * on the paper colour per variant, on a small canvas, returning its RGBA
   * (base64). Compared across browsers it shows which stroke parameter the
   * backends rasterise apart. `fill` variants draw a fillRect instead.
   */
  strokeProbe(variants: Array<{ size: number; scale: number; lineWidth: number; cap: CanvasLineCap; alpha: number; from: [number, number]; to: [number, number]; fill?: boolean }>) {
    return variants.map((v) => {
      const cv = canvasFor(v.size, v.size), c = cv.getContext("2d")!;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.fillStyle = "#FAFAF7"; c.fillRect(0, 0, v.size, v.size);
      c.setTransform(v.scale, 0, 0, v.scale, 0, 0);
      const col = `hsla(117,75%,39%,${v.alpha})`;
      if (v.fill) { c.fillStyle = col; c.fillRect(v.from[0], v.from[1], v.to[0] - v.from[0], v.to[1] - v.from[1]); }
      else { c.strokeStyle = col; c.lineWidth = v.lineWidth; c.lineCap = v.cap; c.beginPath(); c.moveTo(v.from[0], v.from[1]); c.lineTo(v.to[0], v.to[1]); c.stroke(); }
      return b64(c.getImageData(0, 0, v.size, v.size).data);
    });
  },
  /**
   * Ablation of the first op WebKit rasterises apart in flow (engine.ops, frame 1, op 13): the
   * paper, optionally the 1.1 % fade fill, then one stroke, on the engine's own 600×800 canvas at
   * scale 0.5. Each variant changes one thing; the RGBA of the 24×24 box around the segment is
   * returned (base64) for comparison across browsers.
   */
  flowOpAblation(variants: Array<{ fade: boolean; fadeAlpha?: number; from: [number, number]; to: [number, number]; lineWidth: number; color: string; cap?: CanvasLineCap; small?: boolean; willReadFrequently?: boolean }>) {
    return variants.map((v) => {
      // `small`: a 64x64 canvas translated so the same device pixels land in it (canvas size only changes)
      const x0 = Math.floor(Math.min(v.from[0], v.to[0]) / 2) - 8, y0 = Math.floor(Math.min(v.from[1], v.to[1]) / 2) - 8;
      const cv = v.small ? canvasFor(64, 64) : canvasFor(600, 800);
      const c = (v.willReadFrequently ? cv.getContext("2d", { willReadFrequently: true }) : cv.getContext("2d"))!;
      c.setTransform(0.5, 0, 0, 0.5, v.small ? -x0 : 0, v.small ? -y0 : 0);
      c.globalCompositeOperation = "source-over";
      c.fillStyle = "#FAFAF7"; c.fillRect(0, 0, 1200, 1600);
      if (v.fade) { c.fillStyle = `rgba(250,250,247,${v.fadeAlpha ?? 0.011})`; c.fillRect(0, 0, 1200, 1600); }
      c.strokeStyle = v.color; c.lineWidth = v.lineWidth; if (v.cap) c.lineCap = v.cap;
      c.beginPath(); c.moveTo(v.from[0], v.from[1]); c.lineTo(v.to[0], v.to[1]); c.stroke();
      return b64(v.small ? c.getImageData(0, 0, 24, 24).data : c.getImageData(x0, y0, 24, 24).data);
    });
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
