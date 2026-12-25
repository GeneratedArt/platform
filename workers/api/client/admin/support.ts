// /admin/support/: the support requests (#85), with or without an order. The
// list, and one request behind its reference in the URL fragment. A refund or
// reprint is made on the order; here the request only moves on.
import { api, h, announce } from "../consumer/api";
import { consumerFetch } from "../lib/consumerApi";
import { actionRow, field, kv, nav, notFound, onMore, openDialog, orderLink, page, problem, quote, scrollTable, select, sentence, status, table, when, words, type Me } from "./ui";

interface Item {
  ref: string;
  category: string;
  order_id: string | null;
  public_number: string | null;
  state: string;
  created_at: number;
  photo_count: number;
}
interface Detail {
  request: Omit<Item, "photo_count"> & { description: string; contact_email: string | null; policy: string; resolution: string | null; resolved_at: number | null };
  photos: { seq: number }[];
}
const LISTS: [string, string][] = [
  ["open", "Open"],
  ["resolved", "Resolved"],
  ["closed", "Closed"],
];
// not_applicable: no limit for this kind of request, not delivered yet, or no limit set.
const POLICY: Record<string, string> = { within_window: "Reported in time", outside_window: "Reported too late", not_applicable: "Not checked" };
const RESOLUTIONS: [string, string][] = [
  ["reprint", "Reprint"],
  ["refund", "Refund"],
  ["none", "Answered, nothing sent"],
];

/** The photos of a request, read with the operator's session; the API answers no-store. */
export function photos(ref: string, seqs: number[]): HTMLElement | null {
  if (!seqs.length) return null;
  return h(
    "div",
    { class: "ga-admin-photos" },
    ...seqs.map((n) => {
      const box = h("div", {}, `Loading photo ${n}…`);
      const failed = () => box.replaceChildren(`Photo ${n} could not be shown.`);
      void (async () => {
        try {
          const url = URL.createObjectURL(await (await consumerFetch(`/v1/admin/support/${ref}/photos/${n}`)).blob());
          const img = h("img", { alt: `Photo ${n} sent with ${ref}` });
          img.onload = () => (URL.revokeObjectURL(url), box.replaceChildren(img));
          img.onerror = () => (URL.revokeObjectURL(url), failed());
          img.src = url;
        } catch {
          failed();
        }
      })();
      return box;
    }),
  );
}

export async function renderSupport(m: Me): Promise<void> {
  const hash = location.hash.slice(1);
  if (hash && !hash.startsWith("state=")) return renderRequest(m, hash);
  const wanted = new URLSearchParams(hash).get("state");
  const [state, label] = LISTS.find(([s]) => s === wanted) ?? LISTS[0];
  document.title = "Support requests — Workbench";
  const list = h("div");
  const more = h("button", { type: "button", class: "ga-btn", hidden: true }, "Show more");
  page!.replaceChildren(
    h("h1", { class: "ga-h1", tabindex: "-1" }, "Support requests"),
    nav(m, "/admin/support/"),
    h("nav", { "aria-label": "Lists" }, h("ul", { class: "ga-admin-tabs" }, ...LISTS.map(([s, text]) => h("li", {}, h("a", { href: `#state=${s}`, ...(s === state ? { "aria-current": "true" } : {}) }, text))))),
    h("h2", { class: "ga-h2" }, label),
    list,
    more,
  );
  const rows: Item[] = [];
  let cursor: string | null = null;
  const load = async (): Promise<void> => {
    const r = await api<{ items: Item[]; next_cursor: string | null }>("GET", `/v1/admin/support?state=${state}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (r.status === 404) return notFound();
    if (!r.ok) return list.replaceChildren(problem("The list did not load. Reload the page to try again."));
    rows.push(...r.data.items);
    cursor = r.data.next_cursor;
    more.hidden = !cursor;
    list.replaceChildren(
      rows.length
        ? scrollTable(
            `${label} support requests`,
            table(
              `${label} support requests, oldest first`,
              ["Reference", "About", "Order", "State", "Photos", "Received"],
              rows.map((x) => [h("a", { href: `#${x.ref}` }, x.ref), sentence(x.category), x.order_id && x.public_number ? orderLink(x.order_id, x.public_number) : "No order", words(x.state), String(x.photo_count), when(x.created_at)]),
            ),
          )
        : h("p", { class: "ga-meta" }, `No ${state} requests.`),
    );
    announce(status, `${rows.length} ${state} request${rows.length === 1 ? "" : "s"}.`);
  };
  onMore(more, load);
  page!.querySelector<HTMLElement>("h1")!.focus();
  await load();
}

async function renderRequest(m: Me, ref: string): Promise<void> {
  if (!/^SR-[0-9A-Z]{10}$/.test(ref)) return notFound();
  const r = await api<Detail>("GET", `/v1/admin/support/${ref}`);
  if (location.hash.slice(1) !== ref) return; // another request was opened meanwhile
  if (r.status === 404) return notFound();
  if (!r.ok) return page!.replaceChildren(h("h1", { class: "ga-h1", tabindex: "-1" }, "Support request"), problem("The request did not load. Reload the page to try again."));
  const { request: q, photos: shots } = r.data;
  const admin = m.allowed_actions.includes("resolve_support");
  document.title = `Support request ${q.ref} — Workbench`;
  const ended = q.state === "resolved" || q.state === "closed" ? `This request is already ${q.state}.` : null;
  const needsAdmin = ended ?? (admin ? null : "Needs the admin role.");
  const change = (action: string, label: string, to: string) => (btn: HTMLElement) => {
    // Without an order there is nothing to reprint or refund.
    const how = to === "resolved" ? select("action-resolution", q.order_id ? RESOLUTIONS : RESOLUTIONS.slice(2)) : null;
    openDialog<{ state: string }>({
      action,
      label,
      title: `${label}: ${q.ref}`,
      opener: btn,
      fields: how ? [field("action-resolution", "How it was resolved", how, q.order_id ? "A reprint or refund is made on the order page first. This does not send one." : undefined)] : [],
      happens: [
        to === "in_review" ? "The request is marked as in review and stays in the Open list." : `The request moves to the ${sentence(to)} list. It cannot be opened again.`,
        ...(to !== "in_review" && q.order_id ? ["The issue it opened on the order is closed too, unless another open request is about it."] : []),
        "The customer is not told. Answer them by email yourself.",
      ],
      path: `/v1/admin/support/${q.ref}/state`,
      body: () => ({ state: to, ...(how ? { resolution: how.value } : {}) }),
      refused: (x, showError) => {
        if (x.data.error === "resolution_not_applied") showError(`Make the ${how!.value} on the order page first. No ${how!.value} was made there since this request came in. `, orderLink(q.order_id!, `Open order ${q.public_number}`));
        else if (x.data.error === "invalid_state") showError("This request was already resolved or closed. Reload the page.");
        else return false;
        return true;
      },
      refresh: () => renderRequest(m, q.ref),
      said: (d) => ({ text: `Support request ${q.ref} is ${words(d.state)}.` }),
    });
  };
  page!.replaceChildren(
    h("p", { class: "ga-eyebrow" }, h("a", { href: "#state=open" }, "Support requests"), " / ", q.ref),
    h("h1", { class: "ga-h1", tabindex: "-1" }, `Support request ${q.ref}`),
    nav(m, ""),
    kv([
      ["State", sentence(q.state)],
      ...(q.resolution ? ([["Resolution", RESOLUTIONS.find(([v]) => v === q.resolution)?.[1] ?? words(q.resolution)]] as [string, string][]) : []),
      ["About", sentence(q.category)],
      ["Order", q.order_id && q.public_number ? orderLink(q.order_id, q.public_number) : "No order"],
      ["Received", when(q.created_at)],
      ...(q.resolved_at ? ([["Ended", when(q.resolved_at)]] as [string, string][]) : []),
      ["Time limit", POLICY[q.policy] ?? words(q.policy)],
      ["Contact email", q.contact_email ?? "The email on the order"],
    ]),
    ...(q.contact_email && !admin ? [h("p", { class: "ga-meta" }, "The email is masked for the support role.")] : []),
    h("h2", { class: "ga-h2" }, "What the customer wrote"),
    quote(q.description),
    ...(shots.length ? [h("h2", { class: "ga-h2" }, "Photos"), photos(q.ref, shots.map((p) => p.seq))!] : []),
    h("h2", { class: "ga-h2" }, "Actions"),
    h(
      "ul",
      { class: "ga-admin-actions" },
      actionRow("review", "Mark as in review", ended ?? (q.state === "in_review" ? "It is in review." : null), change("review", "Mark as in review", "in_review")),
      actionRow("resolve", "Resolve", needsAdmin, change("resolve", "Resolve", "resolved")),
      actionRow("close", "Close request", needsAdmin, change("close", "Close request", "closed")),
    ),
  );
  page!.querySelector<HTMLElement>("h1")!.focus();
}
