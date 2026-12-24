// "Return to your original tab" (REL-102 #42, board B1 `otherdevice`).
// Shown when a /make/ link with ?d=<draft_id> is opened in a browser that
// has no local record for that draft: the piece cannot be rebuilt here,
// because the draft never left the browser it was made in. It is a screen of its
// own: on /make/ the ways in are not shown with it.
import { h } from "./api";

export function renderOtherDevice(root: HTMLElement): void {
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Return to your original tab"),
    h("p", { class: "ga-lede" }, "The piece you were making is a draft that exists only in the browser where you started, so it cannot be shown or kept from here."),
    h(
      "div",
      { class: "ga-notice ga-notice--warn", role: "status" },
      h("p", { class: "ga-label" }, "Your draft is in the other browser"),
      h("p", {}, "Until a piece is kept, your data stays in the browser where you made it, so there is nothing for this browser to load."),
    ),
    h("h2", { class: "ga-h3" }, "To keep the piece"),
    h(
      "ol",
      { class: "ga-steps" },
      h("li", {}, "Go back to the browser or device where you started the piece."),
      h("li", {}, "Open the same tab. The draft stays there for 30 days after your last change, unless you cleared it."),
      h("li", {}, "Keep it there. Kept pieces then appear in every browser you sign in to."),
    ),
    h("p", { class: "ga-meta" }, "If you have already kept it, there is no draft any more: it is in your pieces."),
    h("div", { class: "ga-row" }, h("a", { class: "ga-btn", href: "/make/" }, "Start a new piece here"), h("a", { class: "ga-btn", href: "/pieces/" }, "Your pieces")),
  );
  root.querySelector<HTMLElement>("h1")!.focus();
}
