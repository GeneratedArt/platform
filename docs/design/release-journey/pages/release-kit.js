/* GeneratedArt · release kit · the one artwork every Release page draws.
   Load AFTER ./bioart.js:  <script src="./release-kit.js"></script>  ->  window.GARelease
   Plain ES2017, no modules, no network. Every BioArt call is guarded, so a page never breaks:
   without the engine the canvases stay paper, and after 5 s they show a neutral "artwork" placeholder.

   THE PIECE (fixed, so the same image appears on every page)
   - signal: BioArt.series(SERIES) below: seed 0x5EED, 480 unitless points, 12 bins. A synthetic night-shaped line:
     starts high, settles low with small waves, one short rise before the middle, climbs again at the end.
   - engine: BioArt kind "flow", salt 21, margin 0, drawn at 720 x 960 (3:4 portrait) off screen.
   - schedule: 340 frames of 0.033 s; the flow is revealed left to right over the first 200 frames
     (progress = min(0.999, 0.04 + 0.96 * frame / 200)), then keeps painting until frame 340. That frame is the piece.
   - "final" shows frame 340. "live" replays frames 0..340 at about 30 a second and stops on the same frame.
   - the signal's seed is pinned (PINNED_SEED) so the palette cannot drift between JavaScript engines. */
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var VERSION = "1.0.0";
  if (window.GARelease && window.GARelease.version === VERSION) return; // loaded twice (several components on one sheet): keep the first

  var PAPER = "#FAFAF7", TABLE = "#EFEEE8", INK = "#0A0A0A", MUTE = "rgba(10,10,10,0.66)", RULE = "rgba(10,10,10,0.12)", DASH = "rgba(10,10,10,0.35)";
  var MONO = "'JetBrains Mono', ui-monospace, Menlo, monospace";

  // ---------------------------------------------------------------- constants
  var PIECE = Object.freeze({
    title: "Synthetic night 01",
    label: "Synthetic series · not real data",
    description: "Short, thick brush-like strokes in deep blue, teal and magenta cover a pale paper ground, with burnt-orange strokes gathered along the left and right edges. " +
      "The strokes are packed tightly on the left, where they rise upward, then lean and dip leftward across the middle and thin out toward the right, where bare paper shows between them.",
    keptNumber: "GA-EXAMPLE-K-0001",
    previewNumber: "preview 0x5EED",
    orderId: "GA-EXAMPLE-0001",
    certificateId: "GA-EXAMPLE-C-0001",
    email: "visitor@example.com",
    engine: "engine 1.0.0",
    source: "Overnight heart rate · 7–8 h · full coverage"
  });
  var PRINT = Object.freeze({
    name: "Giclée print",
    size: "30 × 40 cm (12 × 16 in)",
    paper: "Cotton rag, matte",
    price: "CHF 000.00",
    shipping: "CHF 00.00",
    total: "CHF 000.00",
    note: "Example amounts · the server sets every price"
  });

  // ---------------------------------------------------------------- the fixed synthetic series
  function nightShape(t) {
    var d = t < 0.25 ? 0.86 - 1.7 * t : 0.44 + 0.4 * Math.pow(Math.max(0, t - 0.55) / 0.45, 1.6);
    return d + 0.08 * Math.sin(t * Math.PI * 11) + (t > 0.4 && t < 0.44 ? 0.32 : 0);
  }
  var SERIES = { seed: 0x5EED, n: 480, bins: 12, base: 0.62, follow: 0.1, jitter: 0.045, noise: 0.025, jumpAt: 0.12, breakAt: 3, shape: nightShape };
  var PINNED_SEED = 42646632;          // = BioArt.hash32(samples) of SERIES, written down so the palette is fixed
  var SALT = 21, MASTER_W = 720, MASTER_H = 960, FRAMES = 340, REVEAL = 200, DT = 0.033, STEP_MS = 33;
  function schedule(frame) { return Math.min(0.999, 0.04 + 0.96 * frame / REVEAL); }

  // ---------------------------------------------------------------- windows for the picker (synthetic, no real dates)
  var WINDOWS = [
    { id: "w-night-1", kind: "night", label: "A night of heart rate", day: "Night 1", localRange: "23:10 – 06:50 · Europe/Zurich (UTC+1)", duration: "7 h 40 min",
      coverage: "Full coverage", quality: "Steady signal", state: "ok", stateLabel: "Ready", crossesZone: false,
      summary: "Night 1. A night of heart rate, 23:10 to 06:50, Europe/Zurich, UTC+1. 7 hours 40 minutes. Full coverage, steady signal." },
    { id: "w-workout-1", kind: "workout", label: "A workout", day: "Workout 1", localRange: "18:05 – 18:55 · Europe/Zurich (UTC+1)", duration: "50 min",
      coverage: "Full coverage", quality: "Steady signal", state: "ok", stateLabel: "Ready", crossesZone: false,
      summary: "Workout 1. A workout, 18:05 to 18:55, Europe/Zurich, UTC+1. 50 minutes. Full coverage, steady signal." },
    { id: "w-night-2", kind: "night", label: "A night of heart rate", day: "Night 2", localRange: "23:40 – 06:30 · Europe/Zurich (UTC+1)", duration: "6 h 50 min",
      coverage: "About two thirds covered · two gaps", quality: "Usable, with gaps", state: "partial", stateLabel: "Partial", crossesZone: false,
      summary: "Night 2. A night of heart rate, 23:40 to 06:30, Europe/Zurich, UTC+1. 6 hours 50 minutes. About two thirds covered, with two gaps." },
    { id: "w-night-3", kind: "night", label: "A night of heart rate", day: "Night 3", localRange: "22:30 Europe/Zurich (UTC+1) – 05:10 Europe/London (UTC+0)", duration: "7 h 40 min",
      coverage: "Full coverage", quality: "Steady signal", state: "ok", stateLabel: "Ready", crossesZone: true,
      zoneNote: "This window crosses a time zone change. It starts in Europe/Zurich (UTC+1) and ends in Europe/London (UTC+0). The duration is elapsed time.",
      summary: "Night 3. A night of heart rate, 22:30 Europe/Zurich, UTC+1, to 05:10 Europe/London, UTC+0. 7 hours 40 minutes of elapsed time. Full coverage, steady signal." },
    { id: "w-workout-2", kind: "workout", label: "A workout", day: "Workout 2", localRange: "07:15 – 07:57 · Europe/Zurich (UTC+1)", duration: "42 min",
      coverage: "Ends early · the rest has not synced yet", quality: "Incomplete until the next sync", state: "stale", stateLabel: "Not synced", crossesZone: false,
      lastSync: "Last sync 2 days ago",
      summary: "Workout 2. A workout, 07:15 to 07:57, Europe/Zurich, UTC+1. 42 minutes. Ends early because the rest has not synced yet. Last sync 2 days ago." },
    { id: "w-night-4", kind: "night", label: "A night of heart rate", day: "Night 4", localRange: "23:00 – 07:00 · Europe/Zurich (UTC+1)", duration: "8 h",
      coverage: "No samples", quality: "Nothing to draw from", state: "empty", stateLabel: "No data", crossesZone: false,
      summary: "Night 4. A night of heart rate, 23:00 to 07:00, Europe/Zurich, UTC+1. 8 hours. No samples in this window." }
  ].map(function (w) { return Object.freeze(w); });
  Object.freeze(WINDOWS);

  function workoutShape(t) { return t < 0.12 ? 0.22 + 3.2 * t : (t < 0.78 ? 0.62 + 0.16 * Math.sin(t * Math.PI * 14) + 0.1 * t : 0.82 - 2.4 * (t - 0.78)); }
  function night2Shape(t) { return 0.7 - 0.34 * Math.sin(t * Math.PI * 1.15) + 0.07 * Math.sin(t * Math.PI * 9) + (t > 0.86 ? (t - 0.86) * 1.6 : 0); }
  function night3Shape(t) { return 0.78 - 0.4 * Math.sin(t * Math.PI * 1.05) + 0.06 * Math.sin(t * Math.PI * 13 + 1) + (t > 0.62 && t < 0.66 ? 0.22 : 0); }
  function workout2Shape(t) { return t < 0.18 ? 0.2 + 2.6 * t : 0.6 + 0.2 * Math.sin(t * Math.PI * 9); }
  // trace recipes, index-aligned with WINDOWS. gaps = stretches with no samples (0..1); mark = position of the zone change.
  var TRACES = [
    { def: SERIES, gaps: [] },
    { def: { seed: 0x5EED + 101, n: 150, base: 0.22, follow: 0.4, jitter: 0.05, noise: 0.03, shape: workoutShape }, gaps: [] },
    { def: { seed: 0x5EED + 202, n: 410, base: 0.68, follow: 0.12, jitter: 0.045, noise: 0.025, shape: night2Shape }, gaps: [[0.22, 0.34], [0.61, 0.83]] },
    { def: { seed: 0x5EED + 303, n: 460, base: 0.76, follow: 0.12, jitter: 0.04, noise: 0.025, shape: night3Shape }, gaps: [], mark: 0.46 },
    { def: { seed: 0x5EED + 404, n: 126, base: 0.2, follow: 0.4, jitter: 0.05, noise: 0.03, shape: workout2Shape }, gaps: [[0.62, 1]] },
    { def: { seed: 0x5EED + 505, n: 480, base: 0.5, follow: 0.1, jitter: 0, noise: 0, shape: function () { return 0.5; } }, gaps: [[0, 1]] }
  ];
  // same generator as BioArt.prng / BioArt.series (samples only), kept here so a trace never needs the engine
  function prng(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function localSamples(def) {
    var r = prng(def.seed), n = def.n, s = [], v = def.base;
    for (var i = 0; i < n; i++) { var t = i / n; v += (def.shape(t, i) - v) * def.follow + (r() - 0.5) * def.jitter; s.push(Math.max(0, Math.min(1, v + (r() - 0.5) * def.noise))); }
    return s;
  }
  var sampleCache = {};
  function samplesFor(i) { if (!sampleCache[i]) sampleCache[i] = localSamples(TRACES[i].def); return sampleCache[i]; }

  // ---------------------------------------------------------------- engine access (all guarded)
  function bio() { try { var B = window.BioArt; return B && typeof B.series === "function" && typeof B.offscreen === "function" ? B : null; } catch (e) { return null; } }
  var sig = null, master = null, engineFailed = false;
  function signal() {
    if (sig) return sig;
    var B = bio(); if (!B) return null;
    try { var s = B.series(SERIES); s.seed = PINNED_SEED; sig = s; } catch (e) { sig = null; engineFailed = true; }
    return sig;
  }
  // one off-screen run of the piece; the frame counter drives the reveal, so every run paints the same frames
  function makeSim() {
    var B = bio(), s = signal(); if (!B || !s) return null;
    try {
      var holder = { o: null };
      var o = B.offscreen(MASTER_W, MASTER_H, { key: "ga-release-piece", kind: "flow", sig: s, salt: SALT, margin: 0, prog: function () { return schedule(holder.o ? holder.o.st.frame : 0); } });
      holder.o = o;
      return o && o.cv && o.st ? o : null;
    } catch (e) { engineFailed = true; return null; }
  }
  function finalFrame() {
    if (master) return master;
    if (engineFailed) return null;
    var o = makeSim(); if (!o) return null;
    try { o.run(FRAMES); master = o.cv; } catch (e) { engineFailed = true; master = null; }
    return master;
  }

  // ---------------------------------------------------------------- canvas helpers
  var reg = new Map(); // canvas -> entry { kind, cv, key, w, h, drawn, ... }
  function boxOf(cv) {
    var w = cv.clientWidth || 0, h = cv.clientHeight || 0;
    if ((!w || !h) && typeof cv.getBoundingClientRect === "function") { try { var r = cv.getBoundingClientRect(); w = w || Math.round(r.width); h = h || Math.round(r.height); } catch (e) { /* not laid out */ } }
    return { w: w, h: h };
  }
  function prep(cv) {
    var b = boxOf(cv); if (!b.w || !b.h || typeof cv.getContext !== "function") return null;
    var dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    var bw = Math.max(1, Math.round(b.w * dpr)), bh = Math.max(1, Math.round(b.h * dpr));
    if (cv.width !== bw) cv.width = bw;
    if (cv.height !== bh) cv.height = bh;
    var c = cv.getContext("2d"); if (!c) return null;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.globalAlpha = 1; c.globalCompositeOperation = "source-over";
    return { c: c, w: b.w, h: b.h };
  }
  function dash(c, pattern) { if (typeof c.setLineDash === "function") c.setLineDash(pattern); }
  function monoText(c, text, x, y, size, colour, align) {
    c.font = "500 " + size + "px " + MONO; c.textAlign = align || "left"; c.textBaseline = "middle"; c.fillStyle = colour; c.fillText(text, x, y);
    c.textAlign = "left"; c.textBaseline = "alphabetic";
  }
  function placeholder(c, x, y, w, h) {
    c.fillStyle = PAPER; c.fillRect(x, y, w, h);
    if (w > 6 && h > 6) { c.strokeStyle = DASH; c.lineWidth = 1; dash(c, [4, 4]); c.strokeRect(x + 2.5, y + 2.5, w - 5, h - 5); dash(c, []); }
    if (w >= 56 && h >= 20) monoText(c, "artwork", x + w / 2, y + h / 2, 11, MUTE, "center");
  }
  function blit(p, src, fit) {
    var c = p.c, k = fit === "cover" ? Math.max(p.w / MASTER_W, p.h / MASTER_H) : Math.min(p.w / MASTER_W, p.h / MASTER_H);
    var dw = MASTER_W * k, dh = MASTER_H * k;
    c.fillStyle = PAPER; c.fillRect(0, 0, p.w, p.h);
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = "high";
    c.drawImage(src, (p.w - dw) / 2, (p.h - dh) / 2, dw, dh);
  }

  // ---------------------------------------------------------------- waiting for the engine
  var waiters = [], pollTimer = 0, pollStart = 0, gaveUp = false, POLL_MS = 80, GIVE_UP_MS = 5000;
  function nowMs() { try { return window.performance && typeof window.performance.now === "function" ? window.performance.now() : Date.now(); } catch (e) { return Date.now(); } }
  function later(fn, ms) { try { return window.setTimeout(fn, ms); } catch (e) { try { return setTimeout(fn, ms); } catch (e2) { return 0; } } }
  function call(cb) { if (typeof cb === "function") { try { cb(api); } catch (e) { /* the page's own error stays the page's */ } } }
  function redrawAll() { reg.forEach(function (e, cv) { if (cv.isConnected === false) { drop(cv); return; } e.drawn = false; redraw(e); }); }
  function poll() {
    pollTimer = 0;
    if (bio()) { gaveUp = false; var list = waiters; waiters = []; redrawAll(); list.forEach(call); return; }
    if (nowMs() - pollStart >= GIVE_UP_MS) { gaveUp = true; waiters = []; redrawAll(); return; } // quiet: no callback, placeholders instead
    pollTimer = later(poll, POLL_MS);
  }
  function ready(cb) {
    if (bio()) { call(cb); return true; }
    if (typeof cb === "function") waiters.push(cb);
    if (!pollTimer) { pollStart = nowMs(); gaveUp = false; pollTimer = later(poll, POLL_MS); }
    return false;
  }

  // ---------------------------------------------------------------- registry, resize, sweep
  var ro = null;
  try { if (typeof window.ResizeObserver === "function") ro = new window.ResizeObserver(function (items) { for (var i = 0; i < items.length; i++) { var e = reg.get(items[i].target); if (e) { var b = boxOf(e.cv); if (b.w !== e.w || b.h !== e.h || !e.drawn) redraw(e); } } }); } catch (e) { ro = null; }
  function enter(cv, kind) {
    var e = reg.get(cv);
    if (e && e.kind === kind) return e;
    if (e) drop(cv);
    e = { kind: kind, cv: cv, key: "", w: 0, h: 0, drawn: false, sim: null, done: false, tries: 0 };
    reg.set(cv, e);
    if (ro) { try { ro.observe(cv); } catch (err) { /* keep going without it */ } }
    return e;
  }
  function drop(cv) { var e = reg.get(cv); if (e) e.sim = null; reg.delete(cv); if (ro) { try { ro.unobserve(cv); } catch (err) { /* gone already */ } } }
  function sweep(keep) { reg.forEach(function (e, cv) { if (cv !== keep && cv.isConnected === false) drop(cv); }); }
  function redraw(e) {
    try {
      var ok = e.kind === "art" ? drawArt(e) : e.kind === "proof" ? drawProof(e) : drawTrace(e);
      if (!ok && !ro && e.tries < 25 && !boxOf(e.cv).w) { e.tries++; later(function () { if (reg.get(e.cv) === e && !e.drawn) redraw(e); }, 80); } // not laid out yet
      return ok;
    } catch (err) { return false; }
  }
  function unchanged(e, key) { var b = boxOf(e.cv); return e.drawn && e.key === key && e.w === b.w && e.h === b.h; }

  // ---------------------------------------------------------------- the artwork
  function drawArt(e) {
    var p = prep(e.cv); if (!p) { e.drawn = false; return false; }
    e.w = p.w; e.h = p.h;
    if (!bio()) { if (gaveUp) placeholder(p.c, 0, 0, p.w, p.h); else { p.c.fillStyle = PAPER; p.c.fillRect(0, 0, p.w, p.h); ready(); } e.drawn = false; return false; }
    if (e.mode === "live" && !e.still && !e.done) {
      if (!e.sim) e.sim = makeSim();
      if (e.sim) { blit(p, e.sim.cv, e.fit); e.drawn = true; startLoop(); return true; }
      e.done = true; // the engine would not start a run: show the finished frame instead
    }
    var m = finalFrame();
    if (!m) { placeholder(p.c, 0, 0, p.w, p.h); e.drawn = false; return false; }
    blit(p, m, e.fit); e.drawn = true; return true;
  }
  var loopOn = false, lastStep = 0;
  function nextFrame(fn) { try { if (typeof window.requestAnimationFrame === "function") { window.requestAnimationFrame(fn); return; } } catch (e) { /* fall through */ } later(function () { fn(nowMs()); }, STEP_MS); }
  function startLoop() { if (!loopOn) { loopOn = true; nextFrame(tick); } }
  function tick(now) {
    var t = typeof now === "number" ? now : nowMs(), due = !lastStep || t - lastStep >= STEP_MS - 2 || t < lastStep, active = 0;
    reg.forEach(function (e, cv) {
      if (e.kind !== "art" || !e.sim || e.done) return;
      if (cv.isConnected === false) { drop(cv); return; }
      if (!due) { active++; return; }
      try {
        e.sim.step(DT);
        if (e.sim.st.frame >= FRAMES) { if (!master) master = e.sim.cv; e.sim = null; e.done = true; drawArt(e); return; } // same frame as "final"
        var p = prep(cv); if (p) { e.w = p.w; e.h = p.h; blit(p, e.sim.cv, e.fit); }
        active++;
      } catch (err) { e.sim = null; e.done = true; try { drawArt(e); } catch (err2) { /* leave the last frame */ } }
    });
    if (due) lastStep = t;
    if (active) nextFrame(tick); else { loopOn = false; lastStep = 0; }
  }
  function mount(cv, opts) {
    try {
      if (!cv || typeof cv.getContext !== "function") return false;
      opts = opts || {};
      var still = !!opts.still, mode = opts.mode === "live" ? "live" : "final", fit = opts.fit === "cover" ? "cover" : "contain";
      sweep(cv);
      var e = enter(cv, "art"), key = mode + "|" + (still ? "still" : "moving") + "|" + fit + "|" + (bio() ? "engine" : gaveUp ? "none" : "waiting");
      if (unchanged(e, key)) return true; // idempotent: nothing to do until the box, the options or the engine change
      if (e.mode !== mode || e.still !== still) { e.sim = null; e.done = false; } // final -> live starts a run; live -> still stops on the finished frame
      e.mode = mode; e.still = still; e.fit = fit; e.key = key; e.tries = 0;
      return redraw(e);
    } catch (err) { return false; }
  }
  function unmount(cv) { try { if (cv) drop(cv); } catch (err) { /* nothing to undo */ } }
  function progress(cv) {
    try { var e = reg.get(cv); if (!e || e.kind !== "art") return 0; if (e.mode !== "live" || e.still || e.done) return e.drawn ? 1 : 0; return e.sim ? Math.min(1, e.sim.st.frame / FRAMES) : 0; } catch (err) { return 0; }
  }

  // ---------------------------------------------------------------- the proof sheet (3:4, 300 x 400 mm)
  var SHEET_W_MM = 300, SHEET_H_MM = 400, SAFE_MM = 5;
  function num(v, d) { return typeof v === "number" && isFinite(v) ? v : d; }
  function normCrop(crop) { crop = crop || {}; return { x: Math.max(-1, Math.min(1, num(crop.x, 0))), y: Math.max(-1, Math.min(1, num(crop.y, 0))), scale: Math.max(0.25, Math.min(4, num(crop.scale, 1))) }; }
  // crop.x / crop.y move the piece by a fraction of the sheet width / height (0 = centred, + = right / down); scale 1 = the piece fills the sheet to the trim
  function placement(crop) {
    var k = normCrop(crop), wMm = SHEET_W_MM * k.scale, hMm = SHEET_H_MM * k.scale;
    var left = (SHEET_W_MM - wMm) / 2 + k.x * SHEET_W_MM, top = (SHEET_H_MM - hMm) / 2 + k.y * SHEET_H_MM;
    var covers = left <= 0.5 && top <= 0.5 && left + wMm >= SHEET_W_MM - 0.5 && top + hMm >= SHEET_H_MM - 0.5;
    var r = Math.round, info = { x: k.x, y: k.y, scale: k.scale, widthMm: r(wMm), heightMm: r(hMm), leftMm: r(left), topMm: r(top), coversTrim: covers };
    info.text = "Artwork " + info.widthMm + " × " + info.heightMm + " mm · left edge " + info.leftMm + " mm · top edge " + info.topMm + " mm from the trim · " + (covers ? "fills the sheet" : "paper shows inside the trim");
    return info;
  }
  function drawProof(e) {
    var p = prep(e.cv); if (!p) { e.drawn = false; return false; }
    var c = p.c, w = p.w, h = p.h, k = e.crop;
    e.w = w; e.h = h;
    c.fillStyle = TABLE; c.fillRect(0, 0, w, h);
    var pad = Math.max(10, Math.min(28, Math.round(Math.min(w, h) * 0.06))), top = pad + (e.showTrim ? 10 : 0);
    var availW = Math.max(8, w - 2 * pad), availH = Math.max(8, h - top - pad);
    var sw = Math.round(Math.min(availW, availH * 3 / 4)), sh = Math.round(sw * 4 / 3);
    var sx = Math.round((w - sw) / 2), sy = Math.round(top + (availH - sh) / 2);
    var pw = sw * k.scale, ph = sh * k.scale, px = sx + (sw - pw) / 2 + k.x * sw, py = sy + (sh - ph) / 2 + k.y * sh;
    var img = bio() ? finalFrame() : null;
    c.fillStyle = PAPER; c.fillRect(sx, sy, sw, sh);
    if (img) {
      c.imageSmoothingEnabled = true; c.imageSmoothingQuality = "high";
      c.save(); c.globalAlpha = 0.2; c.drawImage(img, px, py, pw, ph); c.restore();                    // what falls outside the trim, shown faint
      c.save(); c.beginPath(); c.rect(sx, sy, sw, sh); c.clip(); c.fillStyle = PAPER; c.fillRect(sx, sy, sw, sh); c.drawImage(img, px, py, pw, ph); c.restore();
    } else {
      c.save(); c.beginPath(); c.rect(sx, sy, sw, sh); c.clip();
      if (bio() || gaveUp) placeholder(c, px, py, pw, ph); else ready();
      c.restore();
    }
    if (e.showSafe) {
      var inset = sw * SAFE_MM / SHEET_W_MM, ax = Math.round(sx + inset) + 0.5, ay = Math.round(sy + inset) + 0.5, aw = Math.round(sw - 2 * inset) - 1, ah = Math.round(sh - 2 * inset) - 1;
      c.strokeStyle = "rgba(250,250,247,0.85)"; c.lineWidth = 3; c.strokeRect(ax, ay, aw, ah);            // paper underlay so the dashes read on any colour
      c.strokeStyle = INK; c.lineWidth = 1; dash(c, [5, 4]); c.strokeRect(ax, ay, aw, ah); dash(c, []);
      if (sw >= 120) { c.fillStyle = PAPER; c.fillRect(ax + 5, ay + 5, 72, 16); monoText(c, "safe area", ax + 10, ay + 13.5, 10, INK); }
    }
    if (e.showTrim) {
      c.strokeStyle = INK; c.lineWidth = 1; dash(c, []); c.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
      monoText(c, "trim", sx, sy - 8, 10, INK);
    }
    e.drawn = !!img; // without the image the sheet is drawn, and it is drawn again when the engine arrives
    return true;
  }
  function proof(cv, opts) {
    try {
      if (!cv || typeof cv.getContext !== "function") return null;
      opts = opts || {};
      var k = normCrop(opts.crop), showTrim = opts.showTrim !== false, showSafe = opts.showSafe !== false, info = placement(k);
      sweep(cv);
      var e = enter(cv, "proof"), key = [k.x, k.y, k.scale, showTrim, showSafe, bio() ? "engine" : gaveUp ? "none" : "waiting"].join("|");
      if (unchanged(e, key)) return info;
      e.crop = k; e.showTrim = showTrim; e.showSafe = showSafe; e.key = key; e.tries = 0;
      redraw(e);
      return info;
    } catch (err) { return null; }
  }

  // ---------------------------------------------------------------- the window trace (unitless ink line, no axis numbers)
  function drawTrace(e) {
    var p = prep(e.cv); if (!p) { e.drawn = false; return false; }
    var c = p.c, w = p.w, h = p.h, rec = TRACES[e.index], s = samplesFor(e.index), n = s.length;
    e.w = w; e.h = h;
    c.fillStyle = PAPER; c.fillRect(0, 0, w, h);
    var padX = 8, padY = Math.min(10, Math.max(4, h * 0.12)), x0 = padX, x1 = Math.max(padX + 1, w - padX), base = Math.round(h - padY) + 0.5, span = Math.max(1, base - padY - 2);
    function X(u) { return x0 + u * (x1 - x0); }
    function inGap(u) { for (var g = 0; g < rec.gaps.length; g++) if (u >= rec.gaps[g][0] && u <= rec.gaps[g][1]) return true; return false; }
    function line(colour, width) {
      c.strokeStyle = colour; c.lineWidth = width; c.lineJoin = "round"; c.lineCap = "round"; c.beginPath();
      var pen = false;
      for (var i = 0; i < n; i++) { var u = n > 1 ? i / (n - 1) : 0; if (inGap(u)) { pen = false; continue; } var x = X(u), y = base - 2 - s[i] * span; if (pen) c.lineTo(x, y); else { c.moveTo(x, y); pen = true; } }
      c.stroke();
    }
    c.strokeStyle = RULE; c.lineWidth = 1; dash(c, []); c.beginPath(); c.moveTo(x0, base); c.lineTo(x1, base); c.stroke();       // baseline, no numbers
    c.strokeStyle = DASH; dash(c, [3, 3]);
    rec.gaps.forEach(function (g) { c.beginPath(); c.moveTo(X(g[0]), base); c.lineTo(X(g[1]), base); c.stroke(); });              // stretches with no samples
    dash(c, []);
    var trimmed = e.from > 0 || e.to < 1;
    if (trimmed) {
      line(DASH, 1.25);                                                                                                          // outside the selection
      c.save(); c.beginPath(); c.rect(X(e.from), 0, X(e.to) - X(e.from), h); c.clip(); line(INK, 1.5); c.restore();
      c.strokeStyle = INK; c.lineWidth = 1; [e.from, e.to].forEach(function (u) { var x = Math.round(X(u)) + 0.5; c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); });
    } else line(INK, 1.5);
    if (typeof rec.mark === "number") { var mx = Math.round(X(rec.mark)) + 0.5; c.strokeStyle = INK; c.lineWidth = 1; dash(c, [2, 3]); c.beginPath(); c.moveTo(mx, padY); c.lineTo(mx, base); c.stroke(); dash(c, []); } // zone change
    e.drawn = true; return true;
  }
  function trace(cv, windowIndex, opts) {
    try {
      if (!cv || typeof cv.getContext !== "function") return false;
      opts = opts || {};
      var i = Math.round(num(typeof windowIndex === "string" ? parseFloat(windowIndex) : windowIndex, 0));
      if (!(i >= 0 && i < WINDOWS.length)) i = 0;
      var from = Math.max(0, Math.min(1, num(opts.from, 0))), to = Math.max(0, Math.min(1, num(opts.to, 1)));
      if (to < from) { var t = from; from = to; to = t; }
      sweep(cv);
      var e = enter(cv, "trace"), key = i + "|" + from + "|" + to;
      if (unchanged(e, key)) return true;
      e.index = i; e.from = from; e.to = to; e.key = key; e.tries = 0;
      return redraw(e);
    } catch (err) { return false; }
  }

  // ---------------------------------------------------------------- one call for a whole page (optional helper)
  // mounts every canvas[data-rel-art] under root: "final" | "live" | "proof" | "trace" (+ data-rel-window="<index>")
  function mountAll(root, opts) {
    var n = 0;
    try {
      if (!root || typeof root.querySelectorAll !== "function") return 0;
      opts = opts || {};
      var list = root.querySelectorAll("canvas[data-rel-art]");
      for (var i = 0; i < list.length; i++) {
        var cv = list[i], kind = cv.getAttribute("data-rel-art");
        if (kind === "proof") proof(cv, { crop: opts.crop, showTrim: opts.showTrim, showSafe: opts.showSafe });
        else if (kind === "trace") trace(cv, parseInt(cv.getAttribute("data-rel-window") || "0", 10) || 0, { from: opts.from, to: opts.to });
        else mount(cv, { mode: kind === "live" ? "live" : "final", still: !!opts.still, fit: opts.fit });
        n++;
      }
    } catch (err) { /* a page never breaks on the artwork */ }
    return n;
  }

  var api = {
    version: VERSION,
    PIECE: PIECE, PRINT: PRINT, DESCRIPTION: PIECE.description,
    SERIES: SERIES, RECIPE: Object.freeze({ kind: "flow", seed: SERIES.seed, pinnedSeed: PINNED_SEED, salt: SALT, width: MASTER_W, height: MASTER_H, frames: FRAMES, reveal: REVEAL, aspect: "3:4" }),
    windows: WINDOWS,
    mount: mount, unmount: unmount, progress: progress,
    proof: proof, placement: placement,
    trace: trace,
    ready: ready, mountAll: mountAll
  };
  window.GARelease = api;
  try { if (typeof window.addEventListener === "function") window.addEventListener("resize", function () { reg.forEach(function (e) { var b = boxOf(e.cv); if (b.w !== e.w || b.h !== e.h) redraw(e); }); }); } catch (e) { /* no window events here */ }
})();
