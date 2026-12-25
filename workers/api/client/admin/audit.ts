// /admin/audit/: who did what to which order, why, and what changed. Admin
// only; the server decides.
import { h, announce } from "../consumer/api";
import { ApiError, consumerJson } from "../lib/consumerApi";
import { facts, field, nav, notFound, orderLink, page, problem, prose, scrollTable, select, sentence, status, table, when, words, type Facts, type Me } from "./ui";

interface AuditItem {
  id: string;
  at: number;
  actor_account_id: string | null;
  actor_email: string | null;
  actor_role: string;
  action: string;
  target_kind: string;
  target_id: string;
  target_email: string | null;
  order_id: string | null;
  order_ref: string | null;
  currency: string | null;
  reason: string;
  before: Facts | null;
  after: Facts | null;
  outcome: string;
}
const ACTIONS = [
  "refund", "cancel", "reprint", "resubmit", "resend_mail", "note", "open_issue", "resolve_issue",
  "support_in_review", "support_resolved", "support_closed",
  "reconciliation_resolve", "reconciliation_run", "certificate_revoke", "role_grant", "role_revoke", "role",
];

/** What was typed or pasted, with plain dashes and spaces. It is sent in a header. */
export const typedRef = (s: string) => s.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim();

function target(a: AuditItem): Node | string {
  if (a.order_id && a.order_ref) return orderLink(a.order_id, `${sentence(a.target_kind)} ${a.order_ref}`);
  if (a.target_kind === "support_request") return h("a", { href: `/admin/support/#${a.target_id}` }, `Support request ${a.target_id}`);
  return h("div", {}, h("div", {}, a.target_email ? `Role of ${a.target_email}` : sentence(a.target_kind)), h("div", { class: "ga-meta" }, a.target_id));
}

export async function renderAudit(m: Me): Promise<void> {
  const list = h("div");
  const more = h("button", { type: "button", class: "ga-btn", hidden: true }, "Show more");
  const typed = h("input", { id: "audit-target", class: "ga-input", autocomplete: "off", spellcheck: "false" });
  const action = select("audit-action", [["", "All actions"], ...ACTIONS.map((a): [string, string] => [a, a === "role" ? "Role change refused" : sentence(a)])]);
  const filter = h("form", { class: "ga-row ga-admin-filter", role: "search" }, field("audit-action", "Action", action), field("audit-target", "Order number, id or reference", typed), h("button", { type: "submit", class: "ga-btn" }, "Filter"));
  page!.replaceChildren(h("h1", { class: "ga-h1", tabindex: "-1" }, "Audit log"), nav(m, "/admin/audit/"), filter, list, more);
  let rows: AuditItem[] = [];
  let cursor: string | null = null;
  let asked = { action: "", target: "" };
  let turn = 0;
  const load = async (reset: boolean): Promise<void> => {
    if (reset) {
      rows = [];
      cursor = null;
      asked = { action: action.value, target: typedRef(typed.value) };
    }
    const mine = ++turn;
    const qs = new URLSearchParams({ limit: "100" });
    if (asked.action) qs.set("action", asked.action);
    if (cursor) qs.set("cursor", cursor);
    let r: { items: AuditItem[]; next_cursor: string | null };
    try {
      // What was typed goes in a header: an order number stays out of every address.
      // No number, id or reference has a character outside ASCII, and a header cannot carry one.
      r = /[^ -~]/.test(asked.target) ? { items: [], next_cursor: null } : await consumerJson(`/v1/admin/audit?${qs}`, asked.target ? { headers: { "X-Order-Ref": asked.target } } : {});
    } catch (e) {
      if (mine !== turn) return;
      const code = e instanceof ApiError ? e.status : 0;
      if (code === 404) return notFound();
      if (code === 403) {
        filter.remove();
        list.replaceChildren(problem("Only the admin role can read the audit log."));
        list.querySelector<HTMLElement>("[role=alert]")!.focus();
        return;
      }
      list.replaceChildren(problem("The audit log did not load. Reload the page to try again."));
      return;
    }
    if (mine !== turn) return; // filtered again meanwhile
    rows.push(...r.items);
    cursor = r.next_cursor;
    more.hidden = !cursor;
    list.replaceChildren(
      rows.length
        ? scrollTable(
            "Audit entries",
            table(
              "Audit entries, newest first",
              ["At", "Who", "Action", "Outcome", "About", "Before", "After", "Reason"],
              rows.map((a) => [
                when(a.at),
                h("div", {}, h("div", {}, a.actor_email ?? (a.actor_account_id ? "Email no longer on file" : "Setup script")), h("div", { class: "ga-meta" }, a.actor_role)),
                sentence(a.action),
                words(a.outcome),
                target(a),
                facts(a.before, a.currency, "—"),
                facts(a.after, a.currency, "—"),
                prose(a.reason),
              ]),
            ),
          )
        : h("p", { class: "ga-meta" }, asked.action || asked.target ? "No entries for this filter." : "No entries."),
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
