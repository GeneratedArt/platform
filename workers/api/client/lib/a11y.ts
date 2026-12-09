/**
 * Shared accessibility helpers (REL-602, #38). Small, dependency-free and
 * used by every consumer page: the window picker, the style picker, the
 * render step, the library and the order pages.
 *
 *   announce(text, kind)        write to the layout's #ga-status / #ga-alert
 *   focusHeading(el)            move focus to a heading without scrolling past it
 *   preserveFocus(container, f) re-render without losing the focused control
 *   rovingTabs(tablist, opts)   WAI-ARIA tabs: arrows, Home/End, one tab stop
 *   rovingListbox(lb, opts)     WAI-ARIA listbox: arrows, Home/End, Enter/Space
 */

type Kind = "status" | "alert";

/** Region ids rendered by _layouts/ga.html; created on demand elsewhere. */
function region(kind: Kind): HTMLElement {
  const id = kind === "alert" ? "ga-alert" : "ga-status";
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    el.className = "ga-live";
    el.setAttribute("role", kind);
    el.setAttribute("aria-live", kind === "alert" ? "assertive" : "polite");
    el.setAttribute("aria-atomic", "true");
    document.body.appendChild(el);
  }
  return el;
}

let pending = 0;
/**
 * Say `text` through a live region. The region is cleared first and filled
 * on the next frame so that repeating the same sentence is announced again.
 */
export function announce(text: string, kind: Kind = "status"): void {
  const el = region(kind);
  el.textContent = "";
  const n = ++pending;
  requestAnimationFrame(() => { if (n === pending || kind === "alert") el.textContent = text; });
}

/** The last text written to a region; for tests and for de-duplication. */
export function lastAnnounced(kind: Kind = "status"): string {
  return document.getElementById(kind === "alert" ? "ga-alert" : "ga-status")?.textContent || "";
}

/** Move focus to a heading (made focusable with tabindex=-1 if needed). */
export function focusHeading(el: HTMLElement | null | undefined): void {
  if (!el) return;
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
}

/**
 * Run `render`, which may replace `container`'s children, and put focus back
 * on the element with the same `data-focus-key`. If that element is gone,
 * focus goes to `fallback` (or the nearest heading before the container).
 * Does nothing to focus when focus was not inside the container.
 */
export function preserveFocus(container: HTMLElement, render: () => void, fallback?: HTMLElement | null): void {
  const active = document.activeElement as HTMLElement | null;
  const inside = !!active && container.contains(active);
  const key = inside ? active!.closest<HTMLElement>("[data-focus-key]")?.dataset.focusKey : undefined;
  render();
  if (!inside) return;
  if (key != null) {
    const next = container.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`);
    if (next) { next.focus({ preventScroll: true }); return; }
  }
  focusHeading(fallback || headingBefore(container));
}

function headingBefore(el: HTMLElement): HTMLElement | null {
  let n: Element | null = el;
  while (n) {
    let p: Element | null = n.previousElementSibling;
    while (p) {
      const h = p.matches("h1,h2,h3") ? p : p.querySelector("h1,h2,h3");
      if (h) return h as HTMLElement;
      p = p.previousElementSibling;
    }
    n = n.parentElement;
  }
  return null;
}

const KEYS_PREV = new Set(["ArrowLeft", "ArrowUp"]);
const KEYS_NEXT = new Set(["ArrowRight", "ArrowDown"]);

/**
 * Tabs: Left/Right (and Up/Down) move and select, Home/End jump; only the
 * selected tab is in the Tab order. `onSelect` runs for keyboard and click.
 */
export function rovingTabs(tablist: HTMLElement, opts: { onSelect: (tab: HTMLElement) => void }): { select: (tab: HTMLElement) => void } {
  const tabs = () => Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]')).filter((t) => t.getAttribute("aria-disabled") !== "true");
  const select = (tab: HTMLElement) => {
    for (const t of tablist.querySelectorAll<HTMLElement>('[role="tab"]')) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = t.getAttribute("aria-controls");
      if (panel) { const p = document.getElementById(panel); if (p) p.hidden = !on; }
    }
    opts.onSelect(tab);
  };
  const current = tabs().find((t) => t.getAttribute("aria-selected") === "true") || tabs()[0];
  for (const t of tablist.querySelectorAll<HTMLElement>('[role="tab"]')) t.tabIndex = t === current ? 0 : -1;
  tablist.addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
    if (tab && tablist.contains(tab) && tab.getAttribute("aria-disabled") !== "true") select(tab);
  });
  tablist.addEventListener("keydown", (e) => {
    const list = tabs();
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    let j = -1;
    if (KEYS_PREV.has(e.key)) j = (i - 1 + list.length) % list.length;
    else if (KEYS_NEXT.has(e.key)) j = (i + 1) % list.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = list.length - 1;
    if (j < 0) return;
    e.preventDefault();
    list[j].focus();
    select(list[j]);
  });
  return { select };
}

/**
 * Listbox: one tab stop on the selected (or first) option; Up/Down move,
 * Home/End jump, Enter or Space chooses. Disabled options are skipped by the
 * arrow keys and state their reason in their own text. Options are rendered
 * by the caller (and may be re-rendered); call `sync()` after each render.
 */
export function rovingListbox(listbox: HTMLElement, opts: { onChoose: (opt: HTMLElement) => void; onDisabled?: (opt: HTMLElement) => void }): { sync: () => void } {
  const all = () => Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'));
  const usable = () => all().filter((o) => o.getAttribute("aria-disabled") !== "true");
  const sync = () => {
    const list = all();
    const sel = list.find((o) => o.getAttribute("aria-selected") === "true") || usable()[0] || list[0];
    list.forEach((o) => (o.tabIndex = o === sel ? 0 : -1));
  };
  const choose = (o: HTMLElement) => {
    if (o.getAttribute("aria-disabled") === "true") { opts.onDisabled?.(o); return; }
    opts.onChoose(o);
  };
  listbox.addEventListener("click", (e) => {
    const o = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
    if (o && listbox.contains(o)) choose(o);
  });
  listbox.addEventListener("keydown", (e) => {
    const cur = (document.activeElement as HTMLElement)?.closest<HTMLElement>('[role="option"]');
    if (!cur || !listbox.contains(cur)) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(cur); return; }
    const list = usable();
    if (!list.length) return;
    let i = list.indexOf(cur);
    if (e.key === "ArrowDown") i = Math.min(list.length - 1, i + 1);
    else if (e.key === "ArrowUp") i = Math.max(0, i < 0 ? 0 : i - 1);
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = list.length - 1;
    else return;
    e.preventDefault();
    all().forEach((o) => (o.tabIndex = -1));
    list[i].tabIndex = 0;
    list[i].focus();
  });
  sync();
  return { sync };
}
