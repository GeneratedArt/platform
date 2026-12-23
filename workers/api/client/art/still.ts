/**
 * Reduced motion for every artwork: prefers-reduced-motion, with a `?motion=still|live` override
 * (review and screenshots). On its own so a page can ask without loading the moment renderers.
 */
export function prefersStill(): boolean {
  const q = new URLSearchParams(location.search).get("motion");
  if (q === "still") return true;
  if (q === "live") return false;
  return !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
