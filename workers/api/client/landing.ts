/**
 * Landing v4 (index.html). Paints every canvas on the page:
 *   - the field (a flow painting that reads an example night over 46 s),
 *   - the HUD mark boot (820 ms scan-line settle, then static),
 *   - the turn (trace → art → object at real size, night or run),
 *   - the six moments cards,
 *   - the objects at real size, collection pieces, the strip.
 *
 * All series are synthesized examples (seeded, deterministic). Reduced
 * motion paints one finished frame of everything and starts no loops.
 */
import { BioArt } from "./art/bioart";
import { mountMoments, prefersStill } from "./art/mount";

type Series = ReturnType<typeof BioArt.series>;
type SeriesDef = {
  n: number; bins: number; base: number; follow: number; jitter: number;
  noise: number; jumpAt: number; breakAt: number; seed?: number;
  shape: (t: number, i: number) => number;
};

const INK = "#0A0A0A", PAPER = "#FAFAF7", MUTE = "rgba(10,10,10,0.55)", RULE = "rgba(10,10,10,0.12)", RED = "#E63946";
const PX_MM = 3.7795;
const hex = (n: number) => "0x" + (n >>> 0).toString(16).padStart(8, "0");

const NIGHT: SeriesDef = { n: 461, bins: 8, base: 0.55, follow: 0.14, jitter: 0.05, noise: 0.03, jumpAt: 0.14, breakAt: 3, shape: (t) => 0.72 - 0.5 * Math.sin(t * Math.PI * 2.4) * (1 - t * 0.3) + (t > 0.36 && t < 0.4 ? 0.25 : 0) };
const RUN: SeriesDef = { n: 52, bins: 12, base: 0.3, follow: 0.55, jitter: 0.08, noise: 0.04, jumpAt: 0.22, breakAt: 1, shape: (t) => (t < 0.58 ? 0.28 + 0.62 * t : t < 0.66 ? 0.12 : 0.5 + 0.28 * Math.sin(t * 9)) };

interface ObjectSpec { kind: "pendant" | "cuff"; mm: number; bezel: string; line: string }
const SOURCES: Record<"night" | "run", { def: SeriesDef; trace: string; axis: string; object: ObjectSpec; unit: string }> = {
  night: { def: { ...NIGHT, seed: 40119 }, trace: "heart rate, once a minute", axis: "23:40 → 07:21", unit: "hour", object: { kind: "pendant", mm: 26, bezel: "#D9D7D0", line: "pendant · 26 mm · silver" } },
  run: { def: { ...RUN, seed: 22815 }, trace: "kilometres, each week", axis: "Jan → Dec", unit: "month", object: { kind: "cuff", mm: 58, bezel: "#D4B36A", line: "cuff · 58 mm · gold" } },
};
const START_MIN = 23 * 60 + 40;

const root = document.querySelector<HTMLElement>("[data-ga-landing]");
const still = prefersStill();

// ── series ────────────────────────────────────────────────────────────────
const S = (() => {
  const night = BioArt.series(SOURCES.night.def) as Series;
  const run = BioArt.series(SOURCES.run.def) as Series;
  const pieces: Record<string, Series> = {};
  for (let m = 0; m < 12; m++) pieces["year" + m] = BioArt.series({ ...NIGHT, seed: 5000 + m * 97, shape: (t: number) => 0.7 - (0.42 + 0.1 * Math.sin(m)) * Math.sin(t * Math.PI * (2.1 + m * 0.07)) });
  for (let w = 0; w < 16; w++) pieces["block" + w] = BioArt.series({ n: 7, bins: 7, base: 0.3, follow: 0.7, jitter: 0.1, noise: 0.05, jumpAt: 0.3, breakAt: 1, seed: 7000 + w * 131, shape: (_t: number, d: number) => (d === 6 ? 0.85 : d === 2 ? 0.55 : 0.32) * (0.6 + (0.4 * w) / 15) });
  return { night, run, pieces } as { night: Series; run: Series; pieces: Record<string, Series> };
})();

let src: "night" | "run" = "night";
let t0 = performance.now();
const P = 46000, HOLD = 7000;
const progress = (now = performance.now()) => Math.min(1, ((now - t0) % (P + HOLD)) / P);

// ── 2D helpers ───────────────────────────────────────────────────────────
function ctx(cv: HTMLCanvasElement) {
  const w = cv.clientWidth || 300, h = cv.clientHeight || 300, dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext("2d")!;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = PAPER; c.fillRect(0, 0, w, h);
  return { c, w, h };
}
function trace(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, sig: Series, p: number, hi: number) {
  const s = sig.samples, n = s.length, nb = sig.bins.length, upto = Math.max(2, Math.floor(n * p));
  if (hi >= 0) { c.fillStyle = "rgba(10,10,10,0.05)"; c.fillRect(x + (hi / nb) * w, y, w / nb, h); }
  c.strokeStyle = RULE; c.lineWidth = 1; c.beginPath(); c.moveTo(x, y + h); c.lineTo(x + w, y + h); c.stroke();
  for (let b = 1; b < nb; b++) { c.beginPath(); c.moveTo(x + (b / nb) * w, y + h - 4); c.lineTo(x + (b / nb) * w, y + h); c.stroke(); }
  c.strokeStyle = INK; c.beginPath();
  for (let i = 0; i < upto; i++) { const px = x + (i / (n - 1)) * w, py = y + 4 + (1 - s[i]) * (h - 8); if (i === 0) c.moveTo(px, py); else c.lineTo(px, py); }
  c.stroke();
  if (p < 1) { const px = x + ((upto - 1) / (n - 1)) * w; c.strokeStyle = RED; c.lineWidth = 1.5; c.beginPath(); c.moveTo(px, y); c.lineTo(px, y + h); c.stroke(); }
}
const artCache: Record<string, HTMLCanvasElement> = {};
function artFor(key: string, sig: Series, size: number, frames: number) {
  if (!artCache[key]) { const a = BioArt.offscreen(size, size, { kind: "flow", sig, margin: 0.0, key }); a.run(frames); artCache[key] = a.cv; }
  return artCache[key];
}
function ruler(c: CanvasRenderingContext2D, x: number, y: number, mm: number) {
  const len = mm * PX_MM;
  c.strokeStyle = INK; c.lineWidth = 1; c.beginPath(); c.moveTo(x, y); c.lineTo(x + len, y); c.stroke();
  for (let m = 0; m <= mm; m += 10) { c.beginPath(); c.moveTo(x + m * PX_MM, y); c.lineTo(x + m * PX_MM, y - 5); c.stroke(); }
  c.fillStyle = MUTE; c.font = "10px 'JetBrains Mono', monospace"; c.fillText(mm + " mm", x, y + 14);
}
function pendant(c: CanvasRenderingContext2D, cx: number, cy: number, mm: number, bezel: string, art: HTMLCanvasElement, p: number) {
  const R = (mm * PX_MM) / 2;
  c.fillStyle = bezel; c.beginPath(); c.arc(cx, cy, R, 0, 6.28); c.fill();
  c.strokeStyle = INK; c.lineWidth = 1; c.beginPath(); c.arc(cx, cy - R - 6, 5, 0, 6.28); c.stroke(); c.beginPath(); c.arc(cx, cy, R, 0, 6.28); c.stroke();
  c.save(); c.beginPath(); c.arc(cx, cy, R - 2.2, 0, 6.28); c.clip();
  const side = (R - 2.2) * 2; c.drawImage(art, 0, 0, art.width, art.height, cx - R + 2.2, cy - R + 2.2, side, side);
  if (p < 1) { c.fillStyle = bezel; c.fillRect(cx - R + 2.2 + side * p, cy - R, side * (1 - p) + 4, side + 4); }
  c.restore();
}
function band(c: CanvasRenderingContext2D, cx: number, cy: number, mm: number, width: number, bezel: string, art: HTMLCanvasElement, a0: number, a1: number) {
  const R = (mm * PX_MM) / 2;
  c.strokeStyle = bezel; c.lineWidth = width; c.beginPath(); c.arc(cx, cy, R - width / 2, a0, a1); c.stroke();
  c.save(); c.beginPath(); c.arc(cx, cy, R - 2, a0, a1); c.arc(cx, cy, R - width + 2, a1, a0, true); c.closePath(); c.clip();
  c.drawImage(art, cx - R, cy - R, R * 2, R * 2); c.restore();
  c.strokeStyle = INK; c.lineWidth = 1; c.beginPath(); c.arc(cx, cy, R, a0, a1); c.stroke(); c.beginPath(); c.arc(cx, cy, R - width, a0, a1); c.stroke();
}

// ── objects at real size ────────────────────────────────────────────────
function paintObjects() {
  if (!root || !objectsReady) return;
  const heroArt = artFor("hero", S.night, 420, 220);
  const dense = artFor("dense", S.night, 420, 300); // metal and yarn need fuller coverage
  root.querySelectorAll<HTMLCanvasElement>("canvas[data-object]").forEach((cv) => {
    const id = cv.dataset.object!, { c, w, h } = ctx(cv);
    const art = ["pendant", "cuff", "ring", "earring", "knit"].includes(id) ? dense : heroArt;
    c.font = "10px 'JetBrains Mono', monospace";
    if (id === "pendant") { pendant(c, w / 2, h / 2 - 12, 26, "#D9D7D0", art, 1); ruler(c, w / 2 - 13 * PX_MM, h / 2 + 13 * PX_MM + 26, 30); }
    else if (id === "cuff") { band(c, w / 2, h / 2 - 6, 58, 16, "#D4B36A", art, Math.PI * 0.62, Math.PI * 2.38); ruler(c, w / 2 - 29 * PX_MM, h / 2 + 29 * PX_MM + 16, 60); }
    else if (id === "ring") { band(c, w / 2, h / 2 - 12, 22, 10, "#B9BCC0", art, 0, 6.28); ruler(c, w / 2 - 11 * PX_MM, h / 2 + 11 * PX_MM + 24, 20); }
    else if (id === "earring") { c.strokeStyle = INK; c.lineWidth = 1; c.beginPath(); c.arc(w / 2, h / 2 - 52, 6, 0, 6.28); c.stroke(); c.beginPath(); c.moveTo(w / 2, h / 2 - 46); c.lineTo(w / 2, h / 2 - 34); c.stroke(); pendant(c, w / 2, h / 2 - 8, 14, "#D9D7D0", art, 1); ruler(c, w / 2 - 7 * PX_MM, h / 2 + 7 * PX_MM + 22, 20); }
    else if (id === "scarf") {
      const sw = (2000 / 20) * PX_MM, sh = (700 / 20) * PX_MM, x = (w - sw) / 2, y = (h - sh) / 2, cell = (240 / 20) * PX_MM;
      c.save(); c.beginPath(); c.rect(x, y, sw, sh); c.clip();
      for (let yy = y; yy < y + sh; yy += cell) for (let xx = x; xx < x + sw; xx += cell) c.drawImage(art, xx, yy, cell, cell);
      c.restore(); c.strokeStyle = INK; c.strokeRect(x, y, sw, sh); c.fillStyle = MUTE; c.fillText("200 × 70 cm · repeat 24 cm · 1:20", x, y + sh + 16);
    } else if (id === "garment") {
      const s = (PX_MM / 20) * 10, x = w / 2, y = h / 2 - 20;
      const path = () => { c.beginPath(); c.moveTo(x - 22 * s, y - 30 * s); c.lineTo(x - 8 * s, y - 34 * s); c.quadraticCurveTo(x, y - 28 * s, x + 8 * s, y - 34 * s); c.lineTo(x + 22 * s, y - 30 * s); c.lineTo(x + 30 * s, y - 14 * s); c.lineTo(x + 20 * s, y - 10 * s); c.lineTo(x + 20 * s, y + 34 * s); c.lineTo(x - 20 * s, y + 34 * s); c.lineTo(x - 20 * s, y - 10 * s); c.lineTo(x - 30 * s, y - 14 * s); c.closePath(); };
      c.save(); path(); c.clip(); c.drawImage(art, x - 32 * s, y - 36 * s, 64 * s, 72 * s); c.restore();
      c.strokeStyle = INK; c.lineWidth = 1; path(); c.stroke(); c.fillStyle = MUTE; c.fillText("printed silk · 1:20", x - 30 * s, y + 34 * s + 16);
    } else if (id === "knit") {
      const sw = (120 / 10) * PX_MM, sh = (120 / 10) * PX_MM, x = (w - sw) / 2, y = (h - sh) / 2 - 8, st = (PX_MM / 10) * 4;
      const cols = Math.ceil(sw / st), rows = Math.ceil(sh / st);
      const tiny = document.createElement("canvas"); tiny.width = cols; tiny.height = rows;
      const ac = tiny.getContext("2d")!; ac.drawImage(art, 0, 0, cols, rows); const px = ac.getImageData(0, 0, cols, rows).data;
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const o = (j * cols + i) * 4; c.fillStyle = "rgb(" + px[o] + "," + px[o + 1] + "," + px[o + 2] + ")"; c.beginPath(); c.ellipse(x + i * st + st / 2, y + j * st + st / 2, st * 0.5, st * 0.36, j % 2 ? 0.5 : -0.5, 0, 6.28); c.fill(); }
      c.fillStyle = MUTE; c.fillText("merino knit · 12 × 12 cm swatch · 1:10 · 4 mm stitch", x, y + sh + 18);
    } else if (id === "print") {
      const pw = (500 / 10) * PX_MM, ph = (700 / 10) * PX_MM, x = (w - pw) / 2, y = (h - ph) / 2 - 6;
      c.fillStyle = "#C9B58A"; c.fillRect(x - 6, y - 6, pw + 12, ph + 12); c.fillStyle = "#FFFFFF"; c.fillRect(x, y, pw, ph);
      c.drawImage(art, x + pw * 0.1, y + ph * 0.1, pw * 0.8, pw * 0.8); c.fillStyle = MUTE; c.font = "9px 'JetBrains Mono', monospace"; c.fillText("50 × 70 cm · 1:10", x, y + ph + 22);
    } else if (id === "token") {
      const Sq = Math.min(w, h) - 44, x = (w - Sq) / 2, y = 8;
      c.drawImage(art, x, y, Sq, Sq); c.strokeStyle = INK; c.strokeRect(x, y, Sq, Sq); c.fillStyle = MUTE; c.fillText("1 of 1 · from " + hex(S.night.seed), x, y + Sq + 18);
    }
  });
}

// ── still art, in short tasks (#254) ─────────────────────────────────────
// BioArt draws a still canvas as N frames in one call (prerun, run(n)). Here the same N frames run
// offscreen at the canvas's own size, a few at a time, in tasks of at most BUDGET ms, and the result
// is handed back once complete. run(n) in pieces draws the same frames as one run(n): the art is
// f(sig, frame), so the pixels are unchanged; only the main thread gets breaks in between. The job
// whose canvas is nearest the viewport goes first, so what the visitor is looking at fills in first.
const BUDGET = 12;
type Offscreen = ReturnType<typeof BioArt.offscreen>;
interface Job { left: number; step: number; make: () => Offscreen; a: Offscreen | null; done: (a: Offscreen) => void; near?: Element }
const jobs: Job[] = [];
let pumping = false;
function distance(el?: Element) {
  if (!el) return -1; // no canvas to look at (object art, turn): as soon as possible
  const b = el.getBoundingClientRect();
  return b.bottom < 0 ? -b.bottom : b.top > innerHeight ? b.top - innerHeight : 0;
}
function pump() {
  const t0 = performance.now();
  while (jobs.length && performance.now() - t0 < BUDGET) {
    let i = 0, best = Infinity;
    jobs.forEach((j, k) => { const d = distance(j.near); if (d < best) { best = d; i = k; } });
    const j = jobs[i];
    j.a ??= j.make();
    while (j.left > 0 && performance.now() - t0 < BUDGET) { const n = Math.min(j.step, j.left); j.a.run(n); j.left -= n; }
    if (j.left === 0) { jobs.splice(i, 1); j.done(j.a); }
  }
  if (jobs.length) setTimeout(pump, 0); else pumping = false;
}
function stillArt(w: number, h: number, spec: Parameters<typeof BioArt.offscreen>[2], frames: number, done: (a: Offscreen) => void, near?: Element, step = 2) {
  jobs.push({ left: frames, step, make: () => BioArt.offscreen(w, h, spec), a: null, done, near });
  if (!pumping) { pumping = true; setTimeout(pump, 0); }
}
/** Copies a finished offscreen canvas 1:1 onto a visible one. */
function blit(cv: HTMLCanvasElement, a: Offscreen) { cv.width = a.cv.width; cv.height = a.cv.height; cv.getContext("2d")!.drawImage(a.cv, 0, 0); }

// ── the turn ─────────────────────────────────────────────────────────────
let turnArt: ReturnType<typeof BioArt.offscreen> | null = null;
let turnPending: "night" | "run" | null = null;
function paintTurn(dt: number) {
  if (!root) return;
  const cv = root.querySelector<HTMLCanvasElement>('canvas[data-art="turn"]');
  if (!cv) return;
  const spec = SOURCES[src], sig = S[src], p = still ? 1 : progress();
  const vertical = cv.clientWidth < 680, wantH = vertical ? 980 : 520;
  if (cv.style.height !== wantH + "px") cv.style.height = wantH + "px";
  const turnSpec = { kind: "flow", sig, margin: 0.03, key: "turn" + src, prog: () => (still ? 1 : progress()) };
  if (!turnArt && still) {
    // Still: the same 150 frames, a few per task; painted once they are all drawn.
    if (turnPending !== src) { turnPending = src; const want = src; stillArt(400, 400, turnSpec, 150, (a) => { if (src === want) { turnArt = a; turnPending = null; paintTurn(0); } }); }
    return;
  }
  if (!turnArt) turnArt = BioArt.offscreen(400, 400, turnSpec);
  if (!still) turnArt.step(dt);
  const { c, w, h } = ctx(cv), nb = sig.bins.length, hi = p >= 1 ? -1 : Math.min(nb - 1, Math.floor(p * nb)), art = turnArt.cv;
  const drawArt = (x: number, y: number, s: number) => { c.drawImage(art, x, y, s, s); c.strokeStyle = RULE; c.strokeRect(x, y, s, s); };
  const drawObj = (cx: number, cy: number) => {
    if (spec.object.kind === "cuff") band(c, cx, cy, 58, 16, spec.object.bezel, art, Math.PI * 0.62, Math.PI * 2.38);
    else pendant(c, cx, cy, spec.object.mm, spec.object.bezel, art, p);
    ruler(c, cx - (spec.object.mm / 2) * PX_MM, cy + (spec.object.mm / 2) * PX_MM + 24, Math.max(30, Math.round(spec.object.mm / 10) * 10));
  };
  if (!vertical) {
    const colW = w / 3; trace(c, 24, h / 2 - 70, colW - 60, 140, sig, p, hi);
    const s = Math.min(colW - 80, h - 60); drawArt(colW * 1.5 - s / 2, h / 2 - s / 2, s); drawObj(colW * 2.5, h / 2 - 10);
    c.strokeStyle = RULE; c.setLineDash([2, 4]);
    c.beginPath(); c.moveTo(colW - 24, h / 2); c.lineTo(colW + 12, h / 2); c.stroke();
    c.beginPath(); c.moveTo(colW * 2 - 12, h / 2); c.lineTo(colW * 2 + 24, h / 2); c.stroke(); c.setLineDash([]);
  } else {
    const rowH = h / 3; trace(c, 16, rowH / 2 - 60, w - 32, 120, sig, p, hi);
    const s = Math.min(w - 32, rowH - 40); drawArt(w / 2 - s / 2, rowH * 1.5 - s / 2, s); drawObj(w / 2, rowH * 2.5 - 10);
  }
  if (hi >= 0) { c.fillStyle = MUTE; c.font = "10px 'JetBrains Mono', monospace"; c.fillText(spec.unit + " " + (hi + 1) + " of " + nb, 24, 14); }
}

function readout() {
  const ro = root?.querySelector<HTMLElement>("[data-readout]");
  if (!ro) return;
  const p = progress(), m = START_MIN + Math.floor(p * 461);
  ro.textContent = p >= 1 || still ? "23:40 → 07:21 · complete" : "reading " + String(Math.floor((m % 1440) / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
}

// ── mark boot ─────────────────────────────────────────────────────────────
function bootMark() {
  const host = root?.querySelector('[data-mark="hud"]');
  const rect = host?.querySelector("rect[data-boot-rect]"), glyphs = host?.querySelector("g[data-glyphs]"), blob = host?.querySelector("path[data-blob]");
  if (!rect || !glyphs || !blob || still) return;
  blob.setAttribute("fill", INK);
  const start = performance.now(), D = 820, steps = [0, 0.07, 0.11, 0.22, 0.26, 0.41, 0.47, 0.63, 0.7, 0.86, 0.9, 1];
  const step = (now: number) => {
    const p = Math.min(1, (now - start) / D);
    let h = 0; for (let i = 0; i < steps.length; i++) if (p >= i / (steps.length - 1)) h = steps[i];
    rect.setAttribute("height", String(Math.round(h * 500)));
    glyphs.setAttribute("opacity", String(p >= 1 ? 1 : p < 0.55 && Math.floor(p * 23) % 5 === 0 ? 0.55 : 1));
    if (p >= 0.86) blob.setAttribute("fill", RED);
    if (p < 1) requestAnimationFrame(step);
    else { rect.setAttribute("height", "500"); glyphs.setAttribute("opacity", "1"); blob.setAttribute("fill", RED); }
  };
  requestAnimationFrame(step);
}

// ── mount ─────────────────────────────────────────────────────────────────
function mountArt() {
  if (!root) return;
  BioArt.setMotion(still ? "still" : "live");
  const field = root.querySelector<HTMLCanvasElement>('canvas[data-art="field"]');
  if (field && still) stillArt(field.clientWidth || 300, field.clientHeight || 300, { key: "field", kind: "flow", sig: S.night, margin: 0.06, prog: () => 1 }, 120, (a) => blit(field, a), field);
  else if (field) BioArt.mount(field, { key: "field", kind: "flow", sig: S.night, fps: 24, margin: 0.06, warm: 60, prog: () => (still ? 1 : progress()) });
  // #254: the still pieces (120 frames each), the object art (220 + 300 frames) and, in reduced
  // motion, the field and the turn used to render in the load task. They now render through
  // stillArt when they near the viewport (pieces, objects) or right after load (field, turn).
  const pieces = [...root.querySelectorAll<HTMLCanvasElement>('canvas[data-art="piece"]')];
  // A still piece is BioArt's 120-frame prerun, drawn offscreen at the canvas's own size. Still
  // pieces have fps 0, so BioArt's loop never repainted or resized them; nothing else changes.
  const mountPiece = (cv: HTMLCanvasElement) => {
    const k = cv.dataset.key!, sig = S.pieces[k];
    if (!sig) return;
    stillArt(cv.clientWidth || 300, cv.clientHeight || 300, { key: "piece" + k, kind: k.startsWith("year") ? "flow" : "geo", sig, margin: 0.1, salt: k.startsWith("year") ? 0 : 3 }, 120, (a) => blit(cv, a), cv);
  };
  const objects = [...root.querySelectorAll<HTMLCanvasElement>("canvas[data-object]")];
  let objectsQueued = false;
  const queueObjects = () => {
    if (objectsQueued) return; objectsQueued = true;
    let left = 2;
    for (const [key, frames] of [["hero", 220], ["dense", 300]] as const) {
      stillArt(420, 420, { kind: "flow", sig: S.night, margin: 0.0, key }, frames, (a) => { artCache[key] = a.cv; if (--left === 0) { objectsReady = true; paintObjects(); } }, objects[0]);
    }
  };
  if (typeof IntersectionObserver === "undefined") { pieces.forEach(mountPiece); queueObjects(); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const cv = e.target as HTMLCanvasElement;
      if (cv.dataset.object !== undefined) queueObjects(); else mountPiece(cv);
    }
  }, { rootMargin: "600px 0px" });
  pieces.forEach((cv) => io.observe(cv));
  objects.forEach((cv) => io.observe(cv));
}
let objectsReady = false;

function wire() {
  if (!root) return;
  root.querySelectorAll<HTMLElement>("[data-seed=night]").forEach((el) => (el.textContent = hex(S.night.seed)));
  root.querySelectorAll<HTMLElement>("[data-piece-seed]").forEach((el) => { const sig = S.pieces[el.dataset.pieceSeed!]; if (sig) el.textContent = hex(sig.seed); });

  const fieldEl = root.querySelector<HTMLElement>(".gl-field");
  if (still && fieldEl) { fieldEl.classList.add("is-still"); const w = root.querySelector("[data-live-word]"); if (w) w.textContent = "still"; }

  const recBtn = root.querySelector<HTMLButtonElement>("[data-toggle-record]");
  const rec = root.querySelector<HTMLElement>("[data-record]");
  recBtn?.addEventListener("click", () => {
    const open = rec!.hidden;
    rec!.hidden = !open;
    fieldEl?.classList.toggle("has-record", open);
    recBtn.setAttribute("aria-expanded", String(open));
    recBtn.textContent = open ? "Hide the record" : "The record";
  });

  root.querySelectorAll<HTMLButtonElement>("[data-source]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = btn.dataset.source as "night" | "run";
      if (k === src) return;
      src = k; t0 = performance.now() - 400; turnArt = null;
      root.querySelectorAll<HTMLButtonElement>("[data-source]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      const spec = SOURCES[k];
      root.querySelector("[data-src-trace]")!.textContent = spec.trace;
      root.querySelector("[data-src-axis]")!.textContent = spec.axis;
      root.querySelector("[data-src-object]")!.textContent = spec.object.line;
      if (still) paintTurn(0);
    });
  });

  root.querySelectorAll<HTMLButtonElement>("[data-toggle-records]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const col = btn.closest("[data-collection]")!;
      const open = btn.getAttribute("aria-expanded") !== "true";
      col.querySelectorAll<HTMLElement>("[data-piece-seed]").forEach((el) => (el.hidden = !open));
      btn.setAttribute("aria-expanded", String(open));
      btn.textContent = open ? "Hide records" : "Records";
    });
  });
}

if (root) {
  wire();
  bootMark();
  mountArt();
  mountMoments(root, still);
  readout();
  paintTurn(0);
  if (!still) {
    let last = 0;
    const loop = (now: number) => {
      requestAnimationFrame(loop);
      if (now - last < 40) return;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.04;
      last = now; paintTurn(dt); readout();
    };
    requestAnimationFrame(loop);
  }
  let resizeT = 0;
  window.addEventListener("resize", () => { clearTimeout(resizeT); resizeT = window.setTimeout(() => { paintObjects(); if (still) paintTurn(0); }, 150); });
}
