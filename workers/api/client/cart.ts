/**
 * /cart/ (REL-409 #89): the approved prints waiting to be ordered together.
 *   GET /v1/cart, PUT and DELETE /v1/cart/items/:proof_id
 * The page sends proof ids and quantities only; every price is the server's.
 * The cart is off until the owner opens it: the API then answers 404.
 */
import { ApiError, consumerFetch, consumerJson } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { formatPrice } from "./checkout/model";
import { MAX_QUANTITY, cartProblem, cartTotal, sizeOf, type Cart, type CartItem } from "./cart/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const root = $("ga-cart");
let cart: Cart = { items: [] };
let busy = false;

function show(view: string, msg?: string) {
  root.dataset.screen = view;
  for (const s of Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-screen]"))) s.hidden = s.dataset.screen !== view;
  const sec = root.querySelector<HTMLElement>(`:scope > [data-screen="${view}"]`);
  if (msg !== undefined) sec?.querySelectorAll<HTMLElement>("[data-msg]").forEach((p) => { p.textContent = msg; });
  const h = sec?.querySelector<HTMLElement>("h1");
  if (h) focusHeading(h);
}

function note(text: string | null) {
  const n = $("ga-cart-note");
  n.hidden = !text;
  n.querySelector("p")!.textContent = text ?? "";
  if (text) n.focus();
}

function line(i: CartItem, at: number): HTMLLIElement {
  const li = document.createElement("li");
  const name = `Print ${at + 1} · ${sizeOf(i)}`;
  const h = document.createElement("h2"); h.className = "ga-h3"; h.id = `ga-cart-n${at}`; h.textContent = name;
  const price = document.createElement("p"); price.className = "ga-cart-price";
  price.textContent = i.available && i.unit_amount !== null ? `${formatPrice(i.unit_amount * i.quantity, i.currency!)}${i.quantity > 1 ? ` (${formatPrice(i.unit_amount, i.currency!)} each)` : ""}` : "Cannot be ordered at the moment. Remove it to order the others.";
  const view = document.createElement("a"); view.href = `/pieces/view/?id=${encodeURIComponent(i.piece_id)}`; view.textContent = "See the piece"; view.setAttribute("aria-describedby", h.id);
  const label = document.createElement("label"); label.className = "ga-label"; label.htmlFor = `ga-cart-q${at}`; label.textContent = "Number of prints";
  const sel = document.createElement("select"); sel.className = "ga-input"; sel.id = label.htmlFor; sel.dataset.quantity = i.proof_id; sel.setAttribute("aria-describedby", h.id);
  for (let q = 1; q <= MAX_QUANTITY; q++) sel.append(new Option(String(q), String(q)));
  sel.value = String(i.quantity);
  sel.addEventListener("change", () => void change(i.proof_id, Number(sel.value)));
  const rm = document.createElement("button"); rm.type = "button"; rm.className = "ga-btn"; rm.dataset.remove = i.proof_id; rm.textContent = "Remove"; rm.setAttribute("aria-describedby", h.id);
  rm.addEventListener("click", () => void remove(i.proof_id, at));
  const box = document.createElement("div"); box.className = "ga-cart-controls"; box.append(label, sel, rm);
  li.append(h, price, view, box);
  return li;
}

function render() {
  if (!cart.items.length) return show("empty");
  $("ga-cart-list").replaceChildren(...cart.items.map(line));
  const t = cartTotal(cart);
  $("ga-cart-total").textContent = t.text;
  const go = $<HTMLAnchorElement>("ga-cart-go");
  if (t.blocked) go.removeAttribute("href"); else go.href = "/checkout/?cart=1";
  go.setAttribute("aria-disabled", String(t.blocked));
  $("ga-cart-reason").textContent = t.blocked ? "Remove the print that cannot be ordered first." : "Shipping is added once you give the address.";
}

/** One change at a time: a second click waits for the first answer. */
async function act(f: () => Promise<string | null>, focus: () => HTMLElement | null) {
  if (busy) return;
  busy = true;
  root.setAttribute("aria-busy", "true");
  let said: string | null = null;
  try { said = await f(); note(null); } catch (e) { note(cartProblem(e)); }
  busy = false;
  root.removeAttribute("aria-busy");
  render(); // also puts a refused quantity back
  if (said !== null) {
    if (cart.items.length) focus()?.focus();
    announce(`${said} ${cart.items.length ? `Prints now ${cartTotal(cart).text}.` : "The cart is empty."}`);
  }
}

const change = (id: string, quantity: number) =>
  act(async () => {
    cart = await consumerJson<Cart>(`/v1/cart/items/${encodeURIComponent(id)}`, { method: "PUT", body: { quantity } });
    return `Number of prints changed to ${quantity}.`;
  }, () => root.querySelector<HTMLElement>(`[data-quantity="${CSS.escape(id)}"]`));

const remove = (id: string, at: number) =>
  act(async () => {
    try { await consumerFetch(`/v1/cart/items/${encodeURIComponent(id)}`, { method: "DELETE" }); } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e; // already gone, in another tab
    }
    cart = await consumerJson<Cart>("/v1/cart");
    return "Print removed.";
  }, () => $("ga-cart-list").querySelectorAll<HTMLElement>("[data-remove]")[Math.min(at, cart.items.length - 1)]);

async function start() {
  try {
    cart = await consumerJson<Cart>("/v1/cart");
    if (cart.items.length) show("cart");
    render();
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return show("closed");
    if (e instanceof ApiError && e.status === 401) return show("signin");
    show("failed", cartProblem(e));
  }
}

$("ga-cart-go").addEventListener("click", (ev) => { if ($("ga-cart-go").getAttribute("aria-disabled") === "true") ev.preventDefault(); });
$("ga-cart-retry").addEventListener("click", () => void start());
void start();
