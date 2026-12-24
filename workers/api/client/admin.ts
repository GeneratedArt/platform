/**
 * Operations workbench (REL-509 #76): /admin/, /admin/orders/,
 * /admin/orders/view/, /admin/support/ and /admin/audit/.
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
 * No artwork, recipe or piece data is requested or shown; the only pictures
 * are the photos a customer sent with a support request. Order ids and support
 * references travel in the page's URL fragment only.
 */
import { api, h, announce } from "./consumer/api";
import { ApiError, consumerJson } from "./lib/consumerApi";
import { outcome, plan, type ActionResult } from "./admin/actions";
import { renderAudit, typedRef } from "./admin/audit";
import { listMismatches, MONEY_TABLES, type QueueItem } from "./admin/money";
import { ATTENTION, ATTENTION_DETAIL, EMPTY, WHY_TABLES } from "./admin/queues";
import { photos, renderSupport } from "./admin/support";
import { actionRow, age, field, kv, money, nav, notFound, onMore, openDialog, orderLink, page, problem, quote, scrollTable, select, sentence, status, table, when, words, type Me } from "./admin/ui";

interface OrderView {
  id: string;
  order_ref: string;
  status: string;
  snapshot: { product: string; size_label: string; amounts_minor: { item: number; shipping: number; total: number }; currency: string; master_state: string };
  events: { seq: number; kind: string; from_status: string | null; to_status: string | null; actor_kind: string; created_at: number }[];
  payment: { captured_minor: number; refunded_minor: number; refundable_minor: number; refunds: { id: string; amount_minor: number; state: string; reason: string; created_at: number }[]; dispute?: { status: string; due_by: number | null } };
  jobs: { seq: number; kind: string; state: string; supplier_ref: string | null; tracking?: { carrier: string | null; tracking_number: string | null } }[];
  lines: { line_no: number; product: string; size_label: string; quantity: number; unit_minor: number }[];
  attention: { reason: string; detail_code: string | null; opened_at: number; deadline_at: number; blocked_at: number | null } | null;
  issues: { id: string; type: string; state: string; source: string; description: string; created_at: number; closed_at: number | null }[];
  notes: { text: string | null; role: string; at: number }[];
  support: { ref: string; category: string; state: string; description: string; created_at: number; photos: number[] }[];
  contact: Record<string, string | null>;
  allowed_actions: string[];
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
    h("p", { class: "ga-meta" }, m.roles.includes("admin") ? "The admin role can take every order action and read the audit log." : "The support role can read orders, resend email, add notes, open issues and review support requests. Money and supplier actions need the admin role."),
  );
  page!.querySelector<HTMLElement>("h1")!.focus();
}

// ── /admin/orders/ ───────────────────────────────────────────────────────
async function renderQueue(m: Me): Promise<void> {
  // A tab sets the hash; an alert links with ?queue= (src/jobs/alertRules.ts).
  const current = new URLSearchParams(location.hash.slice(1)).get("queue") ?? new URLSearchParams(location.search).get("queue") ?? "needs_attention";
  const queue = QUEUES.some(([q]) => q === current) ? current : "needs_attention";
  const label = QUEUES.find(([q]) => q === queue)![1];
  const list = h("div", { "data-queue-list": true });
  const more = h("button", { type: "button", class: "ga-btn", hidden: true }, "Show more");
  const shown = h("div", {}, h("h2", { class: "ga-h2", id: "queue-heading" }, label), list, more);
  const found = h("div", { hidden: true });
  const number = h("input", { id: "order-number", class: "ga-input", autocomplete: "off", spellcheck: "false", "aria-describedby": "order-number-help order-number-error" });
  const wrong = h("p", { id: "order-number-error", class: "ga-admin-field-error", role: "alert" });
  const search = h("form", { class: "ga-row ga-admin-filter", role: "search" }, field("order-number", "Order number", number), h("button", { type: "submit", class: "ga-btn" }, "Find"));
  const tabs = h("ul", { class: "ga-admin-tabs" }, ...QUEUES.map(([q, text]) => h("li", {}, h("a", { href: `#queue=${q}`, ...(q === queue ? { "aria-current": "true" } : {}) }, text))));
  const tab = tabs.querySelector<HTMLElement>("[aria-current]")!;
  const clear = () => {
    found.hidden = true;
    found.replaceChildren(); // a late answer has nowhere to go
    shown.hidden = false;
    number.value = "";
    tab.setAttribute("aria-current", "true");
  };
  tab.addEventListener("click", clear); // its address is the open one, so the page does not change by itself
  number.addEventListener("input", () => {
    wrong.textContent = "";
    number.removeAttribute("aria-invalid");
  });
  search.addEventListener("submit", (e) => {
    e.preventDefault();
    const ref = typedRef(number.value);
    if (ref.replace(/[\s-]/g, "").length < 4) {
      number.setAttribute("aria-invalid", "true");
      wrong.textContent = "Type at least 4 characters of the order number.";
      return number.focus();
    }
    const hits = h("div", {}, h("p", { class: "ga-meta" }, "Looking…"));
    const rest = h("button", { type: "button", class: "ga-btn", hidden: true }, "Show more");
    const back = h("button", { type: "button", class: "ga-btn" }, `Back to ${label}`);
    back.addEventListener("click", () => {
      clear();
      number.focus();
    });
    found.replaceChildren(h("h2", { class: "ga-h2" }, `Orders with ${ref}`), hits, h("div", { class: "ga-row" }, rest, back));
    found.hidden = false;
    shown.hidden = true;
    tab.removeAttribute("aria-current");
    void listOrders(m, "all", hits, rest, ref);
  });
  page!.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Orders"),
    nav(m, "/admin/orders/"),
    search,
    h("p", { class: "ga-meta ga-admin-hint", id: "order-number-help" }, "Part of a number is enough, from 4 characters. It looks through every order that is not waiting for payment."),
    wrong,
    h("nav", { "aria-label": "Queues" }, tabs),
    shown,
    found,
  );
  if (queue === "reconciliation") await listMismatches(list, more);
  else await listOrders(m, queue, list, more);
  // Not when somebody already works in the search, or the page moved on.
  if (shown.isConnected && !shown.hidden && document.activeElement === document.body) page!.querySelector<HTMLElement>("h1")!.focus();
}

/** Fills a list with a queue, or with the orders whose number holds `ref`. */
async function listOrders(m: Me, queue: string, list: HTMLElement, more: HTMLElement, ref = ""): Promise<void> {
  const rows: QueueItem[] = [];
  let cursor: string | null = null;
  const money = MONEY_TABLES[queue] ?? WHY_TABLES[queue];
  type Page = { items: QueueItem[]; next_cursor: string | null };
  const load = async (): Promise<void> => {
    const qs = new URLSearchParams({ queue, limit: "50" });
    if (cursor) qs.set("cursor", cursor);
    const r = ref ? await searchOrders<Page>(qs, ref) : await api<Page>("GET", `/v1/admin/orders?${qs}`);
    if (!list.isConnected) return; // another list was opened meanwhile
    if (r.status === 404) return notFound();
    if (!r.ok) {
      list.replaceChildren(problem(ref ? "The search did not go through. Press Find to try again." : "The queue did not load. Reload the page to try again."));
      return;
    }
    rows.push(...r.data.items);
    cursor = r.data.next_cursor;
    more.hidden = !cursor;
    const count = `${rows.length} order${rows.length === 1 ? "" : "s"}`;
    const soFar = cursor ? " so far" : "";
    if (rows.length === 0 && ref) {
      list.replaceChildren(h("p", {}, h("strong", {}, "No order matches.")), h("p", { class: "ga-note" }, "Check the number with the customer. An order that is not paid yet is not shown."));
    } else if (rows.length === 0) {
      const again = h("button", { type: "button", class: "ga-btn" }, "Check again");
      again.addEventListener("click", () => void renderQueue(m));
      const [title, text] = EMPTY[queue];
      list.replaceChildren(h("div", { class: "ga-notice ga-admin-empty" }, h("p", {}, h("strong", {}, title)), h("p", {}, text)), again);
    } else {
      list.replaceChildren(
        h("p", { class: "ga-meta" }, `${count}${soFar}, ${queue === "all" ? "newest" : "longest wait"} first`),
        scrollTable(
          ref ? "Orders found" : `${QUEUES.find(([q]) => q === queue)![1]} queue`,
          table(
            ref ? "Orders found" : `Orders in the ${words(queue)} queue`,
            money?.head ?? ["Order", "Status", "Age", "Country", "Recipient", "Flags"],
            money
              ? rows.flatMap(money.rows)
              : rows.map((it) => [
                  orderLink(it.id, it.order_ref),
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
    if (!list.closest("[hidden]")) announce(status, ref ? `${count} found${soFar}.` : `${count}${soFar} in this queue.`);
  };
  onMore(more, async () => {
    const from = rows.length;
    await load();
    // The last page hides the button that was pressed: the focus goes on to the first order it brought.
    if (more.hidden && rows[from] && [more, document.body].includes(document.activeElement as HTMLElement)) list.querySelector<HTMLElement>(`a[href$="#${rows[from].id}"]`)?.focus();
  });
  await load();
}
// The number goes in a header, so it stays out of every address. A header carries no character outside ASCII, and no number has one.
async function searchOrders<T>(qs: URLSearchParams, ref: string): Promise<{ status: number; ok: boolean; data: T }> {
  const none = { items: [], next_cursor: null } as T;
  if (!/^[ -]*(?:[0-9A-Z][ -]*){4,12}$/i.test(ref)) return { status: 200, ok: true, data: none };
  try {
    return { status: 200, ok: true, data: await consumerJson<T>(`/v1/admin/orders?${qs}`, { headers: { "X-Order-Ref": ref } }) };
  } catch (e) {
    return { status: e instanceof ApiError ? e.status : 0, ok: false, data: none };
  }
}

function attention(o: OrderView): HTMLElement[] {
  const a = o.attention;
  if (!a && o.status !== "needs_attention") return [];
  const title = h("h2", { class: "ga-h2" }, "Why this order needs a person");
  if (!a) return [title, h("p", { class: "ga-notice ga-notice--warn" }, "No reason was recorded. Read the events below.")];
  const [why, next] = ATTENTION[a.reason] ?? ATTENTION.other;
  return [
    title,
    h("div", { class: "ga-notice ga-notice--warn" }, h("p", {}, h("strong", {}, ATTENTION_DETAIL[a.detail_code ?? ""] ?? why)), h("p", {}, next)),
    kv([
      ["Detail", a.detail_code ? words(a.detail_code) : "none"],
      ["Opened", when(a.opened_at)],
      ["Act before", when(a.deadline_at)],
    ]),
    h("p", { class: "ga-note" }, a.blocked_at ? "The deadline passed and the order could not be cancelled safely, so no refund was made. Check it at the supplier, then decide." : "Without a decision by then, the order is cancelled and refunded, unless the supplier may still print it or a dispute is open. If only some prints are being made again, only those prints are refunded."),
  ];
}

function issues(o: OrderView): HTMLElement[] {
  if (!o.issues.length) return [h("p", { class: "ga-meta" }, "No issues.")];
  return [...o.issues]
    .sort((a, b) => Number(b.state === "open") - Number(a.state === "open"))
    .map((i) => {
      // A support request opens its own issue, with only the reference as text.
      const from = o.support.find((s) => i.description === `Support request ${s.ref}`);
      return note(`${sentence(i.type)}: ${words(i.state)}`, `${i.source === "customer" ? "The customer wrote" : "An operator wrote"} · ${when(i.created_at)}${i.closed_at ? ` · closed ${when(i.closed_at)}` : ""}`, from ? h("p", {}, `In support request ${from.ref}, below.`) : quote(i.description));
    });
}
const note = (title: string | Node, meta: string, ...body: (Node | null)[]) => h("article", { class: "ga-admin-note" }, h("h3", { class: "ga-h4" }, title), h("p", { class: "ga-meta" }, meta), ...body);
const supportNote = (s: OrderView["support"][number]) =>
  note(h("a", { href: `/admin/support/#${s.ref}` }, s.ref), `${sentence(s.category)} · ${words(s.state)} · ${when(s.created_at)}`, quote(s.description), photos(s.ref, s.photos));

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
  for (const a of ACTIONS) actions.append(actionRow(a.id, a.label, o.allowed_actions.includes(a.id) ? null : "Needs the admin role.", (btn) => openAction(m, o, a.id, btn)));
  page!.replaceChildren(
    h("p", { class: "ga-eyebrow" }, h("a", { href: "/admin/orders/" }, "Orders"), " / ", o.order_ref),
    h("h1", { class: "ga-h1", tabindex: "-1" }, `Order ${o.order_ref}`),
    nav(m, ""),
    kv([
      ["Status", words(o.status)],
      ["Product", o.lines.length > 1 ? `${o.lines.length} prints, listed below` : `${o.snapshot.product}, ${o.snapshot.size_label}`],
      ["Total", money(o.snapshot.amounts_minor.total, cur)],
      ["Print master", words(o.snapshot.master_state)],
    ]),
    ...attention(o),
    h("h2", { class: "ga-h2" }, "Issues"),
    ...issues(o),
    h("h2", { class: "ga-h2" }, "Notes"),
    ...(o.notes.length ? o.notes.map((x) => note(`Note by the ${x.role} role`, when(x.at), x.text === null ? h("p", { class: "ga-note" }, "Only the admin role can read this note.") : quote(x.text))) : [h("p", { class: "ga-meta" }, "No notes.")]),
    ...(o.support.length ? [h("h2", { class: "ga-h2" }, "Support requests"), ...o.support.map(supportNote)] : []),
    ...(o.lines.length > 1
      ? [
          h("h2", { class: "ga-h2" }, "Prints in this order"),
          scrollTable("Prints in this order", table("Prints in this order", ["Line", "Product", "Size", "Quantity", "Price each"], o.lines.map((l) => [String(l.line_no), l.product, l.size_label, String(l.quantity), money(l.unit_minor, cur)]))),
        ]
      : []),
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

function openAction(m: Me, o: OrderView, action: string, opener: HTMLElement): void {
  const spec = ACTIONS.find((a) => a.id === action)!;
  const extra: HTMLElement[] = [];
  let amount: HTMLInputElement | null = null;
  let mailKind: HTMLSelectElement | null = null;
  let issueType: HTMLSelectElement | null = null;
  let issueId: HTMLSelectElement | null = null;
  if (action === "refund") {
    const left = o.payment.refundable_minor;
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
  const showFieldErrors = (errs: { field: string; code: string }[], showError: (text: string) => void): void => {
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
  const does = plan(o, action, m.roles.includes("admin"));
  const typedMinor = () => Math.round(Number(amount!.value.replace(",", ".")) * 100);
  let sent = 0; // the refund as it was sent
  openDialog<ActionResult & { detail?: string; fields?: { field: string; code: string }[] }>({
    action,
    label: spec.label,
    title: `${spec.label}: order ${o.order_ref}`,
    opener,
    fields: extra,
    ...does,
    submit: amount ? () => (typedMinor() > 0 ? `Refund ${money(typedMinor(), o.snapshot.currency)}` : spec.label) : does.submit ? () => does.submit! : undefined,
    path: `/v1/admin/orders/${o.id}/actions`,
    body: (showError) => {
      const wrong = (text: string) => (showError(text), null);
      const params: Record<string, unknown> = {};
      if (amount) {
        const v = typedMinor();
        if (!Number.isInteger(v) || v <= 0) return wrong("Enter an amount greater than zero.");
        params.amount_minor = sent = v;
      }
      if (mailKind) params.mail_kind = mailKind.value;
      if (issueType) params.type = issueType.value;
      if (issueId) {
        if (!issueId.value) return wrong("There is no open issue to resolve.");
        params.issue_id = issueId.value;
      }
      if (changeAddress?.checked) {
        const a: Record<string, string> = {};
        for (const [k, input] of addrInputs) a[k] = input.value.trim();
        const errs = checkAddress(a);
        if (errs.length) return showFieldErrors(errs, showError), null;
        clearFieldErrors();
        params.address = { ...a, country: o.contact.country ?? "" };
      }
      return { action, ...(Object.keys(params).length ? { params } : {}) };
    },
    refused: (r, showError) => {
      if (r.data.result === "refund_failed") {
        showError(`The refund did not go through and the money is still owed. Order status: ${words(r.data.order_status ?? o.status)}. Close this and reload the page.`);
        return true;
      }
      if (r.status !== 422 || !r.data.fields?.length) return false;
      showFieldErrors(r.data.fields, showError);
      return true;
    },
    refresh: () => renderOrder(m, action),
    said: (d) => outcome(d, money(d.amount_minor ?? sent, o.snapshot.currency)),
  });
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
  if (view === "support") {
    window.addEventListener("hashchange", () => void renderSupport(m));
    return renderSupport(m);
  }
  if (view === "audit") return renderAudit(m);
  notFound();
}

void main();
