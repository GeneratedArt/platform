// Client side of GET /v1/catalog (REL-401 #36). Fetches and formats only:
// no price, rate or total is ever computed in the browser. The final total
// is the quote (REL-402 #57).

export interface CatalogPrice {
  amount_minor: number;
  currency: string;
  tax_included: true;
  /** Set without a destination, when a region has its own price. */
  varies_by_country?: true;
}

export interface CatalogVariant {
  id: string;
  sku: string;
  name: string;
  paper: string;
  size_label: string | null;
  aspect: string;
  price: CatalogPrice;
  available: boolean;
  unavailable_reason?: string;
}

export interface Catalog {
  version: string;
  currency: string;
  products: { id: string; slug: string; name: string; description: string | null; variants: CatalogVariant[] }[];
  shippable_countries: string[];
  /** Whether proofs can be made (PROOFS_ENABLED); a server from before this field leaves it out. */
  proofs?: boolean;
  destination: null | { country: string; shippable: boolean; shipping: unknown };
}

export type CatalogResult = { ok: true; catalog: Catalog } | { ok: false; reason: "unavailable" | "network" };

export async function fetchCatalog(apiBase: string, country?: string): Promise<CatalogResult> {
  const q = country ? `?country=${encodeURIComponent(country)}` : "";
  try {
    const res = await fetch(`${apiBase}/v1/catalog${q}`, { credentials: "omit" });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const catalog = (await res.json()) as Catalog;
    if (!catalog || !Array.isArray(catalog.products)) return { ok: false, reason: "unavailable" };
    return { ok: true, catalog };
  } catch {
    return { ok: false, reason: "network" };
  }
}

// Formats a server amount in minor units. The only arithmetic is the
// currency's own minor-unit scaling, which Intl reports.
export function formatMoney(price: CatalogPrice, locale?: string): string {
  const fmt = new Intl.NumberFormat(locale, { style: "currency", currency: price.currency });
  const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
  return fmt.format(price.amount_minor / 10 ** digits);
}

// The one print variant on sale (D6), or null.
export function printVariant(catalog: Catalog): { product: Catalog["products"][number]; variant: CatalogVariant } | null {
  for (const product of catalog.products) {
    const variant = product.variants.find((v) => v.available) ?? null;
    if (variant) return { product, variant };
  }
  return null;
}
