/**
 * /moments/ — the six moments, and a detail view selected by ?m=1..6.
 */
import { Moments } from "./art/moments";
import { mountMoments, prefersStill } from "./art/mount";

const root = document.querySelector<HTMLElement>("[data-ga-moments]");
if (root) {
  const still = prefersStill();
  root.querySelectorAll<HTMLElement>("[data-moment-seed]").forEach((el) => {
    const sig = (Moments.SIG as Record<string, { seed: number }>)[el.dataset.momentSeed!];
    if (sig) el.textContent = Moments.hex(sig.seed);
  });
  const n = new URLSearchParams(location.search).get("m");
  const detail = n ? root.querySelector<HTMLElement>(`[data-detail="${CSS.escape(n)}"]`) : null;
  if (detail) {
    detail.hidden = false;
    document.title = (detail.querySelector("h1")?.textContent || "Moment") + " — GeneratedArt";
    // The other details stay hidden; drop their canvases so nothing renders unseen.
    root.querySelectorAll<HTMLElement>("[data-detail]").forEach((d) => { if (d !== detail) d.remove(); });
  } else {
    root.querySelectorAll<HTMLElement>("[data-detail]").forEach((d) => d.remove());
  }
  mountMoments(root, still);
}
