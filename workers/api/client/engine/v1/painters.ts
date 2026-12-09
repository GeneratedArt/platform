/**
 * Engine v1 painters: the six data styles from client/art/bioart.ts, ported
 * so every size, count and width comes from the logical space (1200 × 1600)
 * instead of the canvas's pixel size, and time advances by a fixed step.
 *
 * Examples and a visitor's own data go through these same painters.
 *
 * FROZEN once 1.0.0 ships. A change that alters pixels is a new version
 * directory (client/engine/v2/), never an edit here.
 */
import { prng } from "./prng";

export const LOGICAL_W = 1200;
export const LOGICAL_H = 1600;
export const STEP_S = 1 / 30;
export const MARGIN = 0.06;
export const PAPER = "#FAFAF7";
export const STYLE_IDS = ["flow", "pigment", "diffuse", "light", "geo", "type"] as const;
export type StyleId = (typeof STYLE_IDS)[number];

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Bin { mean: number; sd: number; jumps: number; broke: boolean }
export interface Sig { samples: number[]; bins: Bin[]; tempo: number }
interface Hsl { h: number; s: number; l: number }
interface Box { x: number; y: number; w: number; h: number }

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface PainterState {
  kind: StyleId;
  sig: Sig;
  r: () => number;
  pal: Hsl[];
  t: number;
  frame: number;
  b: Box;
  parts: any[];
  f1: number; f2: number;
  cols: number; rows: number;
}

/** Bins and tempo from the points (mirrors make.ts `seriesFrom`). */
export function sigFrom(samples: number[]): Sig {
  const n = samples.length, nb = Math.max(4, Math.min(12, Math.round(n / 40))), bins: Bin[] = [];
  for (let b = 0; b < nb; b++) {
    const a0 = Math.floor((b * n) / nb), a1 = Math.max(a0 + 1, Math.floor(((b + 1) * n) / nb));
    const seg = samples.slice(a0, a1);
    let mean = 0; for (const x of seg) mean += x; mean /= seg.length;
    let sd = 0; for (const x of seg) sd += (x - mean) * (x - mean); sd = Math.sqrt(sd / seg.length);
    let jumps = 0; for (let i = 1; i < seg.length; i++) if (Math.abs(seg[i] - seg[i - 1]) > 0.18) jumps++;
    bins.push({ mean, sd, jumps, broke: jumps > 2 });
  }
  let sdAvg = 0; for (const b of bins) sdAvg += b.sd; sdAvg /= bins.length;
  return { samples, bins, tempo: 0.35 + sdAvg * 5 };
}

function palette(seed: number): Hsl[] {
  const r = prng(seed), h0 = r() * 360, spread = 30 + r() * 60;
  const raw = [h0, h0 + spread, h0 + spread * 2, h0 + 180 + r() * 30, h0 - spread * 0.8];
  return raw.map((h, i) => ({ h: ((h % 360) + 360) % 360, s: 70 + r() * 28, l: i === 3 ? 34 + r() * 12 : 44 + r() * 20 }));
}
function col(p: Hsl, a: number, dl = 0): string {
  return "hsla(" + p.h.toFixed(0) + "," + p.s.toFixed(0) + "%," + Math.max(10, Math.min(88, p.l + dl)).toFixed(0) + "%," + (Math.round(a * 1000) / 1000) + ")";
}
function n2(x: number, y: number, t: number, f: number): number {
  return Math.sin(x * f + t) * Math.cos(y * f * 1.3 - t * 0.7) + 0.5 * Math.sin((x + y) * f * 0.5 + t * 0.4);
}
const TAU = 6.283185307179586;

/*
 * Digits as vector strokes (a seven-segment mono figure), not font glyphs:
 * text rasterisation and font availability differ across devices and
 * browsers, paths do not (REL-005 #29 measured 4 % of pixels moving with
 * output size when the digits were set with fillText).
 */
const SEGMENTS: readonly string[] = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcfgd"];
const SEG_LINES: Readonly<Record<string, readonly [number, number, number, number]>> = {
  a: [-1, -2, 1, -2], b: [1, -2, 1, 0], c: [1, 0, 1, 2], d: [1, 2, -1, 2], e: [-1, 2, -1, 0], f: [-1, 0, -1, -2], g: [-1, 0, 1, 0],
};
function digit(c: Ctx, d: number, cx: number, cy: number, size: number): void {
  const sx = size * 0.22, sy = size * 0.21;
  c.lineWidth = size * 0.13;
  c.beginPath();
  for (const k of SEGMENTS[d]) { const l = SEG_LINES[k]; c.moveTo(cx + l[0] * sx, cy + l[1] * sy); c.lineTo(cx + l[2] * sx, cy + l[3] * sy); }
  c.stroke();
}

export function initState(kind: StyleId, sig: Sig, seed: number): PainterState {
  const r = prng(seed);
  const W = LOGICAL_W, H = LOGICAL_H, m = MARGIN;
  const b: Box = { x: W * m, y: H * m, w: W * (1 - 2 * m), h: H * (1 - 2 * m) };
  const st: PainterState = { kind, sig, r, pal: palette(seed ^ 0x9e3779b9), t: 0, frame: 0, b, parts: [], f1: 0, f2: 0, cols: 0, rows: 0 };
  st.t = r() * 100;
  if (kind === "flow") {
    const N = 700;
    for (let i = 0; i < N; i++) st.parts.push({ x: b.x + r() * b.w, y: b.y + r() * b.h, life: r() * 90, hue: Math.floor(r() * 5) });
    // bioart's field frequencies are per CSS pixel on a ~400 px card; scale to logical units
    st.f1 = (0.004 + r() * 0.005) / 3; st.f2 = (0.006 + r() * 0.007) / 3;
  } else if (kind === "diffuse") {
    for (let i = 0; i < 11; i++) st.parts.push({ x: b.x + r() * b.w, y: b.y + r() * b.h, R: (0.12 + r() * 0.18) * Math.max(b.w, b.h), hue: i % 5, ph: r() * TAU, sp: 0.2 + r() * 0.5 });
  } else if (kind === "pigment") {
    for (let i = 0; i < 7; i++) {
      const pts = []; for (let k = 0; k < 6; k++) pts.push({ a: (k / 6) * TAU + r(), d: 0.3 + r() * 0.5 });
      st.parts.push({ x: b.x + b.w * (0.25 + r() * 0.5), y: b.y + b.h * (0.25 + r() * 0.5), R: (0.22 + r() * 0.26) * Math.max(b.w, b.h), hue: i % 5, pts, rot: r() * TAU, sp: (r() - 0.5) * 0.08 });
    }
  } else if (kind === "light") {
    for (let i = 0; i < 34; i++) st.parts.push({ x: b.x + r() * b.w, y: b.y + r() * b.h, R: (0.03 + r() * 0.09) * Math.max(b.w, b.h), hue: Math.floor(r() * 5), ph: r() * TAU, sp: 0.15 + r() * 0.4, vx: (r() - 0.5) * 0.6, vy: (r() - 0.5) * 0.6 });
  } else if (kind === "geo") {
    st.cols = 18; st.rows = 24;
  } else if (kind === "type") {
    st.cols = 22; st.rows = 26;
  }
  return st;
}

function sample(st: PainterState, u: number): number { const s = st.sig.samples; return s[Math.max(0, Math.min(s.length - 1, Math.floor(u * s.length)))]; }
function bin(st: PainterState, u: number): Bin { const b = st.sig.bins; return b[Math.max(0, Math.min(b.length - 1, Math.floor(u * b.length)))]; }

/** Paint the ground. Called once before the first step. */
export function paintGround(c: Ctx): void {
  c.globalCompositeOperation = "source-over";
  c.fillStyle = PAPER;
  c.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
}

/** Advance one fixed step and draw it, in logical coordinates. */
export function step(c: Ctx, st: PainterState): void {
  const W = LOGICAL_W, H = LOGICAL_H, tempo = st.sig.tempo, b = st.b;
  st.t += STEP_S * tempo;
  const t = st.t;
  if (st.kind === "flow") {
    c.globalCompositeOperation = "source-over"; c.fillStyle = "rgba(250,250,247,0.011)"; c.fillRect(0, 0, W, H);
    const limit = b.x + b.w;
    for (const q of st.parts) {
      const u = (q.x - b.x) / b.w, bb = bin(st, u), v = sample(st, u);
      const ang = v * TAU + n2(q.x, q.y, t * 0.6, st.f1) * (1.1 + bb.sd * 7) + n2(q.y, q.x, t * 0.3, st.f2) * 0.7;
      const sp = (1.1 + bb.mean * 2.4) * (0.6 + tempo) * 1.3 * 3;
      const nx = q.x + Math.cos(ang) * sp, ny = q.y + Math.sin(ang) * sp;
      const pal = v > 0.82 ? st.pal[3] : st.pal[((q.hue % 3) + (u > 0.5 ? 1 : 0)) % 3];
      c.strokeStyle = col(pal, 0.72 + bb.mean * 0.28, (v - 0.5) * 26);
      c.lineWidth = (1.4 + bb.mean * 4.5 + (bb.broke ? 1.6 : 0)) * 3;
      c.beginPath(); c.moveTo(q.x, q.y); c.lineTo(nx, ny); c.stroke();
      q.x = nx; q.y = ny; q.life -= 1;
      if (q.life <= 0 || q.x < b.x || q.x > limit || q.y < b.y || q.y > b.y + b.h) {
        let tries = 0, rx = b.x + st.r() * (limit - b.x);
        while (tries++ < 4 && st.r() > 0.25 + sample(st, (rx - b.x) / b.w) * 0.9) rx = b.x + st.r() * (limit - b.x);
        q.x = rx; q.y = b.y + st.r() * b.h; q.life = 50 + st.r() * 140; q.hue = Math.floor(st.r() * 5);
      }
    }
  } else if (st.kind === "diffuse") {
    c.globalCompositeOperation = "source-over"; c.fillStyle = "rgba(250,250,247,0.10)"; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = "multiply";
    st.parts.forEach((q, i) => {
      const v = sample(st, (i / st.parts.length + t * 0.02) % 1);
      const x = q.x + Math.sin(t * q.sp + q.ph) * b.w * 0.07, y = q.y + Math.cos(t * q.sp * 0.7 + q.ph) * b.h * 0.07, R = q.R * (0.7 + v * 0.7);
      const g = c.createRadialGradient(x, y, 0, x, y, R), pal = st.pal[q.hue];
      g.addColorStop(0, col(pal, 0.75, -6)); g.addColorStop(0.55, col(pal, 0.28, 6)); g.addColorStop(1, col(pal, 0, 20));
      c.fillStyle = g; c.beginPath(); c.arc(x, y, R, 0, TAU); c.fill();
    });
  } else if (st.kind === "pigment") {
    c.globalCompositeOperation = "source-over"; c.fillStyle = PAPER; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = "multiply";
    st.parts.forEach((q, i) => {
      const v = sample(st, (i / st.parts.length + t * 0.01) % 1); q.rot += q.sp * 0.02;
      c.fillStyle = col(st.pal[q.hue], 0.55 + v * 0.3, (v - 0.5) * 16);
      c.beginPath();
      q.pts.forEach((pt: { a: number; d: number }, k: number) => {
        const a = pt.a + q.rot, d = q.R * pt.d * (0.8 + 0.4 * Math.sin(t * 0.3 + k));
        const x = q.x + Math.cos(a) * d, y = q.y + Math.sin(a) * d;
        if (k === 0) c.moveTo(x, y); else c.quadraticCurveTo(q.x + Math.cos(a - 0.5) * d * 1.2, q.y + Math.sin(a - 0.5) * d * 1.2, x, y);
      });
      c.closePath(); c.fill();
    });
  } else if (st.kind === "light") {
    c.globalCompositeOperation = "source-over"; c.fillStyle = "rgba(250,250,247,0.3)"; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = "multiply";
    st.parts.forEach((q, i) => {
      q.x = b.x + ((q.x - b.x + q.vx * tempo + b.w) % b.w); q.y = b.y + ((q.y - b.y + q.vy * tempo + b.h) % b.h);
      const v = sample(st, (i / st.parts.length + t * 0.03) % 1), R = q.R * (0.6 + v);
      for (const o of [[-4.5, 0, 0], [0, 2.4, 1], [4.5, 0, 2]]) {
        const pp = st.pal[(q.hue + o[2]) % 5];
        const g = c.createRadialGradient(q.x + o[0], q.y + o[1], R * 0.45, q.x + o[0], q.y + o[1], R);
        g.addColorStop(0, col(pp, 0.32 + v * 0.25, 0)); g.addColorStop(0.85, col(pp, 0.14, 10)); g.addColorStop(1, col(pp, 0, 20));
        c.fillStyle = g; c.beginPath(); c.arc(q.x + o[0], q.y + o[1], R, 0, TAU); c.fill();
      }
    });
  } else if (st.kind === "geo") {
    c.globalCompositeOperation = "source-over"; c.fillStyle = PAPER; c.fillRect(0, 0, W, H);
    const gap = 9, cw = b.w / st.cols, ch = b.h / st.rows, n = st.sig.samples.length;
    for (let j = 0; j < st.rows; j++) for (let i = 0; i < st.cols; i++) {
      const idx = (j * st.cols + i) % n, v = st.sig.samples[idx], bb = bin(st, idx / n);
      if (v < 0.18) continue;
      const a = st.pal[Math.floor(v * 5) % 5], bcol = st.pal[(Math.floor(v * 5) + 2) % 5];
      const x = b.x + i * cw + gap / 2, y = b.y + j * ch + gap / 2, cw2 = cw - gap, ch2 = ch - gap;
      const ph = Math.sin(t * 0.5 + i * 0.4 + j * 0.3) * 0.5 + 0.5, split = 0.25 + ph * 0.5 * (0.5 + bb.sd * 3);
      c.fillStyle = col(a, 0.95, (v - 0.5) * 12); c.fillRect(x, y, cw2, ch2);
      c.fillStyle = col(bcol, 0.95, 0); c.beginPath();
      if ((i + j) % 2) { c.moveTo(x, y); c.lineTo(x + cw2 * split, y); c.lineTo(x, y + ch2 * split); }
      else { c.moveTo(x + cw2, y + ch2); c.lineTo(x + cw2 - cw2 * split, y + ch2); c.lineTo(x + cw2, y + ch2 - ch2 * split); }
      c.closePath(); c.fill();
      if (bb.broke && v > 0.62) { c.fillStyle = PAPER; c.beginPath(); c.arc(x + cw2 / 2, y + ch2 / 2, Math.min(cw2, ch2) * 0.16, 0, TAU); c.fill(); }
    }
  } else if (st.kind === "type") {
    c.globalCompositeOperation = "source-over"; c.fillStyle = PAPER; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = "multiply";
    const cw = b.w / st.cols, ch = b.h / st.rows, n = st.sig.samples.length, drift = (t * 18) % ch;
    c.lineCap = "round"; c.lineJoin = "round";
    for (let j = -1; j <= st.rows; j++) for (let i = 0; i < st.cols; i++) {
      const idx = ((j + Math.floor((t * 18) / ch)) * st.cols + i + n * 10) % n, v = st.sig.samples[idx], bb = bin(st, idx / n);
      if (v < 0.22) continue;
      const pal = st.pal[Math.floor(v * 5) % 5], size = ch * (0.5 + v * 0.9);
      c.strokeStyle = col(pal, 0.45 + v * 0.55, (v - 0.5) * 14);
      digit(c, Math.floor(v * 9.99), b.x + i * cw + cw / 2, b.y + j * ch + ch / 2 + drift + (bb.broke ? Math.sin(t * 3 + i) * 9 : 0), size);
    }
    c.globalCompositeOperation = "source-over";
    c.fillStyle = PAPER; c.fillRect(0, 0, W, b.y); c.fillRect(0, b.y + b.h, W, H - b.y - b.h);
  }
  c.globalCompositeOperation = "source-over";
  st.frame++;
}
