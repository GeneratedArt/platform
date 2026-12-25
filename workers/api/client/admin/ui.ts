// Shared by every workbench page (client/admin.ts): the page's root, the
// words for amounts, dates and codes, tables, and the dialog that asks for a
// reason. Server text reaches the page through h(), as text nodes only.
import { api, h, announce, type ApiResult } from "../consumer/api";

export type Role = "admin" | "support";
export interface Me {
  account_id: string;
  roles: Role[];
  allowed_actions: string[];
}
export const page = document.querySelector<HTMLElement>("[data-admin]");
export let status = document.querySelector<HTMLElement>("[data-admin-status]");

export function money(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}
export const when = (s: number) => new Date(s * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
export function age(min: number): string {
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h ${min % 60} min`;
  return `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`;
}
export const words = (s: string) => s.replace(/_/g, " ");
export const sentence = (s: string) => words(s).replace(/^./, (c) => c.toUpperCase());
export const amount = (minor: number, currency: string | null | undefined) => (currency ? money(minor, currency) : `${(minor / 100).toFixed(2)} (currency not recorded)`);

// A small record of codes, amounts and flags (audit before/after, a ledger
// mismatch) as one "Name: value" line each. Internal ids are left out.
export type Facts = Record<string, string | number | boolean | null | string[]>;
const FACT_NAMES: Record<string, string> = { amount_minor: "Amount", refunded_minor: "Refunded", max_minor: "Captured", job_seq: "Print job", livemode: "Mode", payment_intent: "Payment", orders: "Supplier orders" };
export function facts(o: Facts | null, currency: string | null, none: string): HTMLElement {
  const own = typeof o?.currency === "string" ? o.currency : currency;
  const value = (k: string, v: Facts[string]): string => {
    if (v === null) return "none";
    if (typeof v === "number") return k.endsWith("_minor") ? amount(v, own) : String(v);
    if (typeof v === "boolean") return k === "livemode" ? (v ? "live" : "test") : v ? "yes" : "no";
    return k === "payment_intent" || k === "reference" ? String(v) : words(String(v));
  };
  const lines = Object.entries(o ?? {}).filter(([k]) => k !== "currency" && !k.endsWith("_id"));
  return h("div", {}, ...(lines.length ? lines.map(([k, v]) => h("div", {}, `${FACT_NAMES[k] ?? sentence(k)}: ${value(k, v)}`)) : [none]));
}
/** A sentence in a table cell: it wraps, where codes and amounts do not. */
export const prose = (text: string) => h("div", { class: "ga-admin-prose" }, text);
export const orderLink = (id: string, number: string) => h("a", { href: `/admin/orders/view/#${id}` }, number);
/** Free text somebody typed, with their line breaks. */
export const quote = (text: string) => h("blockquote", { class: "ga-admin-quote" }, text);

function newKey(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return "ui-" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function notFound(): void {
  if (!page) return;
  document.title = "Not found — GeneratedArt";
  // announce() writes a moment later. A new, empty line keeps an earlier page's message off this one.
  if (status) {
    const empty = status.cloneNode(false) as HTMLElement;
    status.replaceWith(empty);
    status = empty;
  }
  page.replaceChildren(h("h1", { class: "ga-h1", tabindex: "-1" }, "Page not found"), h("p", { class: "ga-lede" }, "There is nothing at this address."));
  page.querySelector<HTMLElement>("h1")!.focus();
}

/** "Show more": a press while a page is loading is ignored, or that page would be listed twice. */
export function onMore(more: HTMLElement, load: () => Promise<void>): void {
  let busy = false;
  more.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    await load();
    busy = false;
  });
}

export function problem(...text: (string | Node)[]): HTMLElement {
  return h("p", { role: "alert", class: "ga-notice ga-notice--warn", tabindex: "-1" }, ...text);
}

export function scrollTable(label: string, table: HTMLTableElement): HTMLElement {
  // A labelled, focusable region so a keyboard user can scroll a wide table at 390 px.
  return h("div", { class: "ga-admin-scroll", role: "region", "aria-label": label, tabindex: "0" }, table);
}

export function table(caption: string, head: string[], rows: (Node | string)[][]): HTMLTableElement {
  return h(
    "table",
    { class: "ga-table" },
    h("caption", { class: "ga-sr" }, caption),
    h("thead", {}, h("tr", {}, ...head.map((c) => h("th", { scope: "col" }, c)))),
    h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map((c) => h("td", {}, c))))),
  );
}

export function kv(pairs: [string, string | Node][]): HTMLElement {
  return h("dl", { class: "ga-admin-kv" }, ...pairs.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
}

export function nav(me: Me, current: string): HTMLElement {
  const links: [string, string, boolean][] = [
    ["/admin/orders/", "Orders", true],
    ["/admin/support/", "Support", me.allowed_actions.includes("view_support")],
    ["/admin/audit/", "Audit log", me.allowed_actions.includes("view_audit")],
  ];
  return h(
    "nav",
    { "aria-label": "Workbench" },
    h("ul", { class: "ga-admin-nav" }, ...links.filter(([, , show]) => show).map(([href, text]) => h("li", {}, h("a", { href, ...(href === current ? { "aria-current": "page" } : {}) }, text)))),
  );
}

export function field(id: string, label: string, control: HTMLElement, help?: string): HTMLElement {
  if (help) control.setAttribute("aria-describedby", `${id}-help`);
  return h("p", { class: "ga-field" }, h("label", { for: id, class: "ga-label" }, label), control, help ? h("span", { id: `${id}-help`, class: "ga-meta" }, help) : null);
}
export function select(id: string, options: [string, string][]): HTMLSelectElement {
  return h("select", { id, class: "ga-input" }, ...options.map(([v, t]) => h("option", { value: v }, t)));
}

const ERRORS: Record<string, string> = {
  reason_required: "Write a reason of at least 10 characters.",
  role_forbidden: "Your role may not do this. The attempt is in the audit log.",
  invalid_state: "The order is not in a state that allows this.",
  dispute_open: "A dispute is open. Answer it with the payment provider; refunds wait until it closes.",
  already_submitted: "The supplier already has this order.",
  cancel_refused: "The supplier refused the cancellation.",
  invalid_params: "Check the values in the form.",
  idempotency_key_reused: "This form was already used for a different request. Close it and start again.",
  provider_error: "The provider did not answer. The request is saved and shows in the queue; try again later.",
  network: "The request did not reach the server. Submit again; it will not be applied twice.",
};

// An action button. Not allowed: it stays, disabled, with the reason beside it.
export function actionRow(id: string, label: string, whyNot: string | null, run: (btn: HTMLElement) => void): HTMLElement {
  const btn = h("button", { type: "button", class: "ga-btn", "data-action": id, ...(whyNot ? { "aria-disabled": "true", "aria-describedby": `why-${id}` } : {}) }, label);
  btn.addEventListener("click", () => {
    if (!whyNot) run(btn);
  });
  return h("li", {}, btn, whyNot ? h("span", { id: `why-${id}`, class: "ga-meta" }, whyNot) : null);
}

type ShowError = (...text: (string | Node)[]) => void;
export interface ActionDialog<T> {
  action: string; // the data-action of its button, where focus returns
  label: string;
  title: string;
  opener: HTMLElement;
  fields: HTMLElement[];
  lead?: string;
  /** What the server will do, one sentence each. */
  happens: string[];
  /** The words on the button that confirms, when they say more than the label. */
  submit?: () => string;
  close?: string;
  reasonLabel?: string;
  reasonHelp?: string;
  path: string;
  /** What to send besides the reason and key, or null once a wrong field is shown. */
  body: (showError: ShowError) => Record<string, unknown> | null;
  /** True when it showed the refusal itself. */
  refused?: (r: ApiResult<T>, showError: ShowError) => boolean;
  refresh: () => Promise<void>;
  said: (data: T) => { text: string; warn?: boolean };
}
/** Asks for a reason and sends one request under one key for as long as it is open. */
export function openDialog<T>(d: ActionDialog<T>): void {
  const key = newKey();
  const reason = h("textarea", { id: "action-reason", class: "ga-input", rows: "3", maxlength: "500", required: true });
  const errorSlot = h("div");
  const submit = h("button", { type: "submit", class: "ga-btn ga-btn--ink" }, d.submit?.() ?? d.label);
  const cancel = h("button", { type: "button", class: "ga-btn", value: "cancel" }, d.close ?? "Close");
  const form = h(
    "form",
    { method: "dialog", novalidate: true },
    h("h2", { class: "ga-h2", id: "action-title" }, d.title),
    d.lead ? h("p", { class: "ga-note", id: "action-lead" }, d.lead) : null,
    errorSlot,
    ...d.fields,
    field("action-reason", d.reasonLabel ?? "Reason", reason, d.reasonHelp ?? "10 to 500 characters. Kept in the audit log, where other operators read it. Never shown to the customer. Do not paste customer messages, addresses or card details."),
    h("div", { class: "ga-admin-happens", id: "action-happens" }, h("h3", { class: "ga-label" }, "What happens when you confirm"), h("ol", {}, ...d.happens.map((x) => h("li", {}, x)))),
    h("div", { class: "ga-row" }, submit, cancel),
  );
  const dialog = h("dialog", { class: "ga-admin-dialog", "aria-labelledby": "action-title", "aria-describedby": d.lead ? "action-lead action-happens" : "action-happens" }, form);
  if (d.submit) form.addEventListener("input", () => (submit.textContent = d.submit!()));
  const showError: ShowError = (...text) => {
    errorSlot.replaceChildren(problem(...text));
    errorSlot.querySelector<HTMLElement>("[role=alert]")!.focus();
  };
  let busy = false;
  let done = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const why = reason.value.trim();
    if (why.length < 10 || why.length > 500) return showError(ERRORS.reason_required);
    const body = d.body(showError);
    if (!body) return;
    busy = true;
    submit.setAttribute("aria-disabled", "true");
    const r = await api<T>("POST", d.path, { ...body, reason: why, idempotency_key: key });
    if (r.status === 200) {
      // Refresh behind the open dialog, where nothing else can take focus:
      // a refresh after closing would pull focus back from the next control.
      done = true;
      await d.refresh();
      dialog.close();
      const button = page!.querySelector<HTMLElement>(`[data-action="${d.action}"]`);
      (button ?? page!.querySelector<HTMLElement>("h1"))?.focus();
      // The result stands beside the button that has the focus. It is announced, so it takes no focus itself.
      const said = d.said(r.data);
      const seen = h("p", { class: `ga-notice ga-notice--${said.warn ? "warn" : "ok"} ga-admin-result` }, said.text);
      // The page did not load again, so its button is gone: the result goes above the error.
      if (button) button.closest("li")?.append(seen);
      else page!.querySelector("[role=alert]")?.before(seen);
      seen.scrollIntoView({ block: "nearest" });
      announce(status, said.text);
      return;
    }
    busy = false;
    submit.removeAttribute("aria-disabled");
    if (r.status === 404) {
      done = true;
      dialog.close();
      return notFound();
    }
    if (d.refused?.(r, showError)) return;
    showError(ERRORS[r.data.error ?? ""] ?? "The action did not go through. Try again.");
  });
  cancel.addEventListener("click", () => {
    if (!done) dialog.close();
  });
  dialog.addEventListener("cancel", (e) => {
    if (done) e.preventDefault(); // applied; it closes itself after the refresh
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (!done) d.opener.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  reason.focus();
}
