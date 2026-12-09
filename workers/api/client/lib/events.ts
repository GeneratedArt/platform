// track(event, props): the three browser-side product events (REL-604a #41).
// Sends no cookies (credentials: "omit"), survives page unload (keepalive),
// and fails silently: analytics never breaks a page. The server accepts only
// closed property values (src/analytics/events.ts); anything else is a 400.

import { resolveApiBase } from "./apiBase";

export type BrowserEvent =
  | { event: "entry_path_chosen"; props: { path: "connect" | "import" | "sample" } }
  | { event: "window_selected"; props: { source_class: "connect" | "import" | "sample"; coverage_band: "full" | "most" | "partial" | "sparse" } }
  | { event: "render_completed"; props: { style: "flow" | "pigment" | "diffuse" | "light" | "geo" | "type" } };

export function track<E extends BrowserEvent>(event: E["event"], props: E["props"], apiBase: string = resolveApiBase()): void {
  try {
    void fetch(`${apiBase}/v1/events`, {
      method: "POST",
      credentials: "omit",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, props }),
    }).catch(() => undefined);
  } catch {
    // never throw into the page
  }
}
