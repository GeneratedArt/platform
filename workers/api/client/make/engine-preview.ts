/**
 * What /make/ draws on screen in steps 2 and 3 (REL-304 #35): engine v1, for the visitor's own
 * window and for the examples. S05 owns this module; the shell (make.ts, S03) calls it.
 *
 * The picture on screen, the capture (make/keep-capture.ts) and the print master are the same
 * function of (recipe, style, capture time). Step 3 also draws at the capture's own size, so the
 * frame the visitor stops on and the image that is captured are the same pixels.
 * Every canvas is drawn at the engine's 3:4 and fitted inside its box, never stretched to it.
 */
import { LOGICAL_H, LOGICAL_W, advance, context2d, createPlayer, createScene, frameIndex, FPS, isStyleId, seedFor, type RecipeV1, type StyleId } from "../engine/v1/index";
import { KEEP_CAPTURE_SIZE, canonicalRecipe } from "./keep-capture";
import { inSlices } from "./slices";

/** Frame shown in a style preview: 110 fixed steps, about 3.7 s into the drawing. */
export const PREVIEW_FRAME = 110;
/** The live drawing opens here: the engine starts on blank paper, and a capture taken at once must be a picture (#48). */
const OPENING_MS = 1000;
const SLICE_MS = 16;

/** Size a style preview to the largest 3:4 picture its box holds (device pixels, at most 2x). */
export function fitCanvas(cv: HTMLCanvasElement): void {
  const w = cv.clientWidth || 300, h = cv.clientHeight || 400, dpr = Math.min(2, window.devicePixelRatio || 1);
  const k = Math.min(w / LOGICAL_W, h / LOGICAL_H) * dpr;
  cv.style.objectFit = "contain";
  cv.width = Math.max(1, Math.round(LOGICAL_W * k));
  cv.height = Math.max(1, Math.round(LOGICAL_H * k));
}

/** The engine's seed for this window and style: the "preview number" on the page. */
export function previewSeed(points: number[], style: string): number {
  return isStyleId(style) ? seedFor(canonicalRecipe(points), style) : 0;
}

/** The colours the engine draws this window and style in, for the text description. */
export function previewPalette(points: number[], style: string): { h: number; s: number; l: number }[] {
  return isStyleId(style) ? createScene({ recipe: canonicalRecipe(points), style, captureT: 0 }).st.pal : [];
}

/**
 * Paint one still per canvas (style id in `data-example`), in slices with a yield between them
 * (REL-603 #96): no single task blocks input on a slow phone. A canvas rasterises its draws when
 * its picture is copied out, so each slice times its steps and the copy together and sets the
 * next slice's step count to fit SLICE_MS. Stops as soon as `current()` is false.
 */
export function paintStylePreviews(cvs: HTMLCanvasElement[], points: number[], current: () => boolean): void {
  const recipe = canonicalRecipe(points), queue = cvs.slice();
  type Job = { cv: HTMLCanvasElement; back: HTMLCanvasElement; scene: ReturnType<typeof createScene> };
  let job: Job | null = null, perSlice = 1;
  const tick = () => {
    if (!current()) return;
    if (!job) {
      let cv: HTMLCanvasElement | undefined;
      while ((cv = queue.shift()) && !(cv.isConnected && isStyleId(cv.dataset.example))) { /* left the page, or not a style */ }
      if (!cv) return;
      fitCanvas(cv);
      const back = document.createElement("canvas");
      back.width = cv.width; back.height = cv.height;
      job = { cv, back, scene: createScene({ recipe, style: cv.dataset.example as StyleId, captureT: 0 }) };
      // Setting a preview up is a task of its own; its first steps start in the next one.
      setTimeout(tick, 0);
      return;
    }
    const t0 = performance.now(), { cv, back, scene } = job, from = scene.frame;
    const to = Math.min(PREVIEW_FRAME, from + perSlice), c = context2d(back), out = context2d(cv);
    if (!c || !out) return;
    advance(c, scene, to, back);
    out.drawImage(back, 0, 0);
    const took = performance.now() - t0;
    perSlice = Math.max(1, Math.min(PREVIEW_FRAME, Math.round((to - from) * SLICE_MS / Math.max(1, took))));
    if (scene.frame >= PREVIEW_FRAME) { cv.dataset.painted = String(scene.frame); job = null; }
    setTimeout(tick, 0);
  };
  tick();
}

/** What step 3 needs of a player. `captureT` is the time asked for, also while that frame is being drawn. */
export interface PreviewPlayer {
  readonly captureT: number;
  pause(): void;
  play(): void;
  /** Draw the frame at `ms`, in short tasks. */
  seek(ms: number): void;
  stop(): void;
  /** Resolves when the frame last asked for is on screen (or the player was stopped). */
  settled(): Promise<void>;
}

/**
 * Step 3's live drawing, from OPENING_MS on. `still` (reduced motion) draws one finished frame at
 * `periodS`, shows nothing before it is finished, and runs no animation loop. A far-away frame is
 * drawn in short tasks (#96); `cv` is aria-busy meanwhile. Null when the style or recipe cannot be drawn.
 */
export function startPlayer(cv: HTMLCanvasElement, points: number[], style: string, opts: { still: boolean; periodS: number }): PreviewPlayer | null {
  if (!isStyleId(style) || points.length < 2) return null;
  const recipe: RecipeV1 = canonicalRecipe(points), { width, height } = KEEP_CAPTURE_SIZE;
  // Thin strokes build up differently at another resolution, so no resizing to the box here.
  cv.style.objectFit = "contain";
  cv.width = width; cv.height = height;
  // Reduced motion: the player draws out of sight, and only finished frames are copied to the page.
  const stage = opts.still ? Object.assign(document.createElement("canvas"), { width, height }) : cv;
  const player = createPlayer(stage, { recipe, style }, opts.still ? { raf: () => 0, caf: () => {} } : {});
  const probe = context2d(stage), out = context2d(cv);
  let playing = true, job = 0, target: number | null = null, done: Promise<void> = Promise.resolve();
  const at = (frame: number) => Math.round((frame * 1000) / FPS);
  const seek = (ms: number) => {
    const mine = ++job, to = frameIndex(ms);
    target = to;
    cv.setAttribute("aria-busy", "true");
    player.pause(); // the clock waits for the frame asked for
    if (to < player.frame) player.seek(0); // back to the start; the painters accumulate
    done = inSlices(player.frame, to, (f) => { if (f > player.frame) player.seek(at(f)); probe?.getImageData(0, 0, 1, 1); }, () => mine === job).then((ok) => {
      if (!ok) return;
      if (stage !== cv && out) { out.globalCompositeOperation = "copy"; out.drawImage(stage, 0, 0); out.globalCompositeOperation = "source-over"; }
      target = null;
      cv.removeAttribute("aria-busy");
      if (playing) player.play();
    });
  };
  seek(opts.still ? Math.round(opts.periodS * 1000) : OPENING_MS);
  return {
    get captureT() { return target === null ? player.captureT : at(target); },
    pause() { playing = false; player.pause(); },
    play() { playing = true; if (target === null) player.play(); },
    seek,
    stop() { job++; target = null; cv.removeAttribute("aria-busy"); player.stop(); },
    async settled() { let d; do { d = done; await d; } while (d !== done); },
  };
}
