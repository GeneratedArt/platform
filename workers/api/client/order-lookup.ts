/**
 * /orders/lookup/ (REL-105 #78): order number + email → emailed code →
 * the order page. The page never says whether an order or address
 * exists; the copy after "Send" is the same for every pair. No value is
 * ever put in the URL; the order page is opened with the session grant and
 * finds the order's id in this tab's sessionStorage.
 */
import { api, h, focusHeading, announce } from "./consumer/api";
import { turnstileToken } from "./consumer/turnstile";
import { LOOKUP_KEY } from "./orders/handover";

const root = document.querySelector<HTMLElement>("[data-order-lookup]");
const status = document.querySelector<HTMLElement>("[data-lookup-status]");

function field(id: string, label: string, attrs: Record<string, string>): [HTMLElement, HTMLInputElement] {
  const input = h("input", { id, class: "ga-input", required: true, ...attrs });
  return [h("p", {}, h("label", { for: id, class: "ga-label" }, label), h("br"), input), input];
}

function alert(text: string): HTMLElement {
  return h("p", { role: "alert", class: "ga-notice ga-notice--warn", tabindex: "-1" }, text);
}

function renderStart(error?: string): void {
  if (!root) return;
  const [numP, num] = field("lookup-number", "Order number", { autocomplete: "off", autocapitalize: "characters", spellcheck: "false", inputmode: "text", maxlength: "32" });
  const [mailP, mail] = field("lookup-email", "Email used for the order", { type: "email", autocomplete: "email", maxlength: "254" });
  const form = h(
    "form",
    { novalidate: true },
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Find your order"),
    h("p", { class: "ga-lede" }, "Enter the order number from your receipt and the email you ordered with. If they belong together, we send a 6-digit code to that email."),
    error ? alert(error) : null,
    numP,
    mailP,
    h("button", { type: "submit", class: "ga-btn ga-btn--accent" }, "Send the code"),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = await turnstileToken("order_lookup");
    if (!token) return renderStart("The check that keeps robots out did not load. Reload the page and try again.");
    const r = await api<{ lookup_id?: string; error?: string }>("POST", "/v1/orders/lookup", { order_number: num.value, email: mail.value, turnstile_token: token });
    if (r.status === 202 && r.data.lookup_id) return renderCode(r.data.lookup_id);
    if (r.status === 400) return renderStart("Check the order number (letters and digits, from your receipt) and the email address.");
    if (r.status === 429) return renderStart("Too many lookups from this network. Wait 10 minutes and try again.");
    if (r.status === 404) return renderClosed();
    renderStart("The lookup is not available right now. Your receipt email has a link to the order.");
  });
  root.replaceChildren(form);
  const a = root.querySelector<HTMLElement>("[role=alert]");
  if (a) a.focus();
  else focusHeading(root);
}

function renderCode(lookupId: string, state: "default" | "wrong" | "locked" = "default"): void {
  if (!root) return;
  const [codeP, code] = field("lookup-code", "6-digit code", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", "aria-describedby": "lookup-code-help" });
  const form = h(
    "form",
    { novalidate: true },
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Enter the code"),
    h("p", { id: "lookup-code-help", class: "ga-meta" }, "If the order number and email belong together, a code is on its way to that email. It works once, for 10 minutes, with 5 tries."),
    state === "wrong" ? alert("That code is not right, or it has run out. Check the latest message, or start again for a new code.") : null,
    state === "locked" ? alert("This code no longer works after 5 tries. Start again for a new code.") : null,
    state === "locked" ? null : codeP,
    h("div", { class: "ga-row" }, state === "locked" ? null : h("button", { type: "submit", class: "ga-btn ga-btn--accent" }, "Open the order"), h("button", { type: "button", class: "ga-btn", "data-restart": true }, "Start again")),
  );
  form.querySelector("[data-restart]")!.addEventListener("click", () => renderStart());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await api<{ order?: { id: string } }>("POST", "/v1/orders/lookup/verify", { lookup_id: lookupId, code: code.value });
    if (r.status === 200) {
      try {
        sessionStorage.setItem(LOOKUP_KEY, r.data.order?.id ?? "");
      } catch {
        return renderStart("The code was right, but this browser does not let the site open the order. Open it with the link in your receipt email, or allow site data for this site and look it up again.");
      }
      announce(status, "Opening your order.");
      location.assign("/orders/view/");
      return;
    }
    renderCode(lookupId, r.status === 429 ? "locked" : "wrong");
  });
  root.replaceChildren(form);
  const a = root.querySelector<HTMLElement>("[role=alert]");
  if (a) a.focus();
  else {
    code.focus();
    announce(status, "Next step: enter the 6-digit code.");
  }
}

function renderClosed(): void {
  if (!root) return;
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Find your order"),
    h("section", { class: "ga-notopen" }, h("span", { class: "ga-label" }, "NOT OPEN YET"), h("p", {}, "Looking up an order by number and email is not open yet. The receipt email has a link straight to your order.")),
  );
  focusHeading(root);
}

if (root) renderStart();
