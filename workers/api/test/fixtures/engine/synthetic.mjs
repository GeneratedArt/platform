// Seeded synthetic recipes for the engine and the REL-005 (#29) render spike.
// SYNTHETIC: no recorded data. 600 unitless points in [0, 1], 16-bit quantised,
// the same shape as normalise() output (make.ts:82-91).

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A smooth random walk with a couple of seeded peaks, like a heart-rate night. */
export function syntheticValues(seed, n = 600) {
  const r = mulberry32(seed);
  const peaks = [0, 1, 2].map(() => ({ at: r(), w: 0.02 + r() * 0.06, h: 0.3 + r() * 0.5 }));
  const out = [];
  let v = 0.4 + r() * 0.2;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    let target = 0.35 + 0.15 * Math.sin(t * Math.PI * 2 * (1 + r() * 0.02) + seed);
    for (const p of peaks) target += p.h * Math.exp(-((t - p.at) ** 2) / (2 * p.w * p.w));
    v += (target - v) * 0.08 + (r() - 0.5) * 0.04;
    out.push(v);
  }
  return out;
}

export function syntheticRecipe(seed, n = 600) {
  const v = syntheticValues(seed, n);
  let lo = Infinity, hi = -Infinity;
  for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; }
  return { v: 1, points: v.map((x) => Math.round(((x - lo) / (hi - lo)) * 65535) / 65535) };
}
