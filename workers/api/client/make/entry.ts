/**
 * The three ways in on /make/ step 1 (REL-106, #48): Connect a wearable, Import a file, Try an example.
 *
 * Each is a real button with `aria-pressed`; none is pressed when the page opens. They stay in
 * the Tab order (no roving tabindex), so Tab reaches them in order and Enter or Space chooses one.
 * Choosing one shows its panel and moves focus to that panel's heading (REL-602 #38 pattern).
 * The only event is `entry_path_chosen { path }` (REL-604a #41); a failed emit never blocks.
 */
import { focusHeading } from "../lib/a11y";
import { track } from "../lib/events";
import { PATHS, toDraftPath, type Path } from "./state";

/** A panel's own heading: the shell's, the import panel's (REL-208) or the connect panel's (REL-205). */
// The consent panel (REL-302, S08) may come first in the import panel; its heading counts.
const HEADING = "[data-panel-heading], [data-import-heading], [data-connect-heading], [data-picker-heading], [data-make-consent-host] h2[tabindex]";

export interface EntryOptions {
  onChoose: (path: Path) => void;
  /** Override for tests; defaults to the REL-604a emitter. */
  emit?: (path: Path) => void;
}

export interface Entry {
  /** Reflect a path chosen elsewhere (restore, "Use your own data") without emitting. */
  set(path: Path | null): void;
  /** Focus a card, e.g. after a panel's "Import a file instead". */
  focusCard(path: Path): void;
  panel(path: Path): HTMLElement | null;
}

export function mountEntry(root: HTMLElement, opts: EntryOptions): Entry {
  const cards = new Map<Path, HTMLButtonElement>();
  const panels = new Map<Path, HTMLElement>();
  for (const p of PATHS) {
    const card = root.querySelector<HTMLButtonElement>(`button[data-path="${p}"]`);
    const panel = root.querySelector<HTMLElement>(`[data-path-panel="${p}"]`);
    if (card) cards.set(p, card);
    if (panel) panels.set(p, panel);
  }
  const emit = opts.emit ?? ((p: Path) => track("entry_path_chosen", { path: toDraftPath(p) }));

  const set = (path: Path | null) => {
    for (const [p, b] of cards) b.setAttribute("aria-pressed", String(p === path));
    for (const [p, el] of panels) el.hidden = p !== path;
  };
  set(null);

  for (const [p, b] of cards) {
    b.addEventListener("click", () => {
      const already = b.getAttribute("aria-pressed") === "true";
      set(p);
      if (!already) {
        try { emit(p); } catch { /* analytics never blocks the flow */ }
        opts.onChoose(p);
      }
      focusWhenShown(panels.get(p));
    });
  }

  /** Focus the panel's heading; a panel that mounts asynchronously (after the consent check) is waited for, briefly. */
  function focusWhenShown(panel: HTMLElement | undefined) {
    if (!panel) return;
    const now = panel.querySelector<HTMLElement>(HEADING);
    if (now) { focusHeading(now); return; }
    const mo = new MutationObserver(() => {
      const h = panel.querySelector<HTMLElement>(HEADING);
      if (!h) return;
      mo.disconnect(); clearTimeout(stop);
      if (!panel.hidden) focusHeading(h);
    });
    const stop = setTimeout(() => mo.disconnect(), 10_000);
    mo.observe(panel, { childList: true, subtree: true });
  }

  return {
    set,
    focusCard: (p) => cards.get(p)?.focus(),
    panel: (p) => panels.get(p) ?? null,
  };
}
