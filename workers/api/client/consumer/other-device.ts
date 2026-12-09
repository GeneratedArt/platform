// "Return to your original tab" (REL-102 #42, board B1 `otherdevice`).
// Shown when a /make/ link with ?d=<draft_id> is opened in a browser that
// has no local record for that draft: the piece cannot be rebuilt here,
// because the draft never left the browser it was made in.
import { h } from "./api";

export function renderOtherDevice(root: HTMLElement, opts: { startNewHref?: string; pieces?: HTMLElement | null } = {}): void {
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Return to your original tab"),
    h(
      "p",
      { class: "ga-notice ga-notice--warn", role: "status" },
      "Your draft is in the other browser. The piece is kept only in the browser where you made it until you keep it, so it cannot be opened here.",
    ),
    h(
      "ol",
      { class: "ga-steps" },
      h("li", {}, "Go back to the browser or device where you started the piece."),
      h("li", {}, "Open the same tab. Your piece is still there for 30 days."),
      h("li", {}, "Keep it there. Kept pieces then appear in every browser you sign in to."),
    ),
    h("a", { class: "ga-btn ga-btn--ink", href: opts.startNewHref ?? "/make/" }, "Start a new piece"),
    opts.pieces ?? "",
  );
  root.querySelector<HTMLElement>("h1")!.focus();
}
