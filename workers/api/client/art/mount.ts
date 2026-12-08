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

export function prefersStill(): boolean {
  const q = new URLSearchParams(location.search).get("motion");
  if (q === "still") return true;
  if (q === "live") return false;
  return !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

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
