/** The visible result line (.ga-result) of a page's actions. */
export function resultLine(main: HTMLElement | null, line: HTMLElement | null): void {
  if (!line) return;
  // Drops the last result when a button or link in `main` is used: it is about the action before.
  main?.addEventListener("click", (e) => {
    if ((e.target as Element).closest("button, a")) line.textContent = "";
  }, true);
  // On a short screen the line does not stick to the foot of the screen (ga-ui.css): bring a new result into view.
  new MutationObserver(() => {
    if (line.textContent && line.getBoundingClientRect().bottom > window.innerHeight) line.scrollIntoView({ block: "nearest" });
  }).observe(line, { childList: true });
}
