// Scriptable mock supplier (REL-502a #55). Opt-in only: SUPPLIER=mock is
// refused in production. Records every call so tests can assert counts and
// payloads; a script can override any operation to return a value or throw.
// REL-502b (#62) and REL-608a (#69) extend it with orders and a timeline.

import {
  SupplierError,
  type QuoteRequest,
  type SupplierAvailability,
  type SupplierClient,
  type SupplierProduct,
  type SupplierQuote,
} from "./types";

export interface MockSku {
  exists: boolean;
  countries: string[];
  print_area_px?: { w: number; h: number };
  // Per method, in the request currency.
  quotes?: { method: string; tracked: boolean; items_minor: number; shipping_minor: number; days: [number, number] }[];
}

export type MockOp = "getProduct" | "checkAvailability" | "quote";
export type MockScript = Partial<Record<MockOp, (input: any) => unknown | Promise<unknown>>>;

export interface MockCall {
  op: MockOp;
  input: unknown;
}

// Synthetic SKUs matching catalog/catalog.staging.json.
export const DEFAULT_MOCK_SKUS: Record<string, MockSku> = {
  "SYN-GICLEE-30X40-EU": { exists: true, countries: ["DE", "FR", "NL", "CH", "AT", "BE"], print_area_px: { w: 3600, h: 4800 } },
  "SYN-GICLEE-30X40-UK": { exists: true, countries: ["GB"], print_area_px: { w: 3600, h: 4800 } },
  "SYN-GICLEE-12X16-US": { exists: true, countries: ["US"], print_area_px: { w: 3600, h: 4800 } },
};

const DEFAULT_QUOTES = [
  { method: "Budget", tracked: false, items_minor: 500, shipping_minor: 100, days: [7, 21] as [number, number] },
  { method: "Standard", tracked: true, items_minor: 500, shipping_minor: 300, days: [3, 7] as [number, number] },
  { method: "Express", tracked: true, items_minor: 500, shipping_minor: 900, days: [1, 3] as [number, number] },
];

export class MockSupplier implements SupplierClient {
  readonly name = "mock";
  readonly apiVersion = "mock-1";
  readonly calls: MockCall[] = [];
  skus: Record<string, MockSku>;
  script: MockScript;

  constructor(opts: { skus?: Record<string, MockSku>; script?: MockScript } = {}) {
    this.skus = structuredClone(opts.skus ?? DEFAULT_MOCK_SKUS);
    this.script = opts.script ?? {};
  }

  count(op?: MockOp): number {
    return op ? this.calls.filter((c) => c.op === op).length : this.calls.length;
  }

  private async run<T>(op: MockOp, input: unknown, fallback: () => T): Promise<T> {
    this.calls.push({ op, input: structuredClone(input) });
    const s = this.script[op];
    if (s) return (await s(input)) as T;
    return fallback();
  }

  getProduct(sku: string): Promise<SupplierProduct> {
    return this.run("getProduct", { sku }, () => {
      const s = this.skus[sku];
      return s?.exists
        ? { sku, exists: true, print_area_px: s.print_area_px ?? null, attributes: {} }
        : { sku, exists: false, print_area_px: null, attributes: {} };
    });
  }

  checkAvailability(input: { sku: string; country: string }): Promise<SupplierAvailability> {
    return this.run("checkAvailability", input, () => {
      const s = this.skus[input.sku];
      if (!s?.exists) return { available: false, reason: "sku_missing" };
      return s.countries.includes(input.country) ? { available: true, reason: null } : { available: false, reason: "not_shipped_to_country" };
    });
  }

  quote(input: QuoteRequest): Promise<SupplierQuote[]> {
    return this.run("quote", input, () => {
      const s = this.skus[input.sku];
      if (!s?.exists) throw new SupplierError("not_found", "sku missing");
      if (!s.countries.includes(input.destination.country)) return [];
      return (s.quotes ?? DEFAULT_QUOTES)
        .filter((q) => q.tracked)
        .map((q) => ({
          method: q.method,
          tracked: true as const,
          items_minor: q.items_minor,
          shipping_minor: q.shipping_minor,
          tax_minor: null,
          currency: input.currency,
          delivery_days_min: q.days[0],
          delivery_days_max: q.days[1],
        }));
    });
  }
}
