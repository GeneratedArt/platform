/**
 * Long engine work in short tasks (REL-603 #96). A frame 20 s into the drawing is 600 engine
 * steps, 1.5 s on a laptop and several on a phone; in one task the page cannot answer a key or
 * a tap for that long. The steps and their order are the same, so the pixels are too.
 */
const SLICE_MS = 32;

/** End this task; carry on in the next one. */
export const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Take `total` steps from `from`, a few per task: `run(to)` must advance to step `to` and finish
 * its drawing (a canvas may put rasterising off until it is read). Resolves false if `current()`
 * turned false first.
 */
export function inSlices(from: number, total: number, run: (to: number) => void, current: () => boolean = () => true): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let at = from, per = 4;
    const tick = () => {
      try {
        if (!current()) return resolve(false);
        const to = Math.min(total, at + per), t0 = performance.now();
        run(to);
        const took = Math.max(1, performance.now() - t0);
        per = Math.max(1, Math.min(per * 4, Math.round(((to - at) * SLICE_MS) / took)));
        at = to;
      } catch (e) { return reject(e); }
      if (at >= total) resolve(true); else setTimeout(tick, 0);
    };
    setTimeout(tick, 0);
  });
}
