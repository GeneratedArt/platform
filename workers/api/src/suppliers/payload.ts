// The outbound supplier order payload (REL-502b #62), built from the order
// snapshot and the current address row only. Closed allow-list: the result
// is checked key by key before it leaves.

import type { SupplierOrderPayload } from "./types";
import type { ShipTo } from "../quotes/address";

export const PAYLOAD_KEYS = ["reference", "sku", "copies", "sizing", "asset_url", "callback_url", "shipping_method", "recipient"] as const;
export const ITEM_KEYS = ["sku", "copies", "asset_url"] as const;
export const RECIPIENT_KEYS = ["name", "line1", "line2", "city", "region", "postal_code", "country"] as const;

export function buildOrderPayload(
  job: { id: string },
  snapshot: { shipping_method: string },
  items: { sku: string; copies: number; asset_url: string }[],
  address: ShipTo,
  callbackUrl: string,
): SupplierOrderPayload {
  const [first, ...more] = items;
  const p: SupplierOrderPayload = {
    reference: job.id,
    sku: first.sku,
    copies: first.copies,
    sizing: "fillPrintArea",
    asset_url: first.asset_url,
    ...(more.length ? { more_items: more } : {}),
    callback_url: callbackUrl,
    shipping_method: snapshot.shipping_method,
    recipient: {
      name: address.name,
      line1: address.line1,
      line2: address.line2 ?? "",
      city: address.city,
      region: address.region ?? "",
      postal_code: address.postal_code,
      country: address.country,
    },
  };
  assertAllowList(p as unknown as Record<string, unknown>);
  return p;
}

export function assertAllowList(p: Record<string, unknown>): void {
  const keys = Object.keys(p).filter((k) => k !== "more_items");
  for (const i of (p.more_items ?? []) as Record<string, unknown>[]) {
    if (Object.keys(i).sort().join() !== [...ITEM_KEYS].sort().join()) throw new Error("supplier payload: item key outside allow-list");
  }
  if (keys.length !== PAYLOAD_KEYS.length || keys.some((k) => !(PAYLOAD_KEYS as readonly string[]).includes(k))) throw new Error("supplier payload: key outside allow-list");
  const r = p.recipient as Record<string, unknown>;
  const rk = Object.keys(r);
  if (rk.length !== RECIPIENT_KEYS.length || rk.some((k) => !(RECIPIENT_KEYS as readonly string[]).includes(k))) throw new Error("supplier payload: recipient key outside allow-list");
}
