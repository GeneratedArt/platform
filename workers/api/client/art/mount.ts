/**
 * Shared mounting helpers for the art engines.
 *
 * `prefersStill()` honours prefers-reduced-motion and a `?motion=still|live`
 * override (useful for review and screenshots).
 * `mountMoments()` mounts every `canvas[data-moment]` under a root lazily: a
 * card starts rendering the first time it comes near the viewport, so six
 * living pieces don't all spin up at page load.
 */
import { Moments } from "./moments";

export { prefersStill } from "./still";

export function mountMoments(root: ParentNode, still: boolean): void {
  Moments.setMotion(still ? "still" : "live");
  const canvases = Array.from(root.querySelectorAll<HTMLCanvasElement>("canvas[data-moment]"));
  const go = (cv: HTMLCanvasElement) => Moments.mount(cv, cv.dataset.moment, { still });
  if (!("IntersectionObserver" in window)) { canvases.forEach(go); return; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      go(e.target as HTMLCanvasElement);
    });
  }, { rootMargin: "300px 0px" });
  canvases.forEach((cv) => io.observe(cv));
}
