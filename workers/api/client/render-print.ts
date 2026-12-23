/**
 * REL-307 (#53): draws one print master on /engine/ref/ and holds its bytes for
 * src/masters/browser.ts, which calls this over the browser connection. Nothing is uploaded.
 *
 * Files are 8-bit RGB PNG with sRGB and 300 dpi and no other metadata (REL-005 #29). The canvas's
 * own PNG export has an alpha channel and no colour chunk, so the file is written here.
 */
import { ENGINE_VERSION, context2d, render, type RenderSize, type StyleId } from "./engine/v1/index";
import { recipeFromQ16 } from "./art/preview-match";
import { PNG_SIG, SRGB_CHUNK, chunk, concat, ihdr, physChunk } from "../src/masters/png";

export interface PrintJob { points_q16: number[]; style: StyleId; captureT: number; engine_version: string; width: number; height: number; crop: { x: number; y: number; scale: number } }

const PAPER = [0xfa, 0xfa, 0xf7];
const PREVIEW_LONG = 1200;
const BAND = 256;
let files: Record<"master" | "preview", Uint8Array> | null = null;

const sha256 = async (b: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>)), (x) => x.toString(16).padStart(2, "0")).join("");

function canvasOf(w: number, h: number): { cv: HTMLCanvasElement; c: CanvasRenderingContext2D } {
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const c = context2d(cv) as CanvasRenderingContext2D | null;
  if (!c) throw new Error("canvas_unavailable");
  return { cv, c };
}

async function printPng(c: CanvasRenderingContext2D, w: number, h: number, dpi: number): Promise<Uint8Array> {
  const stride = 1 + w * 3, raw = new Uint8Array(stride * h);
  for (let y0 = 0; y0 < h; y0 += BAND) {
    const n = Math.min(BAND, h - y0), px = c.getImageData(0, y0, w, n).data;
    for (let y = 0; y < n; y++) {
      let o = (y0 + y) * stride + 1;
      for (let i = y * w * 4, end = i + w * 4; i < end; i += 4) {
        const a = px[i + 3];
        for (let k = 0; k < 3; k++) raw[o++] = a === 255 ? px[i + k] : Math.round((px[i + k] * a + PAPER[k] * (255 - a)) / 255);
      }
    }
  }
  const z = new Response(new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate")));
  return concat([PNG_SIG, ihdr(w, h, 2), SRGB_CHUNK(), physChunk(dpi), chunk("IDAT", new Uint8Array(await z.arrayBuffer())), chunk("IEND", new Uint8Array(0))]);
}

export async function renderMaster(job: PrintJob) {
  files = null;
  if (job.engine_version !== ENGINE_VERSION) throw new Error("engine_mismatch");
  const { x, y, scale } = job.crop;
  const whole = x === 0 && y === 0 && scale === 1000;
  const size: RenderSize = { width: job.width, height: job.height, ...(whole ? {} : { view: job.crop }) };
  const { cv, c } = canvasOf(job.width, job.height);
  render(c, { recipe: recipeFromQ16(job.points_q16), style: job.style, captureT: job.captureT }, size);
  // the preview is this same picture made smaller, not a second render
  const k = Math.min(1, PREVIEW_LONG / Math.max(job.width, job.height));
  const small = canvasOf(Math.round(job.width * k), Math.round(job.height * k));
  small.c.imageSmoothingEnabled = true;
  small.c.imageSmoothingQuality = "high";
  small.c.drawImage(cv, 0, 0, small.cv.width, small.cv.height);
  const master = await printPng(c, cv.width, cv.height, 300);
  const preview = await printPng(small.c, small.cv.width, small.cv.height, 300);
  files = { master, preview };
  const facts = async (b: Uint8Array) => ({ bytes: b.length, sha256: await sha256(b) });
  return { engine_version: ENGINE_VERSION, master: await facts(master), preview: await facts(preview) };
}

/** Base64 of up to `n` bytes of the last render, from `at`. */
export function masterPart(which: "master" | "preview", at: number, n: number): string {
  if (!files) throw new Error("nothing_rendered");
  const b = files[which].subarray(at, at + n);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
