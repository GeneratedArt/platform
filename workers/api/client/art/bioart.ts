// @ts-nocheck — canvas engine ported verbatim from the design prototype;
// the drawing maths is kept byte-for-byte so renders match the design.
// Bio-AI art engine: six signal-driven renderers on a paper ground.
/* GeneratedArt · bio-AI art engine · paper ground.
   Every renderer is driven by a real sample series (the signal). Pigment layers with `multiply` so colour stays vivid on paper;
   every composition keeps paper margins — structure and breathing room, not wall-to-wall saturation. */
  function prng(seed) { let a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function hash32(arr) { let h = 2166136261 >>> 0; for (let i = 0; i < arr.length; i++) { h ^= Math.round(arr[i] * 4096) & 0xffff; h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
  function series(def) {
    const r = prng(def.seed), n = def.n, s = []; let v = def.base;
    for (let i = 0; i < n; i++) { const t = i / n; v += (def.shape(t, i) - v) * def.follow + (r() - 0.5) * def.jitter; s.push(Math.max(0, Math.min(1, v + (r() - 0.5) * def.noise))); }
    const bins = [];
    for (let b = 0; b < def.bins; b++) {
      const seg = s.slice(Math.floor(b * n / def.bins), Math.floor((b + 1) * n / def.bins));
      const mean = seg.reduce((x, y) => x + y, 0) / seg.length; let sd = 0; for (const x of seg) sd += (x - mean) * (x - mean); sd = Math.sqrt(sd / seg.length);
      let jumps = 0; for (let i = 1; i < seg.length; i++) if (Math.abs(seg[i] - seg[i - 1]) > def.jumpAt) jumps++;
      bins.push({ mean, sd, jumps, broke: jumps > def.breakAt });
    }
    const sdAvg = bins.reduce((a, b) => a + b.sd, 0) / bins.length;
    return { samples: s, bins, seed: hash32(s), def, tempo: 0.35 + sdAvg * 5 };
  }
  function palette(seed, mode) {
    const r = prng(seed), h0 = r() * 360, spread = 30 + r() * 60;
    const raw = mode === "cool" ? [h0 + 190, h0 + 215, h0 + 165, h0 + 240, h0 + 20] : [h0, h0 + spread, h0 + spread * 2, h0 + 180 + r() * 30, h0 - spread * 0.8];
    return raw.map(function (h, i) { return { h: ((h % 360) + 360) % 360, s: 70 + r() * 28, l: i === 3 ? 34 + r() * 12 : 44 + r() * 20 }; });
  }
  function col(p, a, dl) { return "hsla(" + p.h.toFixed(0) + "," + p.s.toFixed(0) + "%," + Math.max(10, Math.min(88, p.l + (dl || 0))).toFixed(0) + "%," + a + ")"; }
  function n2(x, y, t, f) { return Math.sin(x * f + t) * Math.cos(y * f * 1.3 - t * 0.7) + 0.5 * Math.sin((x + y) * f * 0.5 + t * 0.4); }
  const PAPER = "#FAFAF7";
  const arts = new Map();

  function make(cv, spec) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.clientWidth || spec.w || 300, h = cv.clientHeight || spec.h || 300;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sig = spec.sig, r = prng(sig.seed + (spec.salt || 0));
    const st = { cv, c, w, h, sig, r, kind: spec.kind, pal: palette(sig.seed + (spec.salt || 0), spec.mode), fps: spec.fps || 24, last: 0, t: r() * 100, frame: 0, prog: spec.prog || null, parts: [], margin: spec.margin == null ? 0.1 : spec.margin };
    c.fillStyle = PAPER; c.fillRect(0, 0, w, h);
    init(st);
    arts.set(cv, st);
    return st;
  }
  // composition box: the art lives inside it; the rest stays paper
  function box(st) { const m = st.margin; return { x: st.w * m, y: st.h * m, w: st.w * (1 - 2 * m), h: st.h * (1 - 2 * m) }; }
  function init(st) {
    const r = st.r, b = box(st);
    if (st.kind === "flow") { const N = Math.min(700, Math.max(160, Math.round(b.w * b.h / 1500))); st.parts = []; for (let i = 0; i < N; i++) st.parts.push({ x: b.x + r() * b.w, y: b.y + r() * b.h, life: r() * 90, hue: Math.floor(r() * st.pal.length) }); st.f1 = 0.004 + r() * 0.005; st.f2 = 0.006 + r() * 0.007; }
    if (st.kind === "diffuse") { st.parts = []; for (let i = 0; i < 11; i++) st.parts.push({ x: b.x + r() * b.w, y: b.y + r() * b.h, R: (0.12 + r() * 0.18) * Math.max(b.w, b.h), hue: i % st.pal.length, ph: r() * 6.28, sp: 0.2 + r() * 0.5 }); }
    if (st.kind === "pigment") { st.parts = []; for (let i = 0; i < 7; i++) { const pts = []; for (let k = 0; k < 6; k++) pts.push({ a: k / 6 * 6.28 + r(), d: 0.3 + r() * 0.5 }); st.parts.push({ x: b.x + b.w * (0.25 + r() * 0.5), y: b.y + b.h * (0.25 + r() * 0.5), R: (0.22 + r() * 0.26) * Math.max(b.w, b.h), hue: i % st.pal.length, pts, rot: r() * 6.28, sp: (r() - 0.5) * 0.08 }); } }
    if (st.kind === "light") { st.parts = []; for (let i = 0; i < 34; i++) st.parts.push({ x: b.x + r() * b.w, y: b.y + r() * b.h, R: (0.03 + r() * 0.09) * Math.max(b.w, b.h), hue: Math.floor(r() * st.pal.length), ph: r() * 6.28, sp: 0.15 + r() * 0.4, vx: (r() - 0.5) * 0.2, vy: (r() - 0.5) * 0.2 }); }
    if (st.kind === "geo") { st.cols = Math.max(4, Math.round(b.w / 60)); st.rows = Math.max(4, Math.round(b.h / 60)); }
    if (st.kind === "type") { st.cols = Math.max(6, Math.round(b.w / 24)); st.rows = Math.max(6, Math.round(b.h / 28)); st.glyphs = "0123456789"; }
  }
  function sample(st, u) { const s = st.sig.samples; return s[Math.max(0, Math.min(s.length - 1, Math.floor(u * s.length)))]; }
  function bin(st, u) { const b = st.sig.bins; return b[Math.max(0, Math.min(b.length - 1, Math.floor(u * b.length)))]; }

  function draw(st, dt) {
    const c = st.c, w = st.w, h = st.h, tempo = st.sig.tempo, p = st.prog ? st.prog() : 1, b = box(st);
    st.t += dt * tempo; const t = st.t;
    if (st.kind === "flow") {
      c.globalCompositeOperation = "source-over"; c.fillStyle = "rgba(250,250,247," + (p >= 1 ? 0.011 : 0.003) + ")"; c.fillRect(0, 0, w, h);
      // opaque paint on paper: later strokes cover earlier ones, so the colour stays vivid instead of muddying
      const limit = b.x + Math.max(0.04, p) * b.w;
      st.parts.forEach(function (q) {
        const u = (q.x - b.x) / b.w, bb = bin(st, u), v = sample(st, u);
        const ang = v * 6.28 + n2(q.x, q.y, t * 0.6, st.f1) * (1.1 + bb.sd * 7) + n2(q.y, q.x, t * 0.3, st.f2) * 0.7;
        const sp = (1.1 + bb.mean * 2.4) * (0.6 + tempo) * 1.3;
        const nx = q.x + Math.cos(ang) * sp, ny = q.y + Math.sin(ang) * sp;
        // analogous hues carry the body of the painting; the complementary appears only at the signal's peaks
        const pal = v > 0.82 ? st.pal[3] : st.pal[(q.hue % 3 + (u > 0.5 ? 1 : 0)) % 3];
        c.strokeStyle = col(pal, 0.72 + bb.mean * 0.28, (v - 0.5) * 26); c.lineWidth = 1.4 + bb.mean * 4.5 + (bb.broke ? 1.6 : 0);
        c.beginPath(); c.moveTo(q.x, q.y); c.lineTo(nx, ny); c.stroke();
        q.x = nx; q.y = ny; q.life -= 1;
        if (q.life <= 0 || q.x < b.x || q.x > limit || q.y < b.y || q.y > b.y + b.h) {
          // respawn weighted by the signal: loud hours fill, quiet hours keep their paper
          let tries = 0, rx = b.x + st.r() * (limit - b.x);
          while (tries++ < 4 && st.r() > 0.25 + sample(st, (rx - b.x) / b.w) * 0.9) rx = b.x + st.r() * (limit - b.x);
          q.x = rx; q.y = b.y + st.r() * b.h; q.life = 50 + st.r() * 140; q.hue = Math.floor(st.r() * st.pal.length);
        }
      });
      c.globalCompositeOperation = "source-over";
    } else if (st.kind === "diffuse") {
      c.globalCompositeOperation = "source-over"; c.fillStyle = "rgba(250,250,247,0.10)"; c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = "multiply";
      st.parts.forEach(function (q, i) {
        const v = sample(st, (i / st.parts.length + t * 0.02) % 1);
        const x = q.x + Math.sin(t * q.sp + q.ph) * b.w * 0.07, y = q.y + Math.cos(t * q.sp * 0.7 + q.ph) * b.h * 0.07, R = q.R * (0.7 + v * 0.7);
        const g = c.createRadialGradient(x, y, 0, x, y, R), pal = st.pal[q.hue];
        g.addColorStop(0, col(pal, 0.75, -6)); g.addColorStop(0.55, col(pal, 0.28, 6)); g.addColorStop(1, col(pal, 0, 20));
        c.fillStyle = g; c.beginPath(); c.arc(x, y, R, 0, 6.28); c.fill();
      });
      c.globalCompositeOperation = "source-over";
    } else if (st.kind === "pigment") {
      c.globalCompositeOperation = "source-over"; c.fillStyle = PAPER; c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = "multiply";
      st.parts.forEach(function (q, i) {
        const v = sample(st, (i / st.parts.length + t * 0.01) % 1); q.rot += q.sp * 0.02;
        c.fillStyle = col(st.pal[q.hue], 0.55 + v * 0.3, (v - 0.5) * 16);
        c.beginPath();
        q.pts.forEach(function (pt, k) { const a = pt.a + q.rot, d = q.R * pt.d * (0.8 + 0.4 * Math.sin(t * 0.3 + k)); const x = q.x + Math.cos(a) * d, y = q.y + Math.sin(a) * d; if (k === 0) c.moveTo(x, y); else c.quadraticCurveTo(q.x + Math.cos(a - 0.5) * d * 1.2, q.y + Math.sin(a - 0.5) * d * 1.2, x, y); });
        c.closePath(); c.fill();
      });
      c.globalCompositeOperation = "source-over";
    } else if (st.kind === "light") {
      c.globalCompositeOperation = "source-over"; c.fillStyle = "rgba(250,250,247,0.3)"; c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = "multiply";
      st.parts.forEach(function (q, i) {
        q.x = b.x + ((q.x - b.x + q.vx * tempo + b.w) % b.w); q.y = b.y + ((q.y - b.y + q.vy * tempo + b.h) % b.h);
        const v = sample(st, (i / st.parts.length + t * 0.03) % 1), R = q.R * (0.6 + v);
        [[-1.5, 0, 0], [0, 0.8, 1], [1.5, 0, 2]].forEach(function (o) { const pp = st.pal[(q.hue + o[2]) % st.pal.length]; const g = c.createRadialGradient(q.x + o[0], q.y + o[1], R * 0.45, q.x + o[0], q.y + o[1], R); g.addColorStop(0, col(pp, 0.32 + v * 0.25, 0)); g.addColorStop(0.85, col(pp, 0.14, 10)); g.addColorStop(1, col(pp, 0, 20)); c.fillStyle = g; c.beginPath(); c.arc(q.x + o[0], q.y + o[1], R, 0, 6.28); c.fill(); });
      });
      c.globalCompositeOperation = "source-over";
    } else if (st.kind === "geo") {
      c.globalCompositeOperation = "source-over"; c.fillStyle = PAPER; c.fillRect(0, 0, w, h);
      const gap = 3, cw = b.w / st.cols, ch = b.h / st.rows, n = st.sig.samples.length;
      for (let j = 0; j < st.rows; j++) for (let i = 0; i < st.cols; i++) {
        const idx = (j * st.cols + i) % n, v = st.sig.samples[idx], bb = bin(st, idx / n);
        if (v < 0.18) continue; // breathing room: the quiet samples stay paper
        const a = st.pal[Math.floor(v * st.pal.length) % st.pal.length], bcol = st.pal[(Math.floor(v * st.pal.length) + 2) % st.pal.length];
        const x = b.x + i * cw + gap / 2, y = b.y + j * ch + gap / 2, cw2 = cw - gap, ch2 = ch - gap, ph = Math.sin(t * 0.5 + i * 0.4 + j * 0.3) * 0.5 + 0.5, split = 0.25 + ph * 0.5 * (0.5 + bb.sd * 3);
        c.fillStyle = col(a, 0.95, (v - 0.5) * 12); c.fillRect(x, y, cw2, ch2);
        c.fillStyle = col(bcol, 0.95, 0); c.beginPath();
        if ((i + j) % 2) { c.moveTo(x, y); c.lineTo(x + cw2 * split, y); c.lineTo(x, y + ch2 * split); } else { c.moveTo(x + cw2, y + ch2); c.lineTo(x + cw2 - cw2 * split, y + ch2); c.lineTo(x + cw2, y + ch2 - ch2 * split); }
        c.closePath(); c.fill();
        if (bb.broke && v > 0.62) { c.fillStyle = PAPER; c.beginPath(); c.arc(x + cw2 / 2, y + ch2 / 2, Math.min(cw2, ch2) * 0.16, 0, 6.28); c.fill(); }
      }
    } else if (st.kind === "type") {
      c.globalCompositeOperation = "source-over"; c.fillStyle = PAPER; c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = "multiply";
      const cw = b.w / st.cols, ch = b.h / st.rows, n = st.sig.samples.length, drift = (t * 6) % ch;
      c.textAlign = "center"; c.textBaseline = "middle";
      for (let j = -1; j <= st.rows; j++) for (let i = 0; i < st.cols; i++) {
        const idx = ((j + Math.floor(t * 6 / ch)) * st.cols + i + n * 10) % n, v = st.sig.samples[idx], bb = bin(st, idx / n);
        if (v < 0.22) continue;
        const pal = st.pal[Math.floor(v * st.pal.length) % st.pal.length], size = ch * (0.5 + v * 0.9);
        c.font = "700 " + size.toFixed(1) + "px 'JetBrains Mono', ui-monospace, monospace";
        c.fillStyle = col(pal, 0.45 + v * 0.55, (v - 0.5) * 14);
        c.fillText(st.glyphs[Math.floor(v * 9.99)], b.x + i * cw + cw / 2, b.y + j * ch + ch / 2 + drift + (bb.broke ? Math.sin(t * 3 + i) * 3 : 0));
      }
      c.textAlign = "left"; c.textBaseline = "alphabetic";
      c.globalCompositeOperation = "source-over";
      c.fillStyle = PAPER; c.fillRect(0, 0, w, b.y); c.fillRect(0, b.y + b.h, w, h - b.y - b.h);
    }
    st.frame++;
  }

  let raf = 0, motion = "live";
  function loop(now) {
    raf = requestAnimationFrame(loop);
    arts.forEach(function (st, cv) {
      if (!cv.isConnected) { arts.delete(cv); return; }
      if (st.fps <= 0) return;
      if (now - st.last < 1000 / st.fps) return;
      const dt = st.last ? Math.min(0.1, (now - st.last) / 1000) : 0.033; st.last = now;
      if (cv.clientWidth && Math.abs(cv.clientWidth - st.w) > 2) { const spec = st.spec; arts.delete(cv); const ns = make(cv, spec); ns.spec = spec; if (motion === "still" || spec.still) prerun(ns); else warm(ns, spec.warm || 40); return; }
      draw(st, dt);
    });
  }
  function warm(st, n) { for (let i = 0; i < n; i++) draw(st, 0.033); }
  function prerun(st) { warm(st, 120); st.fps = 0; }

  export const BioArt = {
    prng: prng, series: series, hash32: hash32, palette: palette,
    setMotion: function (m) { motion = m; },
    mount: function (cv, spec) {
      const cur = arts.get(cv);
      if (cur && cur.spec && cur.spec.key === spec.key) { cur.prog = spec.prog || cur.prog; return cur; }
      const st = make(cv, spec); st.spec = spec;
      if (motion === "still" || spec.still) prerun(st); else warm(st, spec.warm || 40);
      if (!raf) raf = requestAnimationFrame(loop);
      return st;
    },
    offscreen: function (w, h, spec) {
      const cv = document.createElement("canvas");
      Object.defineProperty(cv, "clientWidth", { value: w }); Object.defineProperty(cv, "clientHeight", { value: h });
      const st = make(cv, spec); st.spec = spec; arts.delete(cv);
      return { cv: cv, st: st, step: function (dt) { draw(st, dt || 0.033); }, run: function (n) { warm(st, n); } };
    },
    unmount: function (cv) { arts.delete(cv); }
  };
