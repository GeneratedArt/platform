/**
 * /orders/ (REL-504 #68): the signed-in buyer's own orders, newest first,
 * from GET /v1/orders (20 a page). Signed out, empty and failed each have
 * their own words; nothing on the page is an example.
 */
import { consumerJson, ApiError } from "../lib/consumerApi";
import { announce, focusHeading } from "../lib/a11y";
import { dateWithZone, formatPrice } from "../checkout/model";

interface OrderSummary {
  id: string; status: string; status_label: string; placed_at: number;
  item: { name: string; size_label: string | null };
  total: { amount_minor: number; currency: string };
}
interface OrderPage { orders: OrderSummary[]; next_cursor: string | null }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, cls: string, text: string) => { const n = document.createElement(tag); if (cls) n.className = cls; n.textContent = text; return n; };

function row(o: OrderSummary, tz: string): HTMLLIElement {
  const li = document.createElement("li");
  const a = document.createElement("a");
  a.href = `/orders/view/?o=${encodeURIComponent(o.id)}`;
  a.textContent = [o.item.name, o.item.size_label].filter(Boolean).join(" · ");
  const head = document.createElement("p"); head.className = "ga-co-strong"; head.append(a);
  li.append(head, el("p", "ga-ord-pill", o.status_label), el("p", "ga-co-help", `Placed ${dateWithZone(o.placed_at, tz)} · ${formatPrice(o.total.amount_minor, o.total.currency)}`));
  return li;
}

export async function ordersPage(root: HTMLElement): Promise<void> {
  const h = $("ga-ol-h"), ul = $("ga-ol-list"), more = $<HTMLButtonElement>("ga-ol-more");
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let cursor: string | null = null;
  const show = (view: string) => {
    root.dataset.view = view;
    for (const x of Array.from(root.querySelectorAll<HTMLElement>("[data-view-only]"))) x.hidden = x.dataset.viewOnly !== view;
  };
  async function page(first: boolean) {
    more.disabled = true;
    try {
      const r = await consumerJson<OrderPage>("/v1/orders" + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""));
      cursor = r.next_cursor;
      if (first) {
        ul.textContent = "";
        if (!r.orders.length) { show("empty"); return announce("No orders yet."); }
      }
      const items = r.orders.map((o) => row(o, tz));
      ul.append(...items);
      more.hidden = !cursor;
      show("list");
      announce(`${r.orders.length} ${first ? "" : "more "}${r.orders.length === 1 ? "order" : "orders"} loaded.`);
      if (!first) items[0]?.querySelector("a")?.focus();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return show("signin");
      $("ga-ol-error").textContent = e instanceof ApiError && e.kind === "offline"
        ? "You are offline. Try again when you are back online."
        : e instanceof ApiError && e.status === 429 ? "Too many requests. Wait a minute, then try again." : "We could not read your orders just now. Nothing was changed. Try again.";
      show("failed");
      $("ga-ol-retry").focus();
    } finally { more.disabled = false; }
  }
  more.addEventListener("click", () => void page(false));
  $("ga-ol-retry").addEventListener("click", () => { cursor = null; show("loading"); focusHeading(h); void page(true); });
  await page(true);
}
