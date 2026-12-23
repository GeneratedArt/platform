// Pure quote pricing (REL-402 #57). Inputs are catalogue rows and, when
// available, the supplier's tracked quotes. Nothing comes from the request
// except the proof (which fixes the variant) and the address country.

import { priceIn, rateFor, regionFor, type CatalogData, type VariantRegionRow } from "../db/catalog";
import type { SupplierQuote } from "../suppliers/types";

export type SupplierOutcome =
  | { status: "ok"; quotes: SupplierQuote[] }
  | { status: "sku_unavailable" }
  | { status: "cannot_ship" }
  | { status: "unavailable" };

export type PriceError = "variant_unavailable" | "unshippable_country" | "no_shipping_rate";

export interface PricedQuote {
  variant_id: string;
  region: VariantRegionRow;
  currency: string;
  item_minor: number;
  shipping_minor: number;
  shipping_method: string;
  shipping_source: "table" | "supplier";
  total_minor: number;
  delivery_days_min: number | null;
  delivery_days_max: number | null;
  supplier_quote_status: "ok" | "unavailable";
}

// Region step only: lets the handler ask the supplier with the right SKU.
export function sellableRegion(
  data: CatalogData,
  variantId: string,
  country: string,
): { ok: true; region: VariantRegionRow } | { ok: false; error: PriceError } {
  if (!data.variants.some((v) => v.id === variantId)) return { ok: false, error: "variant_unavailable" };
  if (!data.countries.some((c) => c.country === country)) return { ok: false, error: "unshippable_country" };
  const region = regionFor(data, variantId, country);
  if (!region || region.available !== 1) return { ok: false, error: "variant_unavailable" };
  return { ok: true, region };
}

export interface PricedLine {
  variant_id: string;
  region: VariantRegionRow;
  quantity: number;
  unit_minor: number;
}

export function priceQuote(
  data: CatalogData,
  variantId: string,
  country: string,
  supplier: SupplierOutcome,
): { ok: true; quote: PricedQuote } | { ok: false; error: PriceError } {
  const r = priceLines(data, [{ variant_id: variantId, quantity: 1 }], country, supplier);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, quote: { variant_id: variantId, region: r.lines[0].region, ...r.quote } };
}

/**
 * Prices one or more prints sent together (#89). One shipping charge covers
 * the order: the dearest of the lines' own table rates, or, when any line has
 * none, what the supplier quotes for the whole parcel. `line` is the index of
 * the line that cannot be sold.
 */
export function priceLines(
  data: CatalogData,
  input: { variant_id: string; quantity: number }[],
  country: string,
  supplier: SupplierOutcome,
): { ok: true; lines: PricedLine[]; quote: Omit<PricedQuote, "variant_id" | "region"> } | { ok: false; error: PriceError; line?: number } {
  const lines: PricedLine[] = [];
  let currency = "";
  for (const [i, l] of input.entries()) {
    const r = sellableRegion(data, l.variant_id, country);
    if (!r.ok) return { ...r, line: i };
    const v = data.variants.find((x) => x.id === l.variant_id)!;
    if (currency && v.currency !== currency) return { ok: false, error: "variant_unavailable", line: i }; // one payment has one currency
    currency = v.currency;
    lines.push({ variant_id: v.id, region: r.region, quantity: l.quantity, unit_minor: priceIn(v, r.region) });
  }
  // An explicit supplier refusal fails the quote even when a table rate exists.
  if (supplier.status === "sku_unavailable") return { ok: false, error: "variant_unavailable" };
  if (supplier.status === "cannot_ship") return { ok: false, error: "unshippable_country" };

  let shipping: Pick<PricedQuote, "shipping_minor" | "shipping_method" | "shipping_source" | "delivery_days_min" | "delivery_days_max"> | null = null;
  const rates = lines.map((l) => rateFor(data, l.variant_id, country, currency));
  if (rates.every((r) => r !== null)) {
    const top = rates.reduce((a, b) => (b!.amount_minor > a!.amount_minor ? b : a))!;
    // The parcel is complete when its slowest print is.
    const slowest = (k: "delivery_days_min" | "delivery_days_max") => (rates.some((r) => r![k] === null) ? null : Math.max(...rates.map((r) => r![k]!)));
    shipping = {
      shipping_minor: top.amount_minor,
      shipping_method: top.method,
      shipping_source: "table",
      delivery_days_min: slowest("delivery_days_min"),
      delivery_days_max: slowest("delivery_days_max"),
    };
  } else if (supplier.status === "ok") {
    const cheapest = supplier.quotes
      .filter((q) => q.tracked === true && q.currency === currency && q.shipping_minor > 0) // never sell with zero shipping (#57)
      .sort((a, b) => a.shipping_minor - b.shipping_minor)[0];
    if (cheapest) {
      shipping = {
        shipping_minor: cheapest.shipping_minor,
        shipping_method: cheapest.method,
        shipping_source: "supplier",
        delivery_days_min: cheapest.delivery_days_min,
        delivery_days_max: cheapest.delivery_days_max,
      };
    }
  }
  if (!shipping) return { ok: false, error: "no_shipping_rate" };
  const item = lines.reduce((n, l) => n + l.unit_minor * l.quantity, 0);
  return {
    ok: true,
    lines,
    quote: { currency, item_minor: item, ...shipping, total_minor: item + shipping.shipping_minor, supplier_quote_status: supplier.status === "ok" ? "ok" : "unavailable" },
  };
}
