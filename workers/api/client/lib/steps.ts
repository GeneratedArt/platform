/**
 * The six steps from the print to the payment, on /pieces/proof/ and /checkout/.
 * The steps before the current one are links where `href` knows the way; a
 * phone shows the one line "Step 4 of 6 · Delivery" instead (ga-ui.css).
 */
export function paintSteps(root: HTMLElement, current: string, href: (step: string) => string | null): void {
  const items = Array.from(root.querySelectorAll<HTMLElement>("[data-step]"));
  const at = items.findIndex((li) => li.dataset.step === current);
  items.forEach((li, i) => {
    const label = li.textContent!, to = i < at ? href(li.dataset.step!) : null, link = li.querySelector("a");
    if (i === at) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    if (to && link) { link.href = to; return; } // the same element: it may have the focus
    li.textContent = to ? "" : label;
    if (to) { const a = document.createElement("a"); a.href = to; a.textContent = label; li.append(a); }
  });
  const line = root.querySelector<HTMLElement>("[data-step-line]")!;
  line.hidden = at < 0;
  if (at >= 0) line.textContent = `Step ${at + 1} of ${items.length} · ${items[at].textContent!.split(" · ")[1]}`;
}

/** Runs `go` for a plain press on a step's link; a press that opens a new tab stays a link. */
export function onStep(root: HTMLElement, go: (step: string) => boolean): void {
  root.querySelector(".ga-checkout-steps")!.addEventListener("click", (ev) => {
    const e = ev as MouseEvent, step = (e.target as HTMLElement).closest("a")?.closest<HTMLElement>("[data-step]")?.dataset.step;
    if (step && !e.ctrlKey && !e.metaKey && !e.shiftKey && go(step)) e.preventDefault();
  });
}
