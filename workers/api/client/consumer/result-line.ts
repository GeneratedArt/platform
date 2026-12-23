/** Drops the last result when a button or link in `main` is used: it is about the action before. */
export function clearOnAction(main: HTMLElement | null, line: HTMLElement | null): void {
  main?.addEventListener("click", (e) => {
    if (line && (e.target as Element).closest("button, a")) line.textContent = "";
  }, true);
}
