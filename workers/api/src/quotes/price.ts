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

export function priceQuote(
  data: CatalogData,
  variantId: string,
  country: string,
  supplier: SupplierOutcome,
): { ok: true; quote: PricedQuote } | { ok: false; error: PriceError } {
  const r = sellableRegion(data, variantId, country);
  if (!r.ok) return r;
  // An explicit supplier refusal fails the quote even when a table rate exists.
  if (supplier.status === "sku_unavailable") return { ok: false, error: "variant_unavailable" };
  if (supplier.status === "cannot_ship") return { ok: false, error: "unshippable_country" };
  const variant = data.variants.find((v) => v.id === variantId)!;
  const item = priceIn(variant, r.region);
  const currency = variant.currency;
  const supplierStatus = supplier.status === "ok" ? "ok" : "unavailable";

  let shipping: Pick<PricedQuote, "shipping_minor" | "shipping_method" | "shipping_source" | "delivery_days_min" | "delivery_days_max"> | null = null;
  const rate = rateFor(data, variantId, country, currency);
  if (rate) {
    shipping = {
      shipping_minor: rate.amount_minor,
      shipping_method: rate.method,
      shipping_source: "table",
      delivery_days_min: rate.delivery_days_min,
      delivery_days_max: rate.delivery_days_max,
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
  return {
    ok: true,
    quote: {
      variant_id: variantId,
      region: r.region,
      currency,
      item_minor: item,
      ...shipping,
      total_minor: item + shipping.shipping_minor,
      supplier_quote_status: supplierStatus,
    },
  };
}
