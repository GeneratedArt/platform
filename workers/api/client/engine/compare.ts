/**
 * Image comparison used by the engine tests, the REL-005 (#29) spike and
 * the REL-307 (#53) master check. Not part of the frozen v1 engine.
 *
 * diff_ratio: share of pixels whose largest channel difference exceeds
 * `channel` (default 16 of 255), on images box-downscaled to a common size.
 */
export interface Rgba { width: number; height: number; data: Uint8ClampedArray | Uint8Array }

/** Box (area-average) downscale by an integer or fractional factor. */
export function boxDownscale(src: Rgba, width: number, height: number): Rgba {
  const out = new Uint8ClampedArray(width * height * 4);
  const sx = src.width / width, sy = src.height / height;
  const acc = new Float64Array(4);
  for (let y = 0; y < height; y++) {
    const y0 = y * sy, y1 = y0 + sy;
    for (let x = 0; x < width; x++) {
      const x0 = x * sx, x1 = x0 + sx;
      acc.fill(0);
      let wsum = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
        const wy = Math.min(y1, yy + 1) - Math.max(y0, yy);
        if (wy <= 0) continue;
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
          const wx = Math.min(x1, xx + 1) - Math.max(x0, xx);
          if (wx <= 0) continue;
          const w = wx * wy, i = (yy * src.width + xx) * 4;
          acc[0] += src.data[i] * w; acc[1] += src.data[i + 1] * w; acc[2] += src.data[i + 2] * w; acc[3] += src.data[i + 3] * w;
          wsum += w;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = acc[0] / wsum; out[o + 1] = acc[1] / wsum; out[o + 2] = acc[2] / wsum; out[o + 3] = acc[3] / wsum;
    }
  }
  return { width, height, data: out };
}

export interface DiffMetrics { max_diff: number; mean_diff: number; diff_ratio: number; pixels: number }

export function diffMetrics(a: Rgba, b: Rgba, channel = 16): DiffMetrics {
  if (a.width !== b.width || a.height !== b.height) throw new RangeError("size mismatch");
  let max = 0, sum = 0, over = 0;
  const n = a.width * a.height;
  for (let p = 0; p < n; p++) {
    let m = 0;
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(a.data[p * 4 + k] - b.data[p * 4 + k]);
      sum += d;
      if (d > m) m = d;
    }
    if (m > max) max = m;
    if (m > channel) over++;
  }
  return { max_diff: max, mean_diff: sum / (n * 3), diff_ratio: over / n, pixels: n };
}
