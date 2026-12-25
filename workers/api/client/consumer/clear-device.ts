// "Clear this device" (REL-102 #42): asks first and names what goes. Used by the
// Keep form on /make/ and by /account/privacy/.
import { api, h } from "./api";
import { clearLocalDraft } from "./draft-store";
import { forgetKeepKeys } from "./keep-scope";

export interface Cleared { browser: boolean; server: boolean }

/** Every draft in this browser, this tab's Keep keys and the draft step on our side. */
export async function clearDevice(): Promise<Cleared> {
  const browser = await clearLocalDraft().then(() => true, () => false);
  forgetKeepKeys();
  const r = await api("DELETE", "/v1/drafts/current");
  return { browser, server: r.ok || r.status === 401 }; // 401: no session, so no step is held for one
}

export function clearedText(c: Cleared): string {
  if (!c.browser) return "The draft could not be cleared: this browser did not let us. You can clear this site's data in the browser's own settings.";
  return c.server
    ? "This device is cleared. No draft is left in this browser."
    : "No draft is left in this browser. The step it was at could not be removed from our side. It runs out 30 days after your last change.";
}

/** The control, with its question. `run` does the clearing and says what came of it; a text it returns is shown here instead, as what went wrong. */
export function clearControl(run: () => Promise<string | void>): HTMLElement & { off(v: boolean): void } {
  const open = h("button", { type: "button", class: "ga-btn", "data-clear-device": true }, "Clear this device");
  const box = h("div", { "data-clear": true }, open);
  const wrong = h("p", { class: "ga-notice ga-notice--warn", role: "alert", tabindex: "-1", hidden: true, "data-clear-failed": true });
  box.append(wrong);
  open.addEventListener("click", () => {
    wrong.hidden = true;
    const heading = h("h3", { class: "ga-h4", id: "ga-clear-h", tabindex: "-1" }, "Clear the draft?");
    const yes = h("button", { type: "button", class: "ga-btn ga-btn--danger" }, "Clear the draft");
    const no = h("button", { type: "button", class: "ga-btn" }, "Keep the draft");
    const ask = h(
      "div",
      { class: "ga-confirm", role: "group", "aria-labelledby": "ga-clear-h", "aria-describedby": "ga-clear-d" },
      heading,
      h("p", { id: "ga-clear-d", class: "ga-small" }, "This removes every piece you have not kept from this browser, and the step and style we noted for it. It cannot be brought back, and you would start again from the beginning. Pieces you have kept stay."),
      h("div", { class: "ga-row" }, yes, no),
    );
    const back = () => {
      ask.remove();
      open.hidden = false;
    };
    no.addEventListener("click", () => {
      back();
      open.focus();
    });
    yes.addEventListener("click", async () => {
      yes.disabled = no.disabled = true;
      const text = await run();
      back();
      if (!text) return;
      wrong.hidden = false;
      wrong.textContent = text;
      wrong.focus();
    });
    open.hidden = true;
    box.append(ask);
    heading.focus();
  });
  return Object.assign(box, { off: (v: boolean) => box.querySelectorAll("button").forEach((b) => (b.disabled = v)) });
}
