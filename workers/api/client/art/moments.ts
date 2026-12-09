// @ts-nocheck — canvas engine ported verbatim from the design prototype;
// the drawing maths is kept byte-for-byte so renders match the design.
// Moments: six signal-distinct living pieces with cached base paintings.
/* GeneratedArt · moments · each renderer is driven by its own synthesized signal series; form, palette and motion differ because the signals do.
   Heavy painting happens once per canvas into a cached base; frames composite the base with the living layers. */
  const lerp = (a, b, t) => a + (b - a) * t, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function hash32(arr) { let h = 2166136261 >>> 0; for (let i = 0; i < arr.length; i++) { h ^= Math.round(arr[i] * 4096) & 0xffff; h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
  const hex = (n) => "0x" + (n >>> 0).toString(16).padStart(8, "0");
  const P = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const mix = (c1, c2, t, a) => { const x = P(c1), y = P(c2); t = clamp(t, 0, 1); return "rgba(" + Math.round(lerp(x[0], y[0], t)) + "," + Math.round(lerp(x[1], y[1], t)) + "," + Math.round(lerp(x[2], y[2], t)) + "," + (a == null ? 1 : a) + ")"; };
  const rgba = (h, a) => mix(h, h, 0, a);
  const mixHex = (c1, c2, t) => { const x = P(c1), y = P(c2); t = clamp(t, 0, 1); return "#" + [0, 1, 2].map((i) => Math.round(lerp(x[i], y[i], t)).toString(16).padStart(2, "0")).join(""); };
  const PERM = (() => { const r = prng(99), p = []; for (let i = 0; i < 256; i++) p[i] = i; for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const q = p[i]; p[i] = p[j]; p[j] = q; } return p.concat(p); })();
  function n2(x, y) { const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, xf = x - Math.floor(x), yf = y - Math.floor(y), u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf); const g = (i, j) => PERM[PERM[(X + i) & 255] + ((Y + j) & 255)] / 255; return lerp(lerp(g(0, 0), g(1, 0), u), lerp(g(0, 1), g(1, 1), u), v); }
  function fbm(x, y, o) { let a = 0, amp = 0.5, f = 1; for (let i = 0; i < (o || 4); i++) { a += amp * n2(x * f, y * f); amp *= 0.5; f *= 2; } return a; }
  function glow(c, x, y, r, col, a) { const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, rgba(col, a)); g.addColorStop(1, rgba(col, 0)); c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2); }
  function grain(c, w, h, n, a, col) { const r = prng(11); c.fillStyle = rgba(col || "#FFFFFF", a); for (let i = 0; i < n; i++) c.fillRect(r() * w, r() * h, 1, 1); }
  const BASES = new WeakMap();
  function getBase(cv, key, w, h, paint) { const k = key + ":" + w + "x" + h + ":" + cv.width; let e = BASES.get(cv); if (e && e.k === k) return e.cv; const b = document.createElement("canvas"); b.width = cv.width; b.height = cv.height; const bc = b.getContext("2d"); bc.setTransform(cv.width / w, 0, 0, cv.height / h, 0, 0); paint(bc); BASES.set(cv, { k, cv: b }); return b; }
  let MOTION = "live";

  // ── signals ──────────────────────────────────────────────────────────────
  function marathon() { const r = prng(4219), km = []; for (let i = 0; i <= 42; i++) { let pace = 4.55 + 0.05 * Math.sin(i * 0.7) + (r() - 0.5) * 0.12; if (i >= 30) pace += 0.42 * Math.min(1, (i - 30) / 4) + (r() - 0.5) * 0.25; if (i >= 40) pace -= 0.15; km.push({ pace, heart: 148 + i * 0.9 + (i >= 30 ? 6 : 0) + (r() - 0.5) * 4, cad: 182 - (i >= 30 ? 7 : 0) + (r() - 0.5) * 3 }); } return { km, seed: hash32(km.map((k) => k.pace)) }; }
  function sleepless() { const r = prng(9035), m = []; let awake = 1; for (let i = 0; i < 480; i++) { if (r() < 0.05) awake = awake ? 0 : 1; if (i < 40 || (i > 200 && i < 235)) awake = 1; m.push({ awake, rest: awake ? 0.6 + r() * 0.4 : 0.05 + r() * 0.25, heart: awake ? 62 + r() * 12 : 50 + r() * 6 }); } return { m, seed: hash32(m.map((x) => x.rest)) }; }
  function wedding() { const r = prng(614), m = []; for (let i = 0; i < 60; i++) { const d = Math.abs(i - 34); m.push(72 + (d < 3 ? 40 - d * 7 : 0) + (i < 34 && 34 - i < 10 ? (10 - (34 - i)) * 1.6 : 0) + (i > 34 ? 6 * Math.exp(-(i - 34) / 8) : 0) + (r() - 0.5) * 3); } return { m, peak: 34, seed: hash32(m) }; }
  function himalaya() { const r = prng(6189), h = [], plan = [2800, 3440, 3440, 3860, 4410, 4410, 4910, 5360, 5100, 5600, 6189, 4400]; for (let d = 0; d < 12; d++) for (let k = 0; k < 24; k++) { const a0 = plan[d], a1 = plan[Math.min(11, d + 1)], alt = k < 8 ? a0 : lerp(a0, a1, clamp((k - 8) / 8, 0, 1)); h.push({ alt, spo2: clamp(99 - (alt - 2500) / 190 + (r() - 0.5) * 2, 70, 99), heart: 58 + (alt - 2800) / 70 + (k > 8 && k < 16 ? 18 : 0) + (r() - 0.5) * 4, temp: 12 - (alt - 2800) / 260 - (k < 6 || k > 20 ? 8 : 0) }); } return { h, seed: hash32(h.map((x) => x.alt / 7000)) }; }
  function dive() { const s = []; for (let i = 0; i <= 156; i++) { const d = i < 70 ? 50 * (i / 70) : (i < 78 ? 50 : 50 * (1 - (i - 78) / 78)); s.push({ d, heart: 70 - 32 * Math.min(1, i / 60) + (i > 78 ? ((i - 78) / 78) * 10 : 0) }); } return { s, seed: hash32(s.map((x) => x.d / 50)) }; }
  function stage() { const r = prng(1234), ph = []; let t = 0; for (let i = 0; i < 14; i++) { const len = 8 + r() * 6, gap = 1.2 + r() * 1.6; ph.push({ t0: t, len, pitch: 0.35 + 0.45 * Math.abs(Math.sin(i * 1.3 + 0.4)), amp: 0.45 + 0.5 * (i / 13) * (0.6 + 0.4 * r()), trem: Math.max(0, 1 - i / 6) }); t += len + gap; } return { ph, dur: t, seed: hash32(ph.map((p) => p.pitch)) }; }
  const SIG = { marathon: marathon(), sleepless: sleepless(), wedding: wedding(), himalaya: himalaya(), dive: dive(), stage: stage() };

  const MOMENTS = [
    { id: "marathon", n: "1", line: "I ran a marathon.", signals: "steps · cadence · pace · heart · 42.195 km", form: "one river of light, the steps as sparks along it", palette: "ember burning down to bruised violet", motion: "a forward pulse that never rests", period: 18 },
    { id: "sleepless", n: "2", line: "I didn't sleep.", signals: "hours awake · restlessness · heart through the night", form: "a slow clock-arc, fractured where I was awake", palette: "indigo, split by pale and electric", motion: "an unsettled drift that cannot settle", period: 40 },
    { id: "wedding", n: "3", line: "My heart, during my wedding.", signals: "heart · one hour · one peak", form: "a bloom of translucent petals; at the vows it opens", palette: "rose, gold, cream, warm light", motion: "a pulse that quickens once and stays open", period: 24 },
    { id: "himalaya", n: "4", line: "I climbed in the Himalaya.", signals: "altitude · oxygen · heart · temperature · days", form: "ridges of strata climbing into white, one red thread through the cold", palette: "ice blue, white, slate, one thread of red", motion: "mist rising; the top nearly dissolves", period: 60 },
    { id: "dive", n: "5", line: "I dove to −50 m.", signals: "depth · breath held · pressure · heart slowing · time under", form: "light falling through a column; one held shape turning at −50", palette: "aquamarine falling into abyss", motion: "a sink, a pause, a rise", period: 30 },
    { id: "stage", n: "6", line: "I sang my first song on a stage.", signals: "voice · breath · heart before the first note", form: "the voice as ribbons of light in a spotlight, phrase by phrase", palette: "spotlight gold, dark wings, one voice-colour", motion: "sound made visible; the tremor steadying", period: 36 }
  ];
  const byId = {}; MOMENTS.forEach((m) => { byId[m.id] = m; });

  // ── renderers · draw(c, w, h, t seconds, still) ───────────────────────────
  const R = {};

  R.marathon = function (c, w, h, t, still) {
    const S = SIG.marathon, p = still ? 0.72 : (t % 18) / 18;
    const at = (km) => { km = clamp(km, 0, 41.999); const i = Math.floor(km), f = km - i, a = S.km[i], b = S.km[i + 1]; return { pace: lerp(a.pace, b.pace, f), heart: lerp(a.heart, b.heart, f) }; };
    const yAt = (km, k) => h * 0.5 + Math.sin(km * 0.55 + 0.6) * h * 0.13 + (k.heart - 160) * h * 0.0035;
    const col = (u, a) => u < 0.55 ? mix("#FF8A3A", "#D8203E", u / 0.55, a) : mix("#D8203E", "#6A2C93", (u - 0.55) / 0.45, a);
    const base = getBase(c.canvas, "marathon", w, h, (b) => {
      const g = b.createLinearGradient(0, 0, 0, h); g.addColorStop(0, "#1E0E0C"); g.addColorStop(1, "#0D0608"); b.fillStyle = g; b.fillRect(0, 0, w, h);
      b.globalCompositeOperation = "lighter"; b.lineCap = "round";
      const r = prng(S.seed), N = Math.round(w * 2.4);
      for (let k = 0; k < N; k++) {
        const u0 = r(), km0 = u0 * 42.195, k0 = at(km0), th = (3 + (k0.pace - 4.3) * 24) * 1.5, wall = km0 > 30;
        const core = r() < 0.35, spread = core ? 0.7 : 2.6;
        let x = u0 * w, y = yAt(km0, k0) + (r() - 0.5) * th * spread;
        const len = 6 + r() * 22 * (wall ? 0.55 : 1), lum = (k0.heart - 148) / 40;
        b.beginPath(); b.moveTo(x, y);
        for (let s = 0; s < len; s++) { const km = x / w * 42.195, kk = at(km), cy = yAt(km, kk); const ang = Math.atan2(yAt(km + 0.3, kk) - cy, 0.3 / 42.195 * w) + (fbm(x * 0.012, y * 0.012, 3) - 0.5) * (wall ? 2.8 : 0.9); x += Math.cos(ang) * 2; y += Math.sin(ang) * 2 + (cy - y) * 0.05; b.lineTo(x, y); }
        b.strokeStyle = core ? mix("#FFD9A8", col(u0, 1).replace(/^rgba\((\d+),(\d+),(\d+).*$/, (m, r1, g1, b1) => "#" + [r1, g1, b1].map((v) => (+v).toString(16).padStart(2, "0")).join("")), 0.55, 0.22 + r() * 0.3) : col(u0 + lum * 0.05, 0.08 + r() * 0.2); b.lineWidth = core ? 0.6 + r() * 1.6 : 0.8 + r() * 3; b.stroke();
      }
      for (let i = 0; i < 2115; i++) { const u = i / 2115, km = u * 42.195, k = at(km), th = 3 + (k.pace - 4.3) * 24; const x = u * w, y = yAt(km, k) + Math.sin(i * 1.7) * th * (km > 30 ? 1.7 : 0.9); b.fillStyle = mix("#FFE1B8", "#FFFFFF", 0.4, km > 30 ? 0.22 : 0.4); b.fillRect(x, y, 1.2, 1.2); }
      for (let i = 0; i < 14; i++) { const u = (i + 0.5) / 14, k = at(u * 42.195); glow(b, u * w, yAt(u * 42.195, k), h * 0.2, u < 0.55 ? "#FF7A2A" : "#8A46B8", 0.22); }
      b.globalCompositeOperation = "source-over"; grain(b, w, h, Math.round(w * h / 900), 0.045);
      b.fillStyle = "rgba(255,255,255,0.16)"; b.fillRect(w * (30 / 42.195), h * 0.9, 1, h * 0.06);
    });
    c.drawImage(base, 0, 0, w, h);
    if (!still) {
      c.globalCompositeOperation = "lighter";
      const km = p * 42.195, k = at(km); glow(c, p * w, yAt(km, k), h * 0.24, "#FFC27A", 0.32);
      for (let i = 0; i < 26; i++) { const u = ((p - i * 0.011) + 1) % 1, kk = at(u * 42.195), y = yAt(u * 42.195, kk) + Math.sin(i * 2.3 + t * 3) * 7; c.fillStyle = mix("#FFE9C4", "#FF7A2A", i / 26, 0.95 - i / 30); c.beginPath(); c.arc(u * w, y, 1 + (i < 5 ? 1.3 : 0), 0, 6.29); c.fill(); }
      c.globalCompositeOperation = "source-over";
    }
  };

  R.sleepless = function (c, w, h, t, still) {
    const S = SIG.sleepless, T = still ? 11.3 : t;
    const base = getBase(c.canvas, "sleepless", w, h, (b) => { const g = b.createLinearGradient(0, 0, 0, h); g.addColorStop(0, "#0C1136"); g.addColorStop(1, "#04051A"); b.fillStyle = g; b.fillRect(0, 0, w, h); b.globalCompositeOperation = "lighter"; glow(b, w / 2, h * 0.66, Math.min(w, h) * 0.5, "#2A3A9A", 0.22); b.globalCompositeOperation = "source-over"; grain(b, w, h, Math.round(w * h / 1400), 0.06); });
    c.drawImage(base, 0, 0, w, h);
    const cx = w / 2, cy = h * 0.66, Rr = Math.min(w, h) * 0.44, a0 = -Math.PI * 1.06 + Math.sin(T * 0.05) * 0.02, a1 = 0.06 * Math.PI;
    for (let hr = 0; hr < 8; hr++) { c.strokeStyle = "rgba(160,170,255,0.32)"; c.lineWidth = 1.2; c.beginPath(); for (let i = hr * 60; i <= hr * 60 + 60; i += 2) { const m = S.m[Math.min(479, i)], a = lerp(a0, a1, i / 480), rr = Rr * (0.86 + m.rest * 0.12 + (m.awake ? Math.sin(i * 1.7) * 0.02 : 0)); const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr; if (i === hr * 60) c.moveTo(x, y); else c.lineTo(x, y); } c.stroke(); }
    const rr = prng(77); c.globalCompositeOperation = "lighter";
    for (let i = 0; i < 480; i += 3) { const m = S.m[i]; if (!m.awake) continue; if (Math.sin(T * 0.13 + i * 0.37) <= -0.35) continue; const a = lerp(a0, a1, i / 480) + Math.sin(T * 0.7 + i) * 0.004, jx = Math.sin(T * 0.9 + i * 0.5) * 4, jy = Math.cos(T * 0.6 + i * 0.3) * 4, electric = (i * 7) % 5 === 0; c.strokeStyle = electric ? "rgba(96,231,255," + (0.45 + m.rest * 0.5) + ")" : "rgba(226,232,255," + (0.35 + m.rest * 0.45) + ")"; c.lineWidth = electric ? 1.3 : 0.8; c.beginPath(); let r0 = Rr * 0.5, x = cx + Math.cos(a) * r0 + jx, y = cy + Math.sin(a) * r0 + jy; c.moveTo(x, y); for (let k = 1; k <= 6; k++) { r0 += Rr * (0.08 + m.rest * 0.06); const aa = a + (rr() - 0.5) * 0.09; x = cx + Math.cos(aa) * r0 + jx; y = cy + Math.sin(aa) * r0 + jy; c.lineTo(x, y); } c.stroke(); if (electric) glow(c, x, y, 14, "#60E7FF", 0.25); }
    c.globalCompositeOperation = "source-over";
  };

  R.wedding = function (c, w, h, t, still) {
    const S = SIG.wedding, p = still ? 1 : Math.min(1, t / 22), T = t, cx = w / 2, cy = h / 2, Rr = Math.min(w, h) * 0.42;
    const rOf = (i) => Rr * (0.34 + (S.m[Math.max(0, Math.min(59, i))] - 70) / 60 * 0.5);
    const base = getBase(c.canvas, "wedding", w, h, (b) => {
      const g = b.createRadialGradient(cx, cy * 0.92, 10, cx, cy, Math.max(w, h) * 0.78); g.addColorStop(0, "#FCEBC9"); g.addColorStop(0.55, "#F9EFDF"); g.addColorStop(1, "#EFE1CF"); b.fillStyle = g; b.fillRect(0, 0, w, h);
      const r = prng(S.seed); for (let i = 0; i < 46; i++) glow(b, r() * w, r() * h, 18 + r() * 90, i % 3 ? "#F2D79A" : "#F0B8C6", 0.08 + r() * 0.12);
      b.globalCompositeOperation = "multiply";
      for (let i = 0; i < 60; i++) { const a = -Math.PI / 2 + i / 60 * 2 * Math.PI, hh = S.m[i], rr = rOf(i), f = (hh - 70) / 60; for (let k = 0; k < 8; k++) { const aa = a + (k - 3.5) * 0.016, len = rr * (0.5 + k * 0.075), x0 = cx + Math.cos(aa) * rr * 0.18, y0 = cy + Math.sin(aa) * rr * 0.18, x1 = cx + Math.cos(aa) * len, y1 = cy + Math.sin(aa) * len; b.beginPath(); b.moveTo(x0, y0); b.quadraticCurveTo(cx + Math.cos(aa + 0.22) * len * 0.62, cy + Math.sin(aa + 0.22) * len * 0.62, x1, y1); b.quadraticCurveTo(cx + Math.cos(aa - 0.22) * len * 0.62, cy + Math.sin(aa - 0.22) * len * 0.62, x0, y0); b.fillStyle = mix("#E48FA5", "#D9A441", f * 0.85 + k * 0.03, 0.06 + f * 0.09); b.fill(); } }
      b.globalCompositeOperation = "source-over"; b.lineCap = "round";
      for (let k = 3; k >= 1; k--) { b.beginPath(); for (let i = 0; i <= 240; i++) { const u = i / 240, a = -Math.PI / 2 + u * 2 * Math.PI, rr = rOf(Math.floor(u * 60)) * (1 + (k - 1) * 0.05); const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr; if (i === 0) b.moveTo(x, y); else b.lineTo(x, y); } b.strokeStyle = k === 1 ? "rgba(168,64,92,0.9)" : mix("#E48FA5", "#D9A441", 0.5, 0.22 / k); b.lineWidth = k === 1 ? 1.5 : 0.8; b.stroke(); }
      const a = -Math.PI / 2 + (34 / 60) * 2 * Math.PI, r0 = rOf(34), px = cx + Math.cos(a) * r0, py = cy + Math.sin(a) * r0;
      for (let k = 0; k < 28; k++) { const aa = a - 1.1 + (k / 27) * 2.2, len = Rr * (0.3 + 0.5 * Math.sin(k / 27 * Math.PI)); const lg = b.createLinearGradient(px, py, px + Math.cos(aa) * len, py + Math.sin(aa) * len); lg.addColorStop(0, "rgba(217,164,65,0.45)"); lg.addColorStop(1, "rgba(217,164,65,0)"); b.strokeStyle = lg; b.lineWidth = 1 + (k % 4 === 0 ? 1.2 : 0); b.beginPath(); b.moveTo(px, py); b.lineTo(px + Math.cos(aa) * len, py + Math.sin(aa) * len); b.stroke(); }
      glow(b, px, py, Rr * 0.34, "#FFF3D6", 0.9); glow(b, px, py, Rr * 0.12, "#F2C6D0", 0.7);
      grain(b, w, h, Math.round(w * h / 1600), 0.05, "#7A4A2A");
    });
    const idx = Math.min(59, Math.floor(p * 60)), heart = S.m[idx], breathe = still ? 0 : Math.sin(T * 2 * Math.PI * (heart / 60)) * 0.006;
    c.save(); c.translate(cx, cy); c.scale(1 + breathe, 1 + breathe); c.translate(-cx, -cy);
    c.globalAlpha = 0.28; c.drawImage(base, 0, 0, w, h); c.globalAlpha = 1;
    c.save(); c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, Math.max(w, h), -Math.PI / 2, -Math.PI / 2 + p * 2 * Math.PI); c.closePath(); c.clip(); c.drawImage(base, 0, 0, w, h); c.restore();
    c.restore();
    const open = clamp((p - 34 / 60) * 5, 0, 1);
    if (open > 0 && open < 1) { const a = -Math.PI / 2 + (34 / 60) * 2 * Math.PI, r0 = rOf(34), px = cx + Math.cos(a) * r0, py = cy + Math.sin(a) * r0; glow(c, px, py, Rr * 0.5 * (1 - open), "#FFF3D6", 0.6 * (1 - open)); }
    if (!still) { const r = prng(5); for (let i = 0; i < 18; i++) { const a = r() * 6.28 + T * 0.05 * (i % 2 ? 1 : -1), rr = Rr * (0.5 + r() * 0.6), x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr; c.fillStyle = "rgba(217,164,65," + (0.25 + 0.35 * Math.abs(Math.sin(T * 0.8 + i))) + ")"; c.beginPath(); c.arc(x, y, 1.1, 0, 6.29); c.fill(); } }
  };

  R.himalaya = function (c, w, h, t, still) {
    const S = SIG.himalaya, T = still ? 20 : t, TOP = 6189, BOT = 2800;
    const yOf = (alt) => h * 0.96 - (alt - BOT) / (TOP - BOT) * h * 0.9;
    const base = getBase(c.canvas, "himalaya", w, h, (b) => {
      const g = b.createLinearGradient(0, 0, 0, h); g.addColorStop(0, "#FFFFFF"); g.addColorStop(0.42, "#D6E8F2"); g.addColorStop(1, "#4E5A67"); b.fillStyle = g; b.fillRect(0, 0, w, h);
      for (let L = 0; L < 11; L++) {
        const f = 1 - L / 10, alt = BOT + f * (TOP - BOT) * 0.98, yb = yOf(alt), amp = h * (0.05 + 0.09 * (1 - f));
        const spo2 = 99 - f * 22, sat = clamp((spo2 - 70) / 29, 0, 1);
        const fill = mix(mixHex("#2F4A5E", "#8FA6B6", 1 - sat), "#F6FAFC", f * 0.92, 0.94);
        b.beginPath(); b.moveTo(0, h);
        for (let x = 0; x <= w; x += 3) { const yy = yb - fbm(x * 0.0035 + L * 7.1, L * 3.3, 5) * amp * 1.6 + amp * 0.5 - Math.abs(fbm(x * 0.012 + L, 9, 2) - 0.5) * amp * 0.6; b.lineTo(x, yy); }
        b.lineTo(w, h); b.closePath(); b.fillStyle = fill; b.fill();
        b.strokeStyle = mix("#F6FAFC", "#3B5568", (1 - f) * 0.7, 0.35 + (1 - f) * 0.3); b.lineWidth = 0.8; for (let s = 1; s <= 4; s++) { b.beginPath(); for (let x = 0; x <= w; x += 4) { const yy = yb - fbm(x * 0.0035 + L * 7.1, L * 3.3, 5) * amp * 1.6 + amp * 0.5 - Math.abs(fbm(x * 0.012 + L, 9, 2) - 0.5) * amp * 0.6 + s * amp * 0.22 + Math.sin(x * 0.03 + s) * 1.5; if (x === 0) b.moveTo(x, yy); else b.lineTo(x, yy); } b.globalAlpha = 0.5; b.stroke(); b.globalAlpha = 1; }
        const r = prng(L + 3); b.fillStyle = "rgba(255,255,255," + (0.2 + f * 0.5) + ")"; for (let i = 0; i < 160 * f; i++) { const x = r() * w; const yy = yb - fbm(x * 0.0035 + L * 7.1, L * 3.3, 5) * amp * 1.6 + amp * 0.5 - Math.abs(fbm(x * 0.012 + L, 9, 2) - 0.5) * amp * 0.6 + r() * amp * 0.35; b.fillRect(x, yy, 1.4, 1.4); }
      }
      b.lineCap = "round";
      for (let pass = 0; pass < 2; pass++) { b.beginPath(); for (let i = 0; i < S.h.length; i++) { const x = w * 0.12 + (i / (S.h.length - 1)) * w * 0.76, y = yOf(S.h[i].alt) + Math.sin(i * 1.9) * (S.h[i].heart - 60) * 0.06; if (i === 0) b.moveTo(x, y); else b.lineTo(x, y); } b.strokeStyle = pass ? "rgba(214,69,60,0.95)" : "rgba(214,69,60,0.22)"; b.lineWidth = pass ? 1.6 : 7; b.stroke(); }
      const top = b.createLinearGradient(0, 0, 0, h * 0.3); top.addColorStop(0, "rgba(255,255,255,0.9)"); top.addColorStop(1, "rgba(255,255,255,0)"); b.fillStyle = top; b.fillRect(0, 0, w, h * 0.3);
      grain(b, w, h, Math.round(w * h / 1500), 0.05, "#2F4A5E");
    });
    c.drawImage(base, 0, 0, w, h);
    const my = h - ((T * 4) % (h * 1.3)); const mg = c.createLinearGradient(0, my - h * 0.16, 0, my + h * 0.16); mg.addColorStop(0, "rgba(255,255,255,0)"); mg.addColorStop(0.5, "rgba(255,255,255,0.22)"); mg.addColorStop(1, "rgba(255,255,255,0)"); c.fillStyle = mg; c.fillRect(0, my - h * 0.16, w, h * 0.32);
    if (!still) { const u = ((T % 60) + 60) % 60 / 60, i = Math.max(0, Math.min(S.h.length - 1, Math.floor(u * (S.h.length - 1)))), x = w * 0.12 + u * w * 0.76, y = yOf(S.h[i].alt); glow(c, x, y, 26, "#D6453C", 0.35); c.fillStyle = "rgba(214,69,60,0.95)"; c.beginPath(); c.arc(x, y, 3, 0, 6.29); c.fill(); }
  };

  R.dive = function (c, w, h, t, still) {
    const S = SIG.dive, T = still ? 8.7 : (t % 30), n = S.s.length, yOf = (d) => h * 0.06 + (d / 50) * h * 0.86;
    const base = getBase(c.canvas, "dive", w, h, (b) => {
      const g = b.createLinearGradient(0, 0, 0, h); g.addColorStop(0, "#66E6D6"); g.addColorStop(0.3, "#0F7E90"); g.addColorStop(0.7, "#052C3C"); g.addColorStop(1, "#010810"); b.fillStyle = g; b.fillRect(0, 0, w, h);
      for (let d = 0; d <= 50; d += 0.5) { const f = d / 50; if ((d * 2) % Math.max(1, Math.round(8 - f * 7)) !== 0) continue; const y = yOf(d); b.strokeStyle = "rgba(190,250,240," + (0.04 + (1 - f) * 0.24) + ")"; b.lineWidth = 0.7; b.beginPath(); for (let x = 0; x <= w; x += 6) { const yy = y + Math.sin(x * 0.02 + d) * 2 * (1 - f); if (x === 0) b.moveTo(x, yy); else b.lineTo(x, yy); } b.stroke(); }
      const r = prng(S.seed); b.fillStyle = "rgba(220,255,250,0.5)"; for (let i = 0; i < Math.round(w * h / 1800); i++) { const y = r() * h; b.globalAlpha = 0.15 + (1 - y / h) * 0.5; b.fillRect(r() * w, y, 1, 1); } b.globalAlpha = 1;
      b.globalCompositeOperation = "lighter";
      b.beginPath(); for (let i = 0; i <= 78; i++) { const s = S.s[i], x = w * 0.5 - (s.heart - 30) * w * 0.006 - 6, y = yOf(s.d); if (i === 0) b.moveTo(x, y); else b.lineTo(x, y); } for (let i = 78; i < n; i++) { const s = S.s[i], x = w * 0.5 + (s.heart - 30) * w * 0.006 + 6, y = yOf(s.d); b.lineTo(x, y); } b.closePath();
      const bg = b.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, "rgba(207,246,241,0.42)"); bg.addColorStop(0.6, "rgba(120,220,210,0.12)"); bg.addColorStop(1, "rgba(207,246,241,0.03)"); b.fillStyle = bg; b.fill(); b.strokeStyle = "rgba(207,246,241,0.85)"; b.lineWidth = 1.3; b.stroke();
      glow(b, w * 0.5, yOf(50) + 4, w * 0.16, "#7FE8DD", 0.16); b.fillStyle = "rgba(207,246,241,0.7)"; b.fillRect(w * 0.5 - 22, yOf(50) + 6, 44, 1);
      b.globalCompositeOperation = "source-over";
    });
    c.drawImage(base, 0, 0, w, h);
    c.globalCompositeOperation = "lighter";
    for (let k = 0; k < 9; k++) { const sx = w * (0.2 + k * 0.075) + Math.sin(T * 0.25 + k) * 12, spread = 30 + k * 6, lg = c.createLinearGradient(0, 0, 0, h * 0.7); lg.addColorStop(0, "rgba(220,255,250," + (0.14 + 0.06 * Math.sin(T * 0.4 + k * 1.7)) + ")"); lg.addColorStop(1, "rgba(220,255,250,0)"); c.fillStyle = lg; c.beginPath(); c.moveTo(sx - 4, 0); c.lineTo(sx + 4, 0); c.lineTo(sx + spread + Math.sin(T * 0.2 + k) * 20, h * 0.7); c.lineTo(sx - spread + Math.sin(T * 0.2 + k) * 20, h * 0.7); c.closePath(); c.fill(); }
    const r = prng(9); for (let i = 0; i < 70; i++) { const x = r() * w, y = (r() * h + T * (4 + r() * 8)) % h; c.fillStyle = "rgba(220,255,250," + (0.2 + (1 - y / h) * 0.5) + ")"; c.fillRect(x, y, 1.2, 1.2); }
    const i = Math.max(0, Math.min(n - 1, Math.floor((T / 30) * n))), s = S.s[i], dx = w * 0.5 + (i <= 78 ? -1 : 1) * ((s.heart - 30) * w * 0.006 + 6);
    for (let k = 1; k <= 6; k++) { const j = Math.max(0, i - k * 3), ss = S.s[j], x = w * 0.5 + (j <= 78 ? -1 : 1) * ((ss.heart - 30) * w * 0.006 + 6); c.fillStyle = "rgba(239,255,252," + (0.5 - k * 0.07) + ")"; c.beginPath(); c.arc(x, yOf(ss.d), 2.6 - k * 0.3, 0, 6.29); c.fill(); }
    glow(c, dx, yOf(s.d), 22, "#EFFFFC", 0.45); c.fillStyle = "#EFFFFC"; c.beginPath(); c.arc(dx, yOf(s.d), 3.2, 0, 6.29); c.fill();
    c.globalCompositeOperation = "source-over";
    const cau = c.createLinearGradient(0, 0, 0, h * 0.12); cau.addColorStop(0, "rgba(255,255,255,0.35)"); cau.addColorStop(1, "rgba(255,255,255,0)"); c.fillStyle = cau; c.fillRect(0, 0, w, h * 0.12);
  };

  R.stage = function (c, w, h, t, still) {
    const S = SIG.stage, p = still ? 1 : (t % 36) / 36, T = t, x0 = w * 0.1, xw = w * 0.86, voice = "#FF3FA4", gold = "#F2B84B";
    const base = getBase(c.canvas, "stage", w, h, (b) => {
      b.fillStyle = "#110D0B"; b.fillRect(0, 0, w, h);
      const cone = b.createLinearGradient(0, 0, 0, h); cone.addColorStop(0, "rgba(242,184,75,0.55)"); cone.addColorStop(0.7, "rgba(242,184,75,0.10)"); cone.addColorStop(1, "rgba(242,184,75,0)"); b.fillStyle = cone; b.beginPath(); b.moveTo(w * 0.44, -10); b.lineTo(w * 0.56, -10); b.lineTo(w * 0.92, h); b.lineTo(w * 0.08, h); b.closePath(); b.fill();
      const r = prng(S.seed); for (let i = 0; i < Math.round(w * h / 1200); i++) { const x = r() * w, y = r() * h, inCone = Math.abs(x - w / 2) < (0.06 + 0.36 * y / h) * w; b.fillStyle = "rgba(255,225,170," + (inCone ? 0.08 + r() * 0.18 : 0.02) + ")"; b.fillRect(x, y, 1, 1); }
      const fl = b.createRadialGradient(w / 2, h * 0.98, 5, w / 2, h * 0.98, w * 0.5); fl.addColorStop(0, "rgba(242,184,75,0.35)"); fl.addColorStop(1, "rgba(242,184,75,0)"); b.fillStyle = fl; b.fillRect(0, h * 0.6, w, h * 0.4);
      b.globalCompositeOperation = "lighter"; b.lineCap = "round";
      S.ph.forEach((ph) => {
        const u0 = ph.t0 / S.dur, u1 = (ph.t0 + ph.len) / S.dur, yc = h * 0.6 - ph.pitch * h * 0.28, A = ph.amp * h * 0.1;
        b.beginPath(); for (let u = u0; u <= u1; u += 0.0012) { const x = x0 + u * xw, lu = (u - u0) / (u1 - u0), env = Math.pow(Math.sin(lu * Math.PI), 0.6), trem = ph.trem * Math.sin(u * 4000) * 6; b.lineTo(x, yc - (Math.sin(u * 900 * (0.6 + ph.pitch)) * A * env + A * 0.35 * env + trem * env)); } for (let u = u1; u >= u0; u -= 0.0012) { const x = x0 + u * xw, lu = (u - u0) / (u1 - u0), env = Math.pow(Math.sin(lu * Math.PI), 0.6), trem = ph.trem * Math.sin(u * 4000) * 6; b.lineTo(x, yc - (Math.sin(u * 900 * (0.6 + ph.pitch)) * A * env - A * 0.35 * env + trem * env)); } b.closePath(); b.fillStyle = rgba(voice, 0.22); b.fill();
        for (let harm = 3; harm >= 0; harm--) { b.strokeStyle = harm === 0 ? rgba(voice, 0.95) : mix(voice, gold, harm / 3, 0.3 - harm * 0.06); b.lineWidth = harm === 0 ? 1.6 : 0.8; b.beginPath(); for (let u = u0; u <= u1; u += 0.0012) { const x = x0 + u * xw, lu = (u - u0) / (u1 - u0), env = Math.pow(Math.sin(lu * Math.PI), 0.6), trem = ph.trem * Math.sin(u * 4000) * 6; const y = yc - harm * A * 0.55 + Math.sin(u * 900 * (0.6 + ph.pitch)) * A * env / (1 + harm) + trem * env; if (u === u0) b.moveTo(x, y); else b.lineTo(x, y); } b.stroke(); }
        glow(b, x0 + (u0 + u1) / 2 * xw, yc, (u1 - u0) * xw * 0.6, voice, 0.16);
        const gx = x0 + u1 * xw + 4; b.strokeStyle = rgba(gold, 0.35); b.lineWidth = 0.8; b.beginPath(); b.arc(gx + 6, yc, 6, Math.PI * 0.2, Math.PI * 0.8); b.stroke();
      });
      b.globalCompositeOperation = "source-over";
    });
    c.save(); c.beginPath(); c.rect(0, 0, x0 + p * xw + 8, h); c.clip(); c.drawImage(base, 0, 0, w, h); c.restore();
    if (p < 1) { c.fillStyle = "#110D0B"; c.fillRect(x0 + p * xw + 8, 0, w, h); const cone = c.createLinearGradient(0, 0, 0, h); cone.addColorStop(0, "rgba(242,184,75,0.4)"); cone.addColorStop(1, "rgba(242,184,75,0)"); c.fillStyle = cone; c.beginPath(); c.moveTo(w * 0.44, -10); c.lineTo(w * 0.56, -10); c.lineTo(w * 0.92, h); c.lineTo(w * 0.08, h); c.closePath(); c.save(); c.beginPath(); c.rect(x0 + p * xw + 8, 0, w, h); c.clip(); c.fill(); c.restore(); }
    if (!still) {
      c.globalCompositeOperation = "lighter";
      const beat = 0.5 + 0.5 * Math.sin(T * 2 * Math.PI * (118 / 60)); glow(c, x0 - 18, h * 0.55, 10 + beat * 8, gold, 0.35 + beat * 0.4);
      const cur = S.ph.find((ph) => p >= ph.t0 / S.dur && p <= (ph.t0 + ph.len) / S.dur); if (cur) { const yc = h * 0.6 - cur.pitch * h * 0.28; glow(c, x0 + p * xw, yc, 34, "#FFFFFF", 0.5); glow(c, x0 + p * xw, yc, 90, voice, 0.25); }
      const r = prng(21); for (let i = 0; i < 40; i++) { const x = w / 2 + (r() - 0.5) * w * 0.7 * (0.3 + 0.7 * r()), y = (r() * h + T * (3 + r() * 5)) % h; if (Math.abs(x - w / 2) > (0.06 + 0.36 * y / h) * w) continue; c.fillStyle = "rgba(255,230,180," + (0.15 + 0.35 * Math.abs(Math.sin(T + i))) + ")"; c.fillRect(x, y, 1.3, 1.3); }
      c.globalCompositeOperation = "source-over";
    }
  };

  // ── mount ────────────────────────────────────────────────────────────────
  const mounts = new Map();
  function ctx(cv) { const w = cv.clientWidth || 300, h = cv.clientHeight || 300, dpr = Math.min(2, window.devicePixelRatio || 1); if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); } const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0); return { c, w, h }; }
  function mount(cv, id, opts) {
    opts = opts || {}; const draw = R[id]; if (!draw) return null;
    let m = mounts.get(cv); if (m && m.id === id) { m.opts = opts; return m; }
    if (m) cancelAnimationFrame(m.raf);
    m = { id, opts, t0: performance.now(), raf: 0, paused: false, scrub: null };
    const step = (now) => { m.raf = requestAnimationFrame(step); if (now - (m.last || 0) < 33 || !cv.isConnected) return; m.last = now; const t = Math.max(0, m.scrub != null ? m.scrub : (m.paused ? m.pausedAt : (now - m.t0) / 1000 * (opts.speed || 1))); const { c, w, h } = ctx(cv); draw(c, w, h, t, false); m.t = t; };
    if (MOTION === "still" || opts.still) { const { c, w, h } = ctx(cv); draw(c, w, h, 0, true); m.t = 0; }
    else m.raf = requestAnimationFrame(step);
    mounts.set(cv, m); return m;
  }
  function pause(cv, on) { const m = mounts.get(cv); if (!m) return; if (on) { m.pausedAt = m.t || 0; m.paused = true; } else { m.paused = false; m.scrub = null; m.t0 = performance.now() - (m.t || 0) * 1000; } }
  // Reduced motion (REL-602): there is no animation loop, so scrubbing draws
  // the single frame for time t at once; capture then records that t.
  function scrub(cv, t) { const m = mounts.get(cv); if (!m) return; m.paused = true; m.scrub = t; if (MOTION === "still" || m.opts.still) { const { c, w, h } = ctx(cv); R[m.id](c, w, h, Math.max(0, t), false); m.t = t; } }
  function elapsed(cv) { const m = mounts.get(cv); return m ? (m.t || 0) : 0; }
  function capture(cv) { const m = mounts.get(cv); const t = m ? (m.t || 0) : 0; const seed = (SIG[m ? m.id : "marathon"].seed ^ Math.round(t * 1000)) >>> 0; return { dataURL: cv.toDataURL("image/png"), t, seed: hex(seed) }; }
  function still(id, w, h) { const cv = document.createElement("canvas"); cv.width = w; cv.height = h; R[id](cv.getContext("2d"), w, h, 0, true); return cv; }
  export const Moments = { MOMENTS, byId, SIG, R, mount, pause, scrub, elapsed, capture, still, hex, setMotion: (m) => { MOTION = m; } };
