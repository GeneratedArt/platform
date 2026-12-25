/**
 * /orders/lookup/ (REL-105 #78): order number + email → "Check your email"
 * → emailed code → the order page. The page never says whether an order or address
 * exists; the copy after "Send" is the same for every pair. No value is
 * ever put in the URL; the order page is opened with the session grant and
 * finds the order's id in this tab's sessionStorage.
 */
import { api, h, focusHeading, announce } from "./consumer/api";
import { turnstileToken } from "./consumer/turnstile";
import { LOOKUP_KEY } from "./orders/handover";
import { normaliseOrderNumber } from "../src/orders/mask";

const root = document.querySelector<HTMLElement>("[data-order-lookup]");
const status = document.querySelector<HTMLElement>("[data-lookup-status]");
const WHEN = "A code works once, for 10 minutes, with 5 tries.";
const ROBOTS = "The check that keeps robots out did not load. Reload the page and try again.";
const LIMIT = "Too many lookups from this network. Wait 10 minutes and try again.";
const DOWN = "The lookup is not available right now. Your receipt email has a link to the order.";

// What was entered, for this page only: never stored and never in an address.
const entered = { number: "", email: "" };
// The lookups answered for these details, newest first. A code opens the one
// it was sent for, and the last request may have sent none.
let lookups: string[] = [];

interface Field { box: HTMLElement; input: HTMLInputElement; error: (text: string) => void }
function field(id: string, label: string, help: string, attrs: Record<string, string>): Field {
  const input = h("input", { id, class: "ga-input", required: true, "aria-describedby": `${id}-help`, ...attrs });
  const err = h("p", { id: `${id}-error`, class: "ga-co-error", hidden: true });
  return {
    input,
    box: h("div", { class: "ga-field" }, h("label", { for: id, class: "ga-label" }, label), input, h("p", { id: `${id}-help`, class: "ga-co-help" }, help), err),
    error: (text) => {
      err.textContent = text;
      err.hidden = !text;
      input.setAttribute("aria-describedby", text ? `${id}-error ${id}-help` : `${id}-help`);
      if (text) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    },
  };
}

/** One message that is not about a field. Hidden until it is needed; it takes the focus. */
function alertBox(): [HTMLElement, (text: string) => void] {
  const box = h("p", { role: "alert", class: "ga-notice ga-notice--warn", tabindex: "-1", hidden: true });
  return [box, (text) => { box.textContent = text; box.hidden = !text; if (text) box.focus(); }];
}

/** Runs `act` once at a time. No other button of the step works meanwhile, and the pressed one keeps the focus. */
async function whileBusy(button: HTMLButtonElement, act: () => Promise<void>): Promise<void> {
  if (button.disabled) return;
  const all = Array.from(root!.querySelectorAll("button")).filter((b) => !b.disabled);
  const had = document.activeElement === button;
  for (const b of all) b.disabled = true;
  try { await act(); } finally {
    for (const b of all) b.disabled = false;
    if (had && document.activeElement === document.body) button.focus();
  }
}

/** Asks for a code. Null when the answer is the one every pair gets; else what went wrong. */
async function ask(): Promise<string | null | "closed" | "format"> {
  const token = await turnstileToken("order_lookup").catch(() => null);
  if (!token) return ROBOTS;
  const r = await api<{ lookup_id?: string }>("POST", "/v1/orders/lookup", { order_number: entered.number, email: entered.email, turnstile_token: token });
  if (r.status === 202 && r.data.lookup_id) { lookups.unshift(r.data.lookup_id); return null; }
  return r.status === 404 ? "closed" : r.status === 400 ? "format" : r.status === 429 ? LIMIT : r.status === 0 ? "We could not reach our server. Check your connection and try again." : DOWN;
}

const NUMBER_ERROR = "Check the order number. It has letters and digits, and starts with GA-.";
const EMAIL_ERROR = "Enter an email address, like name@example.com.";

function renderStart(message = ""): void {
  if (!root) return;
  const num = field("lookup-number", "Order number", "It starts with GA- and is in the subject line of your receipt email.", { autocomplete: "off", autocapitalize: "characters", spellcheck: "false", inputmode: "text", maxlength: "32" });
  const mail = field("lookup-email", "Email address", "The address you gave at checkout. The code goes there and nowhere else.", { type: "email", autocomplete: "email", maxlength: "254" });
  num.input.value = entered.number;
  mail.input.value = entered.email;
  const [box, say] = alertBox();
  const send = h("button", { type: "submit", class: "ga-btn ga-btn--accent" }, "Send me a code");
  const form = h(
    "form",
    { novalidate: true },
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Find your order."),
    h("p", { class: "ga-lede" }, "Enter the order number from your receipt email and the email address you ordered with. If the two match an order, we send a 6-digit code to that address. You do not need an account."),
    box,
    num.box,
    mail.box,
    h("p", {}, send),
    h("p", { class: "ga-co-help" }, "We answer in the same way whether or not an order matches, so this page cannot be used to test order numbers or email addresses."),
  );
  /** Only the form of what was typed is checked here: nothing about any order. */
  const check = (n: string, m: string): boolean => {
    num.error(n); mail.error(m);
    (n ? num : mail).input.focus();
    return !n && !m;
  };
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void whileBusy(send, async () => {
      say("");
      if (num.input.value !== entered.number || mail.input.value !== entered.email) lookups = [];
      entered.number = num.input.value; entered.email = mail.input.value;
      if (!check(normaliseOrderNumber(entered.number) ? "" : NUMBER_ERROR, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entered.email.trim()) ? "" : EMAIL_ERROR)) return;
      const r = await ask();
      if (r === null) return renderSent();
      if (r === "closed") return renderClosed();
      say(r === "format" ? "Check the order number and the email address, then send again." : r);
    });
  });
  root.replaceChildren(form);
  focusHeading(root);
  if (message) say(message);
}

const shown = () => h("dl", { class: "ga-co-dl" }, h("dt", {}, "Order number"), h("dd", {}, entered.number.trim()), h("dt", {}, "Email address"), h("dd", {}, entered.email.trim()));

function renderSent(sentAgain = false): void {
  if (!root) return;
  const [box, say] = alertBox();
  const AGAIN = "If the details match, a new code is on its way.";
  const note = h("p", { role: "status", class: "ga-co-help" }, sentAgain && AGAIN);
  const again = h("button", { type: "button", class: "ga-btn" }, "Send again");
  const go = h("button", { type: "button", class: "ga-btn ga-btn--accent" }, "Enter the code");
  const change = h("button", { type: "button", class: "ga-btn" }, "Change these details");
  go.addEventListener("click", () => renderCode());
  change.addEventListener("click", () => renderStart());
  again.addEventListener("click", () => void whileBusy(again, async () => {
    say(""); note.textContent = "";
    const r = await ask();
    if (r === "closed") return renderClosed();
    if (r) return say(r === "format" ? DOWN : r);
    note.textContent = AGAIN;
  }));
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Check your email."),
    h("p", { class: "ga-lede" }, `If an order matches that number and email address, a 6-digit code is on its way to it. ${WHEN}`),
    h("div", { class: "ga-notice" }, h("span", { class: "ga-label" }, "The same answer for everyone"), h("p", {}, "This page says the same thing whether or not an order matches. If nothing matches, no email is sent, and nobody can use this page to find out which order numbers exist.")),
    h("section", { class: "ga-lookup-entered", "aria-labelledby": "lookup-entered" }, h("h2", { id: "lookup-entered", class: "ga-label" }, "You entered"), shown()),
    box,
    h("p", { class: "ga-co-actions" }, go, again, change),
    note,
    h("section", { "aria-labelledby": "lookup-help" }, h("h2", { id: "lookup-help", class: "ga-h3" }, "No email after a few minutes?"),
      h("ul", { class: "ga-sp-next" },
        h("li", {}, "Look in your spam or junk folder."),
        h("li", {}, "Check the order number against your receipt. It starts with GA-."),
        h("li", {}, "Use the email address you gave at checkout, not another address of yours."),
        h("li", {}, "At most 3 codes an hour go out for one order or one email address. After that this page still gives the same answer, but no email is sent."))),
  );
  focusHeading(root);
  announce(status, "Next step: check your email.");
}

type Verdict = { opened: string } | "wrong" | "locked" | "down";
/** A code belongs to one lookup: the newest is asked first, then the ones before it. */
async function verify(code: string): Promise<Verdict> {
  let left = 0;
  for (const lookup_id of [...lookups]) {
    const r = await api<{ order?: { id: string } }>("POST", "/v1/orders/lookup/verify", { lookup_id, code });
    if (r.status === 200) return { opened: r.data.order?.id ?? "" };
    if (r.status === 0 || r.status >= 500) return "down";
    if (r.status !== 429) left++;
  }
  return left ? "wrong" : "locked";
}

function renderCode(): void {
  if (!root) return;
  const code = field("lookup-code", "6-digit code", "Paste the code or type it. Spaces are ignored.", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "12" });
  const [box, say] = alertBox();
  const open = h("button", { type: "submit", class: "ga-btn ga-btn--accent" }, "Open my order");
  const back = h("button", { type: "button", class: "ga-btn" }, "Send a new code");
  const change = h("button", { type: "button", class: "ga-btn" }, "Use different details");
  const form = h(
    "form",
    { novalidate: true },
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Enter the 6-digit code."),
    h("p", { class: "ga-lede" }, `If the order number and email address belong together, it is on its way to that address. ${WHEN}`),
    box,
    code.box,
    h("p", { class: "ga-co-actions" }, open, back, change),
    h("p", { class: "ga-co-help" }, `For order ${entered.number.trim()} and ${entered.email.trim()}, if those two match.`),
  );
  back.addEventListener("click", () => void whileBusy(back, async () => {
    say("");
    const r = await ask();
    if (r === "closed") return renderClosed();
    if (r) return say(r === "format" ? DOWN : r);
    renderSent(true);
  }));
  change.addEventListener("click", () => renderStart());
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void whileBusy(open, async () => {
      say(""); code.error("");
      if (!/^\d{6}$/.test(code.input.value.replace(/[\s-]/g, ""))) { code.error("Enter the 6 digits from the email."); return code.input.focus(); }
      const r = await verify(code.input.value);
      if (typeof r === "object") {
        try {
          sessionStorage.setItem(LOOKUP_KEY, r.opened);
        } catch {
          return renderStart("The code was right, but this browser does not let the site open the order. Open it with the link in your receipt email, or allow site data for this site and look it up again.");
        }
        announce(status, "Opening your order.");
        location.assign("/orders/view/");
        return;
      }
      if (r === "down") return say("We could not check the code just now. Try again.");
      if (r === "locked") {
        // No try is left here: a new code is the way on.
        code.box.hidden = open.hidden = true;
        back.classList.add("ga-btn--accent");
        return say("This code no longer works after 5 tries. Send a new code.");
      }
      code.error("That code is not right, or it has run out. Check the latest message, or send a new code.");
      code.input.focus();
    });
  });
  root.replaceChildren(form);
  code.input.focus();
  announce(status, "Next step: enter the 6-digit code.");
}

function renderClosed(): void {
  if (!root) return;
  document.querySelector<HTMLElement>("[data-lookup-about]")!.hidden = true;
  root.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Find your order."),
    h("section", { class: "ga-notopen" }, h("span", { class: "ga-label" }, "NOT OPEN YET"), h("p", {}, "Looking up an order by number and email is not open yet. The receipt email has a link straight to your order.")),
  );
  focusHeading(root);
}

if (root) renderStart();
