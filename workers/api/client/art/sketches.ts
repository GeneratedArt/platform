// @ts-nocheck — canvas engine ported verbatim from the design prototype;
// the drawing maths is kept byte-for-byte so renders match the design.
// Seeded deterministic sketches used for live art on maker surfaces.
/* GeneratedArt — live sketch engine.
   Deterministic, seeded generative renderers drawn to real <canvas>.
   Every artwork on the platform renders here; nothing is a static thumbnail. */
  var PALETTES = {
    ink:   { bg: "#FAFAF7", fg: "#0A0A0A", alt: "rgba(10,10,10,0.45)", hot: "#E63946" },
    dusk:  { bg: "#F3F3F0", fg: "#1B2A4A", alt: "rgba(27,42,74,0.40)", hot: "#E63946" },
    sand:  { bg: "#FAF7F0", fg: "#6B5433", alt: "rgba(107,84,51,0.38)", hot: "#B4562F" },
    ember: { bg: "#0A0A0A", fg: "#FAFAF7", alt: "rgba(250,250,247,0.38)", hot: "#E63946" },
    slate: { bg: "#EFEFEC", fg: "#2E3338", alt: "rgba(46,51,56,0.35)", hot: "#E63946" }
  };

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash2(x, y, s) {
    var n = Math.sin(x * 127.1 + y * 311.7 + s * 0.017) * 43758.5453;
    return n - Math.floor(n);
  }
  function noise(x, y, s) {
    var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s);
    var c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  /* ---- sketches ---------------------------------------------------- */
  /* Each gets (ctx, w, h, st). Accumulating sketches never clear. */

  var SK = {};

  SK.drift = {
    accumulate: true,
    init: function (st, w, h) {
      var rnd = mulberry32(st.seed);
      var n = Math.round(90 + st.p.density * 420);
      st.pts = [];
      for (var i = 0; i < n; i++) st.pts.push({ x: rnd() * w, y: rnd() * h, a: rnd() });
      st.life = 0;
    },
    frame: function (ctx, w, h, st) {
      var pal = st.pal, p = st.p, s = st.seed;
      var scale = 0.0022 + p.warp * 0.006;
      ctx.lineWidth = 0.35 + p.weight * 1.6;
      for (var k = 0; k < 3; k++) {
        for (var i = 0; i < st.pts.length; i++) {
          var pt = st.pts[i];
          var ang = noise(pt.x * scale, pt.y * scale, s) * Math.PI * 2 * (1 + p.symmetry * 0.25);
          var nx = pt.x + Math.cos(ang) * 2.2, ny = pt.y + Math.sin(ang) * 2.2;
          ctx.strokeStyle = pt.a < 0.06 ? pal.hot : (pt.a < 0.4 ? pal.alt : pal.fg);
          ctx.globalAlpha = 0.5;
          ctx.beginPath(); ctx.moveTo(pt.x, pt.y); ctx.lineTo(nx, ny); ctx.stroke();
          pt.x = nx; pt.y = ny;
          if (nx < -4 || ny < -4 || nx > w + 4 || ny > h + 4) {
            var r = mulberry32(st.seed + i * 7 + st.life);
            pt.x = r() * w; pt.y = r() * h;
          }
        }
      }
      ctx.globalAlpha = 1;
      st.life++;
      if (st.life > 900) { st.reset = true; }
    }
  };

  SK.moire = {
    frame: function (ctx, w, h, st) {
      var pal = st.pal, p = st.p, t = st.t;
      ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
      var cx = w / 2, cy = h / 2, R = Math.max(w, h) * 0.72;
      var gap = 3 + (1 - p.density) * 9;
      var off = (10 + p.warp * 90);
      var sets = 2 + Math.round(p.symmetry);
      ctx.lineWidth = 0.5 + p.weight * 1.2;
      for (var s = 0; s < sets; s++) {
        var a = t * 0.00013 * (s + 1) + s * 2.1;
        var ox = cx + Math.cos(a) * off, oy = cy + Math.sin(a * 1.3) * off;
        ctx.strokeStyle = s === sets - 1 ? pal.hot : (s % 2 ? pal.alt : pal.fg);
        ctx.globalAlpha = s === sets - 1 ? 0.55 : 0.7;
        for (var r = gap; r < R; r += gap) {
          ctx.beginPath(); ctx.arc(ox, oy, r, 0, Math.PI * 2); ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }
  };

  SK.strata = {
    frame: function (ctx, w, h, st) {
      var pal = st.pal, p = st.p, t = st.t * 0.00004;
      ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
      var bands = Math.round(8 + p.density * 44);
      var step = h / bands;
      for (var b = 0; b < bands; b++) {
        var y0 = b * step;
        ctx.beginPath(); ctx.moveTo(0, y0);
        for (var x = 0; x <= w; x += 6) {
          var n = noise(x * 0.004 * (1 + p.warp * 2), b * 0.35 + t, st.seed);
          ctx.lineTo(x, y0 + (n - 0.5) * step * (1.2 + p.warp * 6));
        }
        ctx.lineTo(w, y0 + step); ctx.lineTo(0, y0 + step); ctx.closePath();
        var shade = b / bands;
        ctx.fillStyle = b % 11 === 3 ? pal.hot : pal.fg;
        ctx.globalAlpha = b % 11 === 3 ? 0.85 : 0.06 + shade * 0.5 * (0.4 + p.weight);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  };

  SK.lattice = {
    frame: function (ctx, w, h, st) {
      var pal = st.pal, p = st.p, t = st.t * 0.0002;
      ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
      var cell = Math.max(9, 40 - p.density * 30);
      var len = cell * (0.42 + p.weight * 0.5);
      ctx.lineWidth = 0.6 + p.weight * 1.8;
      ctx.lineCap = "square";
      for (var y = cell / 2; y < h; y += cell) {
        for (var x = cell / 2; x < w; x += cell) {
          var n = noise(x * 0.006 * (1 + p.warp * 3), y * 0.006 * (1 + p.warp * 3), st.seed);
          var a = n * Math.PI * (1 + p.symmetry) + t;
          var hot = noise(x * 0.02, y * 0.02, st.seed + 9) > 0.86;
          ctx.strokeStyle = hot ? pal.hot : pal.fg;
          ctx.globalAlpha = hot ? 0.95 : 0.25 + n * 0.6;
          ctx.beginPath();
          ctx.moveTo(x - Math.cos(a) * len / 2, y - Math.sin(a) * len / 2);
          ctx.lineTo(x + Math.cos(a) * len / 2, y + Math.sin(a) * len / 2);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }
  };

  SK.bloom = {
    accumulate: true,
    init: function (st) { st.circles = []; st.tries = 0; },
    frame: function (ctx, w, h, st) {
      var pal = st.pal, p = st.p;
      var rnd = st.rnd, max = 60 + p.density * 340;
      for (var attempt = 0; attempt < 18 && st.circles.length < max; attempt++) {
        st.tries++;
        var x = rnd() * w, y = rnd() * h;
        var r = 2 + rnd() * (6 + p.warp * 60);
        var ok = true;
        for (var i = 0; i < st.circles.length; i++) {
          var c = st.circles[i];
          var d = Math.hypot(c.x - x, c.y - y);
          if (d < c.r + r + 2) { ok = false; break; }
        }
        if (!ok) continue;
        st.circles.push({ x: x, y: y, r: r });
        var hot = rnd() < 0.05;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
        if (hot) { ctx.fillStyle = pal.hot; ctx.fill(); }
        else {
          ctx.strokeStyle = pal.fg; ctx.globalAlpha = 0.25 + p.weight * 0.6;
          ctx.lineWidth = 0.6 + p.weight * 1.4; ctx.stroke(); ctx.globalAlpha = 1;
        }
      }
      if (st.tries > 12000) st.reset = true;
    }
  };

  SK.fold = {
    frame: function (ctx, w, h, st) {
      var pal = st.pal, p = st.p, t = st.t * 0.0003;
      ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
      var lines = Math.round(6 + p.density * 40);
      ctx.lineWidth = 0.6 + p.weight * 1.6;
      for (var l = 0; l < lines; l++) {
        var fy = h * (l + 0.5) / lines;
        ctx.beginPath();
        for (var x = 0; x <= w; x += 4) {
          var amp = (30 + p.warp * 140) * Math.sin(l * 0.6 + t);
          var y = fy + Math.sin(x * 0.012 * (1 + p.symmetry * 0.4) + l * 0.5 + t) * amp * 0.25
                + (noise(x * 0.01, l * 0.7, st.seed) - 0.5) * 26 * (0.3 + p.warp);
          x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        }
        ctx.strokeStyle = l === Math.floor(lines * 0.38) ? pal.hot : pal.fg;
        ctx.globalAlpha = l === Math.floor(lines * 0.38) ? 0.9 : 0.18 + (l / lines) * 0.55;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  };

  SK.census = {
    frame: function (ctx, w, h, st) {
      var pal = st.pal, p = st.p, t = st.t * 0.00008;
      ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h);
      var n = Math.round(600 + p.density * 5200);
      var rnd = mulberry32(st.seed);
      for (var i = 0; i < n; i++) {
        var x = rnd() * w, y = rnd() * h;
        var d = noise(x * 0.003 * (1 + p.warp * 4) + t, y * 0.003, st.seed);
        if (d < 0.42) continue;
        ctx.fillStyle = d > 0.83 ? pal.hot : pal.fg;
        ctx.globalAlpha = d > 0.83 ? 0.9 : (d - 0.42) * 1.3;
        var s = 0.6 + p.weight * 2.2;
        ctx.fillRect(x, y, s, s);
      }
      ctx.globalAlpha = 1;
    }
  };

  /* ---- runtime ------------------------------------------------------ */

  var reg = new Map();
  var motion = "live";
  var running = false;

  function sizeCanvas(cv, st) {
    var r = cv.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, st.hero ? 2 : 1.4);
    var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== w || cv.height !== h) {
      cv.width = w; cv.height = h; st.w = w; st.h = h; st.reset = true;
    }
  }

  function resetCanvas(cv, st) {
    var ctx = cv.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = st.pal.bg;
    ctx.fillRect(0, 0, cv.width, cv.height);
    st.rnd = mulberry32(st.seed);
    st.t0 = performance.now();
    st.life = 0;
    if (st.def.init) st.def.init(st, cv.width, cv.height);
    st.reset = false;
    st.dirty = true;
  }

  function loop(now) {
    reg.forEach(function (st, cv) {
      if (!cv.isConnected) { reg.delete(cv); return; }
      if (!st.visible) return;
      sizeCanvas(cv, st);
      if (st.reset) resetCanvas(cv, st);
      var fps = motion === "still" ? 0 : (motion === "reduced" ? Math.min(st.fps, 8) : st.fps);
      if (fps === 0 && !st.dirty) return;
      if (fps > 0 && now - st.last < 1000 / fps) return;
      st.last = now;
      st.t = now - st.t0;
      var ctx = cv.getContext("2d");
      if (!st.def.accumulate) { /* frame sketches clear themselves */ }
      try { st.def.frame(ctx, cv.width, cv.height, st); } catch (e) { /* keep the loop alive */ }
      st.dirty = false;
    });
    requestAnimationFrame(loop);
  }

  var io = typeof IntersectionObserver !== "undefined"
    ? new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          var st = reg.get(e.target);
          if (st) st.visible = e.isIntersecting;
        });
      }, { rootMargin: "120px" })
    : null;

  function mount(cv, opts) {
    opts = opts || {};
    var name = opts.sketch || cv.getAttribute("data-sketch") || "drift";
    var def = SK[name] || SK.drift;
    var seed = parseInt(opts.seed != null ? opts.seed : (cv.getAttribute("data-seed") || "1"), 10);
    var palName = opts.palette || cv.getAttribute("data-palette") || "ink";
    var pal = PALETTES[palName] || PALETTES.ink;
    var p = Object.assign({ density: 0.5, warp: 0.4, symmetry: 1, weight: 0.4 }, opts.params || {});
    var prev = reg.get(cv);
    if (prev) {
      var changed = prev.name !== name || prev.seed !== seed || prev.palName !== palName ||
        JSON.stringify(prev.p) !== JSON.stringify(p);
      prev.name = name; prev.def = def; prev.seed = seed; prev.palName = palName;
      prev.pal = pal; prev.p = p;
      if (changed) prev.reset = true;
      return;
    }
    var st = {
      name: name, def: def, seed: seed, pal: pal, palName: palName, p: p,
      fps: parseFloat(cv.getAttribute("data-fps") || (opts.fps || 30)),
      hero: cv.hasAttribute("data-hero"),
      visible: true, reset: true, last: 0, t: 0, t0: performance.now(), dirty: true
    };
    reg.set(cv, st);
    if (io) io.observe(cv);
    if (!running) { running = true; requestAnimationFrame(loop); }
  }

  function reseed(cv, seed) {
    var st = reg.get(cv);
    if (st) { st.seed = seed; st.reset = true; }
  }

  function setMotion(m) {
    motion = m;
    reg.forEach(function (st) { st.dirty = true; });
  }

  function setFps(cv, fps) {
    var st = reg.get(cv);
    if (st) { st.fps = fps; st.dirty = true; }
  }

  function snapshot(cv) {
    try { return cv.toDataURL("image/png"); } catch (e) { return null; }
  }

  export const GASketches = {
    mount: mount, reseed: reseed, setMotion: setMotion, setFps: setFps, snapshot: snapshot,
    palettes: PALETTES, names: Object.keys(SK)
  };
