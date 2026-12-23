/**
 * Engine v1 (REL-304 #35): image = f(recipe, style, engine_version, capture time).
 *
 * - Drawn in one logical space of 1200 × 1600 units (3:4, the D6 print;
 *   the 3600 × 4800 master is exactly 3×). Output size only sets the scale.
 * - Time advances in fixed steps of 1/30 s. The state at capture time T ms is
 *   frameIndex(T) = round(T × 30 / 1000) steps from the seeded initial state.
 * - Seed = FNV-1a over canonical recipe bytes, the style id and the engine
 *   major version. The kept number from REL-303 is not an input.
 * - Forbidden under client/engine/: Math.random, Date, performance.now,
 *   devicePixelRatio, clientWidth, clientHeight, getBoundingClientRect
 *   (enforced by test/engine.recipe.test.mjs).
 */
import { ascii, fnv1a } from "./prng";
import { encodeRecipeV1, validateRecipeV1, type RecipeV1 } from "./recipe";
import { LOGICAL_H, LOGICAL_W, STYLE_IDS, initState, paintGround, sigFrom, step, type Ctx, type PainterState, type StyleId } from "./painters";

export const ENGINE_VERSION = "1.0.0";
export const ENGINE_MAJOR = 1;
export const FPS = 30;
export { LOGICAL_W, LOGICAL_H, STYLE_IDS, type StyleId, type Ctx };
export * from "./recipe";

export interface RenderInput { recipe: RecipeV1; style: StyleId; captureT: number /* ms, integer */ }
/**
 * Output size in device pixels. `view` (REL-307 #53) draws only part of the image: the artwork is
 * `scale`/1000 times the sheet and the sheet's top left corner sits at (x, y)/1000 sheets into it,
 * which is how the proof page places it (client/proof/model.ts artworkBox). Absent = whole image.
 */
export interface RenderSize { width: number; height: number; view?: { x: number; y: number; scale: number } }

/** Capture record kept in the browser until Keep (REL-102 #42 stores it). */
export interface CaptureRecord {
  recipe: Uint8Array;
  style: StyleId;
  engine_version: string;
  capture_t_ms: number;
  source_class: "connect" | "import" | "sample";
}

export function isStyleId(s: unknown): s is StyleId {
  return typeof s === "string" && (STYLE_IDS as readonly string[]).includes(s);
}

export function frameIndex(captureTms: number): number {
  if (!Number.isFinite(captureTms) || captureTms < 0) throw new RangeError("captureT must be a non-negative number of milliseconds");
  return Math.round((captureTms * FPS) / 1000);
}

export function seedFor(recipe: RecipeV1, style: StyleId): number {
  let h = fnv1a(encodeRecipeV1(recipe));
  h = fnv1a(ascii("|" + style + "|"), h);
  h = fnv1a(new Uint8Array([ENGINE_MAJOR]), h);
  return h >>> 0;
}

/**
 * REL-005 (#29) option B, for owner review on #29/#35: the settings of the one 2d context the
 * engine draws into. getContext only applies settings on a canvas's first acquisition, so every
 * engine path (direct render, live preview, capture, replay, the /engine/ref/ harness) gets its
 * context from context2d() and nowhere else. willReadFrequently asks for a CPU-backed canvas:
 * WebKit's accelerated canvas rasterised the flow strokes apart from Chromium and Firefox at the
 * gate size (0.6097 vs same_max 0.02 in run 48464035212; 0.001867 with this setting).
 */
export const CONTEXT_2D_SETTINGS: { readonly willReadFrequently: true } = { willReadFrequently: true };

/** The engine's 2d context for `canvas`. Call it before anything else acquires the canvas's context. */
export function context2d(canvas: HTMLCanvasElement | OffscreenCanvas): Ctx | null {
  return (canvas as HTMLCanvasElement).getContext("2d", CONTEXT_2D_SETTINGS) as Ctx | null;
}

function setScale(c: Ctx, size: RenderSize): void {
  const v = size.view, k = v ? v.scale / 1000 : 1;
  c.setTransform((size.width / LOGICAL_W) * k, 0, 0, (size.height / LOGICAL_H) * k, v ? (-v.x / 1000) * size.width : 0, v ? (-v.y / 1000) * size.height : 0);
  c.imageSmoothingEnabled = true;
}

export interface Scene { st: PainterState; frame: number }

export function createScene(input: RenderInput): Scene {
  if (!isStyleId(input.style)) throw new RangeError("unknown style " + String(input.style));
  const recipe = validateRecipeV1(input.recipe);
  return { st: initState(input.style, sigFrom(recipe.points), seedFor(recipe, input.style)), frame: 0 };
}

/** Advance a scene to `frame`, drawing every step (painters accumulate). */
export function advance(c: Ctx, scene: Scene, frame: number, size: RenderSize): void {
  setScale(c, size);
  if (scene.frame === 0 && scene.st.frame === 0) paintGround(c);
  while (scene.frame < frame) { step(c, scene.st); scene.frame++; }
}

/**
 * Render the image at `captureT` into a context whose canvas is
 * width × height device pixels. Pure in its inputs: two calls with the same
 * input and size on the same browser build give the same pixels.
 */
export function render(c: Ctx, input: RenderInput, size: RenderSize): void {
  const scene = createScene(input);
  c.save();
  advance(c, scene, frameIndex(input.captureT), size);
  c.restore();
}

/**
 * Live preview. A fixed-timestep accumulator: a slow device shows fewer
 * intermediate frames, never different ones. The caller owns canvas size.
 * `now` comes from requestAnimationFrame's timestamp.
 */
export interface Player {
  readonly frame: number;
  /** capture time (ms) of the frame currently on the canvas */
  readonly captureT: number;
  pause(): void;
  play(): void;
  /** jump to a capture time; re-renders from frame 0 when seeking backwards */
  seek(captureT: number): void;
  /** stop the loop and release the canvas */
  stop(): void;
  record(sourceClass: CaptureRecord["source_class"]): CaptureRecord;
}

export function createPlayer(canvas: HTMLCanvasElement | OffscreenCanvas, input: Omit<RenderInput, "captureT">, opts: { maxFrame?: number; raf?: (cb: (now: number) => void) => number; caf?: (h: number) => void } = {}): Player {
  const out = context2d(canvas);
  if (!out) throw new Error("2d context unavailable");
  // The scene is drawn into a detached canvas of the same size and each new frame is copied to
  // the visible one. WebKit rasterises strokes differently on a canvas that is on screen, so
  // drawing there directly made the live preview drift from render() (REL-005 #29 probe: flow
  // from frame 2, light from frame 30; a detached canvas matched render() exactly). The copy is
  // pixel for pixel: same size, identity transform, "copy" compositing, an opaque scene.
  const back = typeof document !== "undefined" && typeof HTMLCanvasElement !== "undefined" && canvas instanceof HTMLCanvasElement
    ? document.createElement("canvas") : null;
  const fit = () => { if (back && (back.width !== canvas.width || back.height !== canvas.height)) { back.width = canvas.width; back.height = canvas.height; } };
  fit();
  const c = back ? context2d(back) ?? out : out;
  const show = () => {
    if (!back || c === out) return;
    out.save();
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalCompositeOperation = "copy";
    out.globalAlpha = 1;
    out.imageSmoothingEnabled = false;
    out.drawImage(back, 0, 0);
    out.restore();
  };
  const size = (): RenderSize => ({ width: canvas.width, height: canvas.height });
  let scene = createScene({ ...input, captureT: 0 });
  advance(c, scene, 0, size());
  show();
  const raf = opts.raf ?? ((cb) => requestAnimationFrame(cb));
  const caf = opts.caf ?? ((h) => cancelAnimationFrame(h));
  const maxFrame = opts.maxFrame ?? Infinity;
  let handle = 0, last = -1, acc = 0, playing = true, stopped = false;
  const tick = (now: number) => {
    if (stopped) return;
    if (last >= 0 && playing) acc += Math.min(250, now - last);
    last = now;
    const due = Math.min(maxFrame, scene.frame + Math.floor(acc / (1000 / FPS)));
    if (due > scene.frame) { acc -= (due - scene.frame) * (1000 / FPS); fit(); advance(c, scene, due, size()); show(); }
    if (scene.frame >= maxFrame) acc = 0;
    handle = raf(tick);
  };
  handle = raf(tick);
  return {
    get frame() { return scene.frame; },
    get captureT() { return Math.round((scene.frame * 1000) / FPS); },
    pause() { playing = false; acc = 0; },
    play() { playing = true; last = -1; },
    seek(captureT: number) {
      const f = frameIndex(captureT);
      if (f < scene.frame) { scene = createScene({ ...input, captureT: 0 }); c.setTransform(1, 0, 0, 1, 0, 0); }
      fit(); advance(c, scene, f, size()); show(); acc = 0;
    },
    stop() { stopped = true; caf(handle); },
    record(sourceClass) {
      return { recipe: encodeRecipeV1(input.recipe), style: input.style, engine_version: ENGINE_VERSION, capture_t_ms: Math.round((scene.frame * 1000) / FPS), source_class: sourceClass };
    },
  };
}
