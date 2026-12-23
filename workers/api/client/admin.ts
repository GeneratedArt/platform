/**
 * Operations workbench (REL-509 #76): /admin/, /admin/orders/,
 * /admin/orders/view/ and /admin/audit/.
 *
 * Every read and action goes to /v1/admin/* behind Cloudflare Access. The
 * server decides every permission (src/admin/permissions.ts); this client
 * only shows what the server allowed:
 *  - any 404 from /v1/admin/me shows one plain "not found" page, the same
 *    for no Access token, no identity, no role and the workbench switched off;
 *  - order actions the operator may not take stay visible but disabled,
 *    with the reason written beside them (B6 action/forbidden);
 *  - each action opens a dialog that needs a reason (10–500 characters) and
 *    carries one idempotency key for as long as it is open, so a double
 *    submit or a retry after a network error replays the first result.
 * No artwork, image, recipe or piece data is requested or shown. Order ids
 * travel in the URL fragment only, which is never sent to a server.
 */
import { api, h, announce } from "./consumer/api";

type Role = "admin" | "support";
interface Me {
  account_id: string;
  roles: Role[];
  allowed_actions: string[];
}
interface QueueItem {
  id: string;
  order_ref: string;
  status: string;
  queue: string;
  age_minutes: number;
  country: string;
  recipient_masked: string;
  flags: string[];
  dispute_due_by?: number;
}
interface OrderView {
  id: string;
  order_ref: string;
  status: string;
  snapshot: { product: string; size_label: string; amounts_minor: { item: number; shipping: number; total: number }; currency: string; master_state: string };
  events: { seq: number; kind: string; from_status: string | null; to_status: string | null; actor_kind: string; created_at: number }[];
  payment: { captured_minor: number; refunded_minor: number; refunds: { id: string; amount_minor: number; state: string; reason: string; created_at: number }[]; dispute?: { status: string; due_by: number | null } };
  jobs: { seq: number; kind: string; state: string; supplier_ref: string | null; tracking?: { carrier: string | null; tracking_number: string | null } }[];
  issues: { id: string; type: string; state: string; source: string; created_at: number; closed_at: number | null }[];
  contact: Record<string, string | null>;
  allowed_actions: string[];
}
interface AuditItem {
  id: string;
  at: number;
  actor_account_id: string | null;
  actor_role: string;
  action: string;
  target_kind: string;
  target_id: string;
  reason: string;
  outcome: string;
}

export const QUEUES: [string, string][] = [
  ["needs_attention", "Needs attention"],
  ["issues", "Issues"],
  ["refund_failed", "Refund failed"],
  ["disputed", "Disputes"],
  ["stuck", "Stuck"],
  ["reconciliation", "Reconciliation"],
  ["all", "All orders"],
];

// Every order action, in the order the dialog list shows them. Labels are
// verbs; the server's allowed_actions decides which are enabled.
export const ACTIONS: { id: string; label: string; money: boolean }[] = [
  { id: "resend_mail", label: "Resend an email", money: false },
  { id: "note", label: "Add a note", money: false },
  { id: "open_issue", label: "Open an issue", money: false },
  { id: "resolve_issue", label: "Resolve an issue", money: false },
  { id: "resubmit", label: "Retry the supplier order", money: false },
  { id: "reprint", label: "Reprint", money: false },
  { id: "cancel", label: "Cancel the order", money: true },
  { id: "refund", label: "Refund", money: true },
];
const MAIL_KINDS: [string, string][] = [
  ["receipt", "Receipt"],
  ["cancelled", "Cancellation"],
  ["order_in_production", "In production"],
  ["order_delivered", "Delivered"],
  ["order_delivery_check", "Delivery check"],
  ["order_issue_action_needed", "Action needed"],
  ["order_reprint_started", "Reprint started"],
];
const ISSUE_TYPES: [string, string][] = [
  ["damage", "Damage"],
  ["not_received", "Not received"],
  ["address", "Address"],
  ["other", "Other"],
];

const page = document.querySelector<HTMLElement>("[data-admin]");
const status = document.querySelector<HTMLElement>("[data-admin-status]");

function money(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}
const when = (s: number) => new Date(s * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
function age(min: number): string {
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} d`;
}
const words = (s: string) => s.replace(/_/g, " ");

export function newKey(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return "ui-" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function notFound(): void {
  if (!page) return;
  document.title = "Not found — GeneratedArt";
  page.replaceChildren(h("h1", { class: "ga-h1", tabindex: "-1" }, "Page not found"), h("p", { class: "ga-lede" }, "There is nothing at this address."));
  page.querySelector<HTMLElement>("h1")!.focus();
}

function problem(text: string): HTMLElement {
  return h("p", { role: "alert", class: "ga-notice ga-notice--warn", tabindex: "-1" }, text);
}

function scrollTable(label: string, table: HTMLTableElement): HTMLElement {
  // A labelled, focusable region so a keyboard user can scroll a wide table at 390 px.
  return h("div", { class: "ga-admin-scroll", role: "region", "aria-label": label, tabindex: "0" }, table);
}

function table(caption: string, head: string[], rows: (Node | string)[][]): HTMLTableElement {
  return h(
    "table",
    { class: "ga-table" },
    h("caption", { class: "ga-sr" }, caption),
    h("thead", {}, h("tr", {}, ...head.map((c) => h("th", { scope: "col" }, c)))),
    h("tbody", {}, ...rows.map((r) => h("tr", {}, ...r.map((c) => h("td", {}, c))))),
  );
}

function kv(pairs: [string, string | Node][]): HTMLElement {
  return h("dl", { class: "ga-admin-kv" }, ...pairs.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
}

function nav(me: Me, current: string): HTMLElement {
  const links: [string, string, boolean][] = [
    ["/admin/orders/", "Orders", true],
    ["/admin/audit/", "Audit log", me.allowed_actions.includes("view_audit")],
  ];
  return h(
    "nav",
    { "aria-label": "Workbench" },
    h("ul", { class: "ga-admin-nav" }, ...links.filter(([, , show]) => show).map(([href, text]) => h("li", {}, h("a", { href, ...(href === current ? { "aria-current": "page" } : {}) }, text)))),
  );
}

async function me(): Promise<Me | null> {
  const r = await api<Me>("GET", "/v1/admin/me");
  if (r.status === 200) return r.data;
  return null;
}

// ── /admin/ ──────────────────────────────────────────────────────────────
function renderHome(m: Me): void {
  page!.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Workbench"),
    nav(m, "/admin/"),
    h("p", { class: "ga-lede" }, `Signed in through Access. Role: ${m.roles.join(" and ")}.`),
    h("p", { class: "ga-meta" }, m.roles.includes("admin") ? "The admin role can take every order action and read the audit log." : "The support role can read orders, resend email, add notes and open issues. Money and supplier actions need the admin role."),
  );
  page!.querySelector<HTMLElement>("h1")!.focus();
}

// ── /admin/orders/ ───────────────────────────────────────────────────────
async function renderQueue(m: Me): Promise<void> {
  // A tab sets the hash; an alert links with ?queue= (src/jobs/alertRules.ts).
  const current = new URLSearchParams(location.hash.slice(1)).get("queue") ?? new URLSearchParams(location.search).get("queue") ?? "needs_attention";
  const queue = QUEUES.some(([q]) => q === current) ? current : "needs_attention";
  const list = h("div", { "data-queue-list": true });
  const more = h("button", { type: "button", class: "ga-btn", hidden: true }, "Show more");
  page!.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Orders"),
    nav(m, "/admin/orders/"),
    h(
      "nav",
      { "aria-label": "Queues" },
      h("ul", { class: "ga-admin-tabs" }, ...QUEUES.map(([q, label]) => h("li", {}, h("a", { href: `#queue=${q}`, ...(q === queue ? { "aria-current": "true" } : {}) }, label)))),
    ),
    h("h2", { class: "ga-h2", id: "queue-heading" }, QUEUES.find(([q]) => q === queue)![1]),
    list,
    more,
  );
  const rows: QueueItem[] = [];
  let cursor: string | null = null;
  const load = async (): Promise<void> => {
    const qs = new URLSearchParams({ queue, limit: "50" });
    if (cursor) qs.set("cursor", cursor);
    const r = await api<{ items: QueueItem[]; next_cursor: string | null }>("GET", `/v1/admin/orders?${qs}`);
    if (r.status === 404) return notFound();
    if (!r.ok) {
      list.replaceChildren(problem("The queue did not load. Reload the page to try again."));
      return;
    }
    rows.push(...r.data.items);
    cursor = r.data.next_cursor;
    more.hidden = !cursor;
    if (rows.length === 0) {
      list.replaceChildren(h("p", { class: "ga-meta" }, "Nothing in this queue."));
    } else {
      list.replaceChildren(
        scrollTable(
          `${QUEUES.find(([q]) => q === queue)![1]} queue`,
          table(
            `Orders in the ${words(queue)} queue`,
            ["Order", "Status", "Age", "Country", "Recipient", "Flags"],
            rows.map((it) => [
              h("a", { href: `/admin/orders/view/#${it.id}` }, it.order_ref),
              words(it.status),
              age(it.age_minutes),
              it.country,
              it.recipient_masked,
              it.flags.map(words).join(", ") + (it.dispute_due_by ? ` (respond by ${when(it.dispute_due_by)})` : ""),
            ]),
          ),
        ),
      );
    }
    announce(status, `${rows.length} order${rows.length === 1 ? "" : "s"} in this queue.`);
  };
  more.addEventListener("click", () => void load());
  await load();
  page!.querySelector<HTMLElement>("h1")!.focus();
}

// ── /admin/orders/view/ ──────────────────────────────────────────────────
async function renderOrder(m: Me, focus: "heading" | HTMLElement | string = "heading"): Promise<void> {
  const id = location.hash.slice(1);
  if (!/^ord_[0-9a-f]{32}$/.test(id)) return notFound();
  const r = await api<OrderView>("GET", `/v1/admin/orders/${id}`);
  if (r.status === 404) return notFound();
  if (!r.ok) {
    page!.replaceChildren(h("h1", { class: "ga-h1", tabindex: "-1" }, "Order"), problem("The order did not load. Reload the page to try again."));
    return;
  }
  const o = r.data;
  const cur = o.snapshot.currency;
  document.title = `Order ${o.order_ref} — Workbench`;
  const actions = h("ul", { class: "ga-admin-actions" });
  for (const a of ACTIONS) {
    const allowed = o.allowed_actions.includes(a.id);
    const why = `why-${a.id}`;
    const btn = h(
      "button",
      { type: "button", class: "ga-btn", "data-action": a.id, ...(allowed ? {} : { "aria-disabled": "true", "aria-describedby": why }) },
      a.label,
    );
    btn.addEventListener("click", () => {
      if (btn.getAttribute("aria-disabled") === "true") return;
      openAction(m, o, a.id, btn);
    });
    actions.append(h("li", {}, btn, allowed ? null : h("span", { id: why, class: "ga-meta" }, "Needs the admin role.")));
  }
  page!.replaceChildren(
    h("p", { class: "ga-eyebrow" }, h("a", { href: "/admin/orders/" }, "Orders"), " / ", o.order_ref),
    h("h1", { class: "ga-h1", tabindex: "-1" }, `Order ${o.order_ref}`),
    nav(m, ""),
    kv([
      ["Status", words(o.status)],
      ["Product", `${o.snapshot.product}, ${o.snapshot.size_label}`],
      ["Total", money(o.snapshot.amounts_minor.total, cur)],
      ["Print master", words(o.snapshot.master_state)],
    ]),
    h("h2", { class: "ga-h2" }, "Actions"),
    actions,
    h("h2", { class: "ga-h2" }, "Payment"),
    kv([
      ["Captured", money(o.payment.captured_minor, cur)],
      ["Refunded", money(o.payment.refunded_minor, cur)],
      ["Dispute", o.payment.dispute ? `${words(o.payment.dispute.status)}${o.payment.dispute.due_by ? `, respond by ${when(o.payment.dispute.due_by)}` : ""}` : "none"],
    ]),
    o.payment.refunds.length
      ? scrollTable("Refunds", table("Refunds", ["Amount", "State", "Reason", "Created"], o.payment.refunds.map((x) => [money(x.amount_minor, cur), words(x.state), words(x.reason), when(x.created_at)])))
      : h("p", { class: "ga-meta" }, "No refunds."),
    h("h2", { class: "ga-h2" }, "Production"),
    o.jobs.length
      ? scrollTable(
          "Production jobs",
          table("Production jobs", ["Job", "Kind", "State", "Supplier order", "Tracking"], o.jobs.map((j) => [String(j.seq), words(j.kind), words(j.state), j.supplier_ref ?? "—", j.tracking ? [j.tracking.carrier, j.tracking.tracking_number].filter(Boolean).join(" ") : "—"])),
        )
      : h("p", { class: "ga-meta" }, "No production job."),
    h("h2", { class: "ga-h2" }, "Issues"),
    o.issues.length
      ? scrollTable("Issues", table("Issues", ["Type", "State", "From", "Opened", "Closed"], o.issues.map((i) => [words(i.type), words(i.state), words(i.source), when(i.created_at), i.closed_at ? when(i.closed_at) : "—"])))
      : h("p", { class: "ga-meta" }, "No issues."),
    h("h2", { class: "ga-h2" }, "Contact"),
    kv(
      Object.entries(o.contact)
        .filter(([, v]) => v)
        .map(([k, v]) => [words(k), String(v)]),
    ),
    h("p", { class: "ga-meta" }, m.roles.includes("admin") ? "Full contact details: admin role." : "Contact details are masked for the support role."),
    h("h2", { class: "ga-h2" }, "Events"),
    scrollTable(
      "Order events",
      table("Order events", ["#", "Event", "From", "To", "By", "At"], o.events.map((e) => [String(e.seq), words(e.kind), e.from_status ? words(e.from_status) : "—", e.to_status ? words(e.to_status) : "—", words(e.actor_kind), when(e.created_at)])),
    ),
  );
  if (focus === "heading") page!.querySelector<HTMLElement>("h1")!.focus();
  else if (typeof focus === "string") page!.querySelector<HTMLElement>(`[data-action="${focus}"]`)?.focus();
}

function field(id: string, label: string, control: HTMLElement, help?: string): HTMLElement {
  if (help) control.setAttribute("aria-describedby", `${id}-help`);
  return h("p", { class: "ga-field" }, h("label", { for: id, class: "ga-label" }, label), control, help ? h("span", { id: `${id}-help`, class: "ga-meta" }, help) : null);
}
function select(id: string, options: [string, string][]): HTMLSelectElement {
  return h("select", { id, class: "ga-input" }, ...options.map(([v, t]) => h("option", { value: v }, t)));
}

// Address fix before a resubmit (REL-506a #67 server rules, src/quotes/address.ts):
// same country only; limits mirror LIMITS there. The server re-validates.
export const ADDRESS_FIELDS: { key: string; label: string; min: number; max: number; autocomplete: string }[] = [
  { key: "name", label: "Recipient name", min: 1, max: 70, autocomplete: "off" },
  { key: "line1", label: "Address line 1", min: 1, max: 100, autocomplete: "off" },
  { key: "line2", label: "Address line 2 (optional)", min: 0, max: 100, autocomplete: "off" },
  { key: "city", label: "City", min: 1, max: 60, autocomplete: "off" },
  { key: "region", label: "Region or state (if the country needs one)", min: 0, max: 60, autocomplete: "off" },
  { key: "postal_code", label: "Postal code", min: 1, max: 16, autocomplete: "off" },
];
const FIELD_CODES: Record<string, string> = {
  required: "Fill this in.",
  too_long: "This is too long.",
  invalid_characters: "Remove line breaks and control characters.",
  invalid_format: "This does not match the format for this country.",
  not_a_string: "Fill this in.",
  country_change_not_allowed: "The country cannot change. Cancel and refund instead.",
};
/** Client check, same limits as the server. Returns [{field, code}] like the API. */
export function checkAddress(a: Record<string, string>): { field: string; code: string }[] {
  const out: { field: string; code: string }[] = [];
  for (const f of ADDRESS_FIELDS) {
    const v = (a[f.key] ?? "").trim();
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(v)) out.push({ field: f.key, code: "invalid_characters" });
    else if (v.length < f.min) out.push({ field: f.key, code: "required" });
    else if (v.length > f.max) out.push({ field: f.key, code: "too_long" });
  }
  return out;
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

function openAction(m: Me, o: OrderView, action: string, opener: HTMLElement): void {
  const spec = ACTIONS.find((a) => a.id === action)!;
  const key = newKey();
  const extra: HTMLElement[] = [];
  const reason = h("textarea", { id: "action-reason", class: "ga-input", rows: "3", maxlength: "500", required: true });
  let amount: HTMLInputElement | null = null;
  let mailKind: HTMLSelectElement | null = null;
  let issueType: HTMLSelectElement | null = null;
  let issueId: HTMLSelectElement | null = null;
  if (action === "refund") {
    const left = o.payment.captured_minor - o.payment.refunded_minor;
    amount = h("input", { id: "action-amount", class: "ga-input", inputmode: "decimal", autocomplete: "off", value: (left / 100).toFixed(2) });
    extra.push(field("action-amount", `Amount (${o.snapshot.currency})`, amount, `Up to ${money(left, o.snapshot.currency)} is left to refund.`));
  }
  if (action === "resend_mail") {
    mailKind = select("action-mail", MAIL_KINDS);
    extra.push(field("action-mail", "Email", mailKind));
  }
  if (action === "open_issue") {
    issueType = select("action-issue-type", ISSUE_TYPES);
    extra.push(field("action-issue-type", "Issue type", issueType));
  }
  if (action === "resolve_issue") {
    const open = o.issues.filter((i) => i.state === "open");
    issueId = select("action-issue", open.map((i) => [i.id, `${words(i.type)}, opened ${when(i.created_at)}`]));
    extra.push(field("action-issue", "Issue", issueId));
  }
  // Resubmit may carry a corrected address. Admin only (support never gets
  // resubmit, and only the admin view has the full address to prefill from).
  let changeAddress: HTMLInputElement | null = null;
  const addrInputs = new Map<string, HTMLInputElement>();
  const addrErrors = new Map<string, HTMLElement>();
  let addrSet: HTMLFieldSetElement | null = null;
  if (action === "resubmit" && typeof o.contact.line1 === "string") {
    changeAddress = h("input", { type: "checkbox", id: "action-change-address", "aria-controls": "action-address" });
    const rows: HTMLElement[] = [];
    for (const f of ADDRESS_FIELDS) {
      const id = `action-addr-${f.key}`;
      const input = h("input", { id, name: f.key, class: "ga-input", autocomplete: f.autocomplete, maxlength: String(f.max), value: o.contact[f.key] ?? "" });
      if (f.min > 0) input.setAttribute("aria-required", "true");
      const err = h("span", { id: `${id}-error`, class: "ga-admin-field-error", hidden: true });
      input.setAttribute("aria-describedby", `${id}-error`);
      addrInputs.set(f.key, input);
      addrErrors.set(f.key, err);
      rows.push(h("p", { class: "ga-field" }, h("label", { for: id, class: "ga-label" }, f.label), input, err));
    }
    const countryErr = h("span", { id: "action-addr-country-error", class: "ga-admin-field-error", hidden: true });
    addrErrors.set("country", countryErr);
    addrSet = h(
      "fieldset",
      { id: "action-address", class: "ga-admin-fieldset", hidden: true },
      h("legend", { class: "ga-label" }, "New delivery address"),
      h("p", { class: "ga-meta", id: "action-addr-country" }, `Country: ${o.contact.country ?? ""}. It cannot change here.`),
      countryErr,
      ...rows,
    );
    changeAddress.addEventListener("change", () => {
      addrSet!.hidden = !changeAddress!.checked;
    });
    extra.push(
      h("p", { class: "ga-field ga-admin-check" }, changeAddress, h("label", { for: "action-change-address" }, "Change the delivery address before retrying")),
      addrSet,
    );
  }
  const clearFieldErrors = () => {
    for (const [k, el] of addrErrors) {
      el.hidden = true;
      el.textContent = "";
      addrInputs.get(k)?.removeAttribute("aria-invalid");
    }
  };
  const showFieldErrors = (errs: { field: string; code: string }[]): void => {
    clearFieldErrors();
    let first: HTMLElement | null = null;
    for (const e of errs) {
      const k = e.field.replace(/^ship_to\./, "");
      const el = addrErrors.get(k);
      if (!el) continue;
      el.textContent = FIELD_CODES[e.code] ?? "Check this value.";
      el.hidden = false;
      const input = addrInputs.get(k);
      if (input) {
        input.setAttribute("aria-invalid", "true");
        first ??= input;
      }
    }
    const n = errs.length;
    showError(`The address has ${n} ${n === 1 ? "problem" : "problems"}. Fix the marked ${n === 1 ? "field" : "fields"} and submit again.`);
    first?.focus();
  };
  const errorSlot = h("div");
  const submit = h("button", { type: "submit", class: "ga-btn ga-btn--ink" }, spec.label);
  const cancel = h("button", { type: "button", class: "ga-btn", value: "cancel" }, "Close");
  const form = h(
    "form",
    { method: "dialog", novalidate: true },
    h("h2", { class: "ga-h2", id: "action-title" }, `${spec.label}: order ${o.order_ref}`),
    errorSlot,
    ...extra,
    field("action-reason", "Reason", reason, "10 to 500 characters. Kept in the audit log; never shown to the customer."),
    h("div", { class: "ga-row" }, submit, cancel),
  );
  const dialog = h("dialog", { class: "ga-admin-dialog", "aria-labelledby": "action-title" }, form);
  const showError = (text: string) => {
    errorSlot.replaceChildren(problem(text));
    errorSlot.querySelector<HTMLElement>("[role=alert]")!.focus();
  };
  let busy = false;
  let done = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const why = reason.value.trim();
    if (why.length < 10 || why.length > 500) return showError(ERRORS.reason_required);
    const params: Record<string, unknown> = {};
    if (amount) {
      const v = Math.round(Number(amount.value.replace(",", ".")) * 100);
      if (!Number.isInteger(v) || v <= 0) return showError("Enter an amount greater than zero.");
      params.amount_minor = v;
    }
    if (mailKind) params.mail_kind = mailKind.value;
    if (issueType) params.type = issueType.value;
    if (issueId) {
      if (!issueId.value) return showError("There is no open issue to resolve.");
      params.issue_id = issueId.value;
    }
    if (changeAddress?.checked) {
      const a: Record<string, string> = {};
      for (const [k, input] of addrInputs) a[k] = input.value.trim();
      const errs = checkAddress(a);
      if (errs.length) return showFieldErrors(errs);
      clearFieldErrors();
      params.address = { ...a, country: o.contact.country ?? "" };
    }
    busy = true;
    submit.setAttribute("aria-disabled", "true");
    const r = await api<{ audit_id?: string; result?: string | null; order_status?: string | null; error?: string; fields?: { field: string; code: string }[] }>("POST", `/v1/admin/orders/${o.id}/actions`, {
      action,
      reason: why,
      idempotency_key: key,
      ...(Object.keys(params).length ? { params } : {}),
    });
    if (r.status === 200) {
      // Refresh behind the open dialog, where nothing else can take focus:
      // a refresh after closing would pull focus back from the next control.
      done = true;
      await renderOrder(m, action);
      dialog.close();
      (page!.querySelector<HTMLElement>(`[data-action="${action}"]`) ?? page!.querySelector<HTMLElement>("h1"))?.focus();
      announce(status, `${spec.label}: ${words(r.data.result ?? "requested")}. Order status ${words(r.data.order_status ?? o.status)}.`);
      return;
    }
    busy = false;
    submit.removeAttribute("aria-disabled");
    if (r.status === 404) {
      done = true;
      dialog.close();
      return notFound();
    }
    if (r.status === 422 && r.data.fields?.length) return showFieldErrors(r.data.fields);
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
    if (!done) opener.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  reason.focus();
}

// ── /admin/audit/ ────────────────────────────────────────────────────────
async function renderAudit(m: Me): Promise<void> {
  const list = h("div");
  const more = h("button", { type: "button", class: "ga-btn", hidden: true }, "Show more");
  const target = h("input", { id: "audit-target", class: "ga-input", autocomplete: "off", spellcheck: "false" });
  const filter = h("form", { class: "ga-row", role: "search" }, field("audit-target", "Target id", target), h("button", { type: "submit", class: "ga-btn" }, "Filter"));
  page!.replaceChildren(h("h1", { class: "ga-h1", tabindex: "-1" }, "Audit log"), nav(m, "/admin/audit/"), filter, list, more);
  let rows: AuditItem[] = [];
  let cursor: string | null = null;
  const load = async (reset: boolean): Promise<void> => {
    if (reset) {
      rows = [];
      cursor = null;
    }
    const qs = new URLSearchParams({ limit: "100" });
    if (target.value.trim()) qs.set("target_id", target.value.trim());
    if (cursor) qs.set("cursor", cursor);
    const r = await api<{ items: AuditItem[]; next_cursor: string | null }>("GET", `/v1/admin/audit?${qs}`);
    if (r.status === 404) return notFound();
    if (r.status === 403) {
      list.replaceChildren(problem("Only the admin role can read the audit log."));
      list.querySelector<HTMLElement>("[role=alert]")!.focus();
      return;
    }
    if (!r.ok) {
      list.replaceChildren(problem("The audit log did not load. Reload the page to try again."));
      return;
    }
    rows.push(...r.data.items);
    cursor = r.data.next_cursor;
    more.hidden = !cursor;
    list.replaceChildren(
      rows.length
        ? scrollTable(
            "Audit entries",
            table("Audit entries, newest first", ["At", "Role", "Action", "Target", "Outcome", "Reason"], rows.map((a) => [when(a.at), a.actor_role, words(a.action), `${words(a.target_kind)} ${a.target_id}`, a.outcome, a.reason])),
          )
        : h("p", { class: "ga-meta" }, "No entries."),
    );
    announce(status, `${rows.length} audit entr${rows.length === 1 ? "y" : "ies"}.`);
  };
  filter.addEventListener("submit", (e) => {
    e.preventDefault();
    void load(true);
  });
  more.addEventListener("click", () => void load(false));
  await load(true);
  page!.querySelector<HTMLElement>("h1")!.focus();
}

async function main(): Promise<void> {
  if (!page) return;
  const m = await me();
  if (!m) return notFound();
  const view = page.dataset.admin;
  if (view === "home") return renderHome(m);
  if (view === "queue") {
    window.addEventListener("hashchange", () => void renderQueue(m));
    return renderQueue(m);
  }
  if (view === "order") {
    window.addEventListener("hashchange", () => void renderOrder(m));
    return renderOrder(m);
  }
  if (view === "audit") return renderAudit(m);
  notFound();
}

void main();
