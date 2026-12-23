// checkRateLimit counts in fixed windows of the wall clock, so a burst that
// crosses a window edge is split over two buckets and is not refused (#245).
// A test that expects a refusal pins the clock inside one window.
import { mock } from "node:test";

/**
 * Runs `f` with Date.now() held 17 s into the current minute: no edge of a 5,
 * 30 or 60 s window is near, and the clock moves by less than a minute.
 */
export async function insideWindow(f) {
  const at = Math.floor(Date.now() / 60_000) * 60_000 + 17_000;
  const m = mock.method(Date, "now", () => at);
  try {
    return await f();
  } finally {
    m.mock.restore();
  }
}
