/**
 * Radial ridge forms for jewellery and cloth (from the Wearables design).
 * One ridge per hour of a window: radius from the hour's mean, jaggedness
 * from its spread, a break where the hour jumped. Manufacturability is
 * measured on the same geometry that is drawn, so the checks and the
 * picture can never disagree.
 */
export interface Hour { mean: number; sd: number; jumps: number; broke: boolean }
export interface Signal { samples: number[]; hours: Hour[]; seed: number; label: string; meta: string; example: boolean }
export interface Ring { i: number; rad: number; jag: number; broke: boolean; phase: number; teeth: number }

export function prng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function hash32(arr: number[]) { let h = 2166136261 >>> 0; for (let i = 0; i < arr.length; i++) { h ^= Math.round(arr[i] * 4096) & 0xffff; h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
export const hex = (n: number) => "0x" + (n >>> 0).toString(16).padStart(8, "0");

interface Def { label: string; meta: string; hours: number; minutes: number; seed: number; base: number; jitter: number; noise: number; breaks: number[]; breakAmp: number; shape: (t: number) => number }
function build(def: Def): Signal {
  const r = prng(def.seed), n = def.minutes, s: number[] = new Array(n);
  let v = def.base;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    v += (def.shape(t) - v) * 0.14 + (r() - 0.5) * def.jitter;
    let x = v;
    if (def.breaks.includes(Math.floor(t * def.hours)) && i % 37 === 0) x += def.breakAmp;
    s[i] = Math.max(0, Math.min(1, x + (r() - 0.5) * def.noise));
  }
  const step = Math.floor(n / def.hours), hours: Hour[] = [];
  for (let h = 0; h < def.hours; h++) {
    const seg = s.slice(h * step, (h + 1) * step), mean = seg.reduce((a, b) => a + b, 0) / seg.length;
    let sd = 0; for (const x of seg) sd += (x - mean) * (x - mean); sd = Math.sqrt(sd / seg.length);
    let jumps = 0; for (let i = 1; i < seg.length; i++) if (Math.abs(seg[i] - seg[i - 1]) > 0.14) jumps++;
    hours.push({ mean, sd, jumps, broke: jumps > 3 });
  }
  return { samples: s, hours, seed: hash32(s), label: def.label, meta: def.meta, example: true };
}

/** Example windows, synthesized. Labelled as examples wherever they appear. */
export const EXAMPLES: Record<string, Signal> = {
  night: build({ label: "An example night", meta: "8 hours · heart rate, once a minute", hours: 8, minutes: 461, seed: 40119, base: 0.55, jitter: 0.05, noise: 0.03, breaks: [3], breakAmp: 0.2, shape: (t) => 0.72 - 0.5 * Math.sin(t * Math.PI * 2.4) * (1 - t * 0.3) }),
  restless: build({ label: "An example restless night", meta: "8 hours · heart rate, once a minute", hours: 8, minutes: 432, seed: 71204, base: 0.5, jitter: 0.16, noise: 0.05, breaks: [1, 2, 4, 5, 6], breakAmp: 0.26, shape: (t) => 0.6 - 0.28 * Math.sin(t * Math.PI * 5.1) }),
  run: build({ label: "An example run", meta: "6 segments · cadence and rate", hours: 6, minutes: 282, seed: 22815, base: 0.4, jitter: 0.07, noise: 0.04, breaks: [4], breakAmp: 0.18, shape: (t) => 0.35 + 0.5 * Math.min(1, t * 2.2) - 0.12 * Math.sin(t * Math.PI * 7) }),
};

/** Thickening redistributes radii so radially adjacent ridges clear the alloy
 *  minimum; which hour stands tallest is preserved. */
export function formGeom(sig: Signal, variation: number, thicken = false, mm = 26, minMm = 0.8): Ring[] {
  const r = prng(sig.seed + variation * 7919);
  let rad = sig.hours.map((hh) => 0.4 + hh.mean * 0.26);
  if (thicken) {
    const need = minMm / mm, order = rad.map((_, i) => i).sort((a, b) => rad[a] - rad[b]), out = rad.slice();
    let prev = -Infinity;
    order.forEach((i) => { const v = Math.max(rad[i], prev + need); out[i] = v; prev = v; });
    const lo = out[order[0]];
    rad = out.map((v) => 0.4 + (v - lo));
  }
  return rad.map((v, i) => ({ i, rad: v, jag: sig.hours[i].sd, broke: sig.hours[i].broke, phase: r() * Math.PI * 2, teeth: 34 + Math.round(sig.hours[i].jumps * 3) }));
}
/** Wall thickness is the distance to the nearest ridge in radius, not hour order. */
function radialPairs(g: Ring[]) {
  const order = g.map((_, i) => i).sort((a, b) => g[a].rad - g[b].rad), pairs: { a: number; b: number; d: number }[] = [];
  for (let k = 1; k < order.length; k++) pairs.push({ a: order[k - 1], b: order[k], d: g[order[k]].rad - g[order[k - 1]].rad });
  return pairs;
}
export function measure(sig: Signal, variation: number, mm: number, thicken: boolean, minMm: number) {
  const g = formGeom(sig, variation, thicken, mm, minMm), p = radialPairs(g);
  let worst = p[0] || { a: 0, b: 0, d: 9 };
  p.forEach((x) => { if (x.d < worst.d) worst = x; });
  const gap = p.length ? worst.d * mm : 9, outer = Math.max(...g.map((x) => x.rad));
  const thin = gap < minMm - 0.005, noRoom = outer > 0.88;
  return { g, gap, outer, worst: worst.a, thin, noRoom, any: thin || noRoom };
}

// ── painters ──────────────────────────────────────────────────────────────
const INK = "#0A0A0A", MUTE = "rgba(10,10,10,0.55)", RULE = "rgba(10,10,10,0.12)", RED = "#E63946", ERR = "#8C1D18";
export function ctx(cv: HTMLCanvasElement) {
  const w = cv.clientWidth || 300, h = cv.clientHeight || 150, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d")!; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  return { c, w, h };
}
function ringPath(c: CanvasRenderingContext2D, ring: Ring, cx: number, cy: number, R: number, steps: number, wobScale: number, extra = true) {
  c.beginPath(); let started = false;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps, a = t * Math.PI * 2 + ring.phase;
    if (ring.broke && t > 0.34 && t < 0.42) { started = false; continue; }
    const wob = Math.sin(a * ring.teeth) * ring.jag * 0.55 + (extra ? Math.sin(a * 3 + ring.phase) * 0.012 : 0);
    const rr = R * (ring.rad + wob * wobScale), x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    if (!started) { c.moveTo(x, y); started = true; } else c.lineTo(x, y);
  }
  c.stroke();
}
export function drawForm(cv: HTMLCanvasElement, g: Ring[], flawIdx: number | null) {
  const { c, w, h } = ctx(cv), R = Math.min(w, h) / 2 - 8, cx = w / 2, cy = h / 2;
  g.forEach((ring) => { c.strokeStyle = INK; c.lineWidth = 0.9; ringPath(c, ring, cx, cy, R, 240, 0.22); });
  c.strokeStyle = RULE; c.lineWidth = 1; c.beginPath(); c.arc(cx, cy, R * 0.36, 0, Math.PI * 2); c.stroke();
  if (flawIdx != null) {
    const ring = g[flawIdx], a = ring.phase + 0.8, rr = R * ring.rad, fx = cx + Math.cos(a) * rr, fy = cy + Math.sin(a) * rr;
    c.strokeStyle = ERR; c.lineWidth = 1.4; c.beginPath(); c.arc(fx, fy, 26, 0, Math.PI * 2); c.stroke();
    c.font = "700 10px 'JetBrains Mono', monospace"; c.fillStyle = ERR; c.fillText("thin span", fx + 30, fy + 3);
  }
}
export function drawBody(cv: HTMLCanvasElement, g: Ring[], mm: number, ref: string) {
  const { c, w, h } = ctx(cv), pxPerMm = Math.min(2.6, (w - 120) / 90), cx = 120, cy = h / 2;
  c.strokeStyle = RULE; c.lineWidth = 1; c.beginPath(); c.arc(cx - 210, cy, 250, -0.7, 0.7); c.stroke();
  c.font = "10px 'JetBrains Mono', monospace"; c.fillStyle = MUTE; c.fillText(ref, 8, 16);
  const d = mm * pxPerMm;
  g.forEach((ring) => { c.strokeStyle = INK; c.lineWidth = 0.7; ringPath(c, ring, cx + d / 2 + 10, cy, d / 2, 200, 0.22, false); });
  const ry = cy + Math.max(70, d / 2 + 20);
  c.strokeStyle = INK; c.lineWidth = 1; c.beginPath(); c.moveTo(cx + 10, ry); c.lineTo(cx + 10 + 50 * pxPerMm, ry); c.stroke();
  for (let i = 0; i <= 5; i++) { const x = cx + 10 + i * 10 * pxPerMm; c.beginPath(); c.moveTo(x, ry); c.lineTo(x, ry - 5); c.stroke(); }
  c.fillStyle = MUTE; c.fillText("50 mm", cx + 10, ry + 14);
  c.fillStyle = INK; c.font = "700 11px 'JetBrains Mono', monospace"; c.fillText(mm + " mm", cx + 10, cy - d / 2 - 12);
}
export function drawRepeat(cv: HTMLCanvasElement, g: Ring[], repeatCm: number, colours: [string, string]) {
  const { c, w, h } = ctx(cv), cell = Math.max(48, Math.min(160, (repeatCm / 24) * Math.min(120, h / 2 - 6)));
  const cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / cell) + 1;
  c.fillStyle = colours[0]; c.fillRect(0, 0, w, h);
  for (let ry = 0; ry < rows; ry++) for (let rx = 0; rx < cols; rx++) {
    g.forEach((ring, i) => { c.strokeStyle = i % 3 === 0 ? colours[1] : colours[1] + "99"; c.lineWidth = 0.6; ringPath(c, ring, rx * cell + cell / 2, ry * cell + cell / 2, cell * 0.44, 120, 0.12 / 0.55, false); });
  }
  c.strokeStyle = RULE; c.lineWidth = 1;
  for (let rx = 1; rx < cols; rx++) { c.beginPath(); c.moveTo(rx * cell, 0); c.lineTo(rx * cell, h); c.stroke(); }
}
export function drawTrace(cv: HTMLCanvasElement, sig: Signal) {
  const { c, w, h } = ctx(cv), s = sig.samples, n = s.length, pad = 6;
  c.strokeStyle = RULE; c.lineWidth = 1; c.beginPath(); c.moveTo(0, h - pad); c.lineTo(w, h - pad); c.stroke();
  c.strokeStyle = INK; c.beginPath();
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * w, y = pad + (1 - s[i]) * (h - pad * 2); if (i === 0) c.moveTo(x, y); else c.lineTo(x, y); }
  c.stroke(); void RED;
}
