/**
 * /verify/ — certificate lookup. No certificate has been issued yet, so the
 * form never sends the ID anywhere: it shows the "none issued" notice in a
 * polite live region (REL-602) instead of the former inline onsubmit handler
 * (which a script-src 'self' policy would block, REL-607).
 */
import { announce } from "./lib/a11y";

const form = document.querySelector<HTMLFormElement>("form[data-verify]");
const out = document.querySelector<HTMLElement>("[data-verify-out]");
if (form && out) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    out.hidden = false;
    announce(out.textContent?.replace(/\s+/g, " ").trim() || "");
  });
}
export {};
