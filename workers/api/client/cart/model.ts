/** The cart (#89) without the DOM: what the page and the checkout say. */
import { ApiError } from "../lib/consumerApi";
import { formatPrice } from "../checkout/model";

export const MAX_QUANTITY = 5;
export interface CartItem {
  proof_id: string; piece_id: string; variant_id: string; size_name: string | null;
  quantity: number; unit_amount: number | null; currency: string | null; available: boolean;
}
export interface Cart { items: CartItem[] }

export const sizeOf = (i: Pick<CartItem, "size_name">) => i.size_name ?? "size no longer sold";

/** Prints only, without shipping. Blocked while one of them cannot be ordered. */
export function cartTotal(c: Cart): { text: string; blocked: boolean } {
  const can = c.items.filter((i) => i.available && i.unit_amount !== null && i.currency);
  const sum = can.reduce((n, i) => n + i.unit_amount! * i.quantity, 0);
  return { text: can.length ? formatPrice(sum, can[0].currency!) : "—", blocked: can.length !== c.items.length };
}

export function cartProblem(e: unknown): string {
  const err = e instanceof ApiError ? e : new ApiError("http", 0, "error");
  if (err.kind === "offline") return "You are offline. The cart was not changed. Try again when you are back online.";
  if (err.kind === "timeout") return "The server took too long to answer. Load the page again to see the cart.";
  if (err.status === 401) return "Sign in again to change the cart.";
  if (err.status === 429) return "Too many requests. Wait a minute, then try again.";
  if (err.code === "cart_full") return "The cart is full: it holds ten different prints.";
  if (err.code === "variant_unavailable") return "This size cannot be ordered at the moment.";
  if (err.code === "proof_not_approved") return "Approve the proof first.";
  if (err.code === "sample_not_orderable") return "Examples can be viewed and kept, but not printed.";
  if (err.status === 404) return "This print is no longer in your pieces.";
  return "Something went wrong on our side. The cart was not changed. Try again.";
}
