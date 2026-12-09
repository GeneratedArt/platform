// Supplier seam (REL-502a #55). One interface, a scriptable mock for CI and
// one real adapter for the supplier chosen under D7. REL-502b (#62) extends
// it with findOrderByReference / createOrder / getOrder / cancelOrder.

export type SupplierErrorCode =
  | "unconfigured"
  | "auth"
  | "not_found"
  | "rate_limited"
  | "unavailable"
  | "bad_response"
  | "timeout";

export class SupplierError extends Error {
  readonly code: SupplierErrorCode;
  readonly status: number | null;
  constructor(code: SupplierErrorCode, message?: string, status: number | null = null) {
    super(message ?? code);
    this.name = "SupplierError";
    this.code = code;
    this.status = status;
  }
}

export interface SupplierProduct {
  sku: string;
  exists: boolean;
  print_area_px: { w: number; h: number } | null;
  attributes: Record<string, string[]>;
}

export interface SupplierAvailability {
  available: boolean;
  reason: string | null;
}

// One entry per tracked shipping method; untracked methods never leave the adapter (D7).
export interface SupplierQuote {
  method: string;
  tracked: true;
  items_minor: number;
  shipping_minor: number;
  tax_minor: number | null;
  currency: string;
  delivery_days_min: number | null;
  delivery_days_max: number | null;
}

// Only these fields go to the supplier for a quote: never a name, street,
// email, phone, artwork, piece or order id.
export interface QuoteRequest {
  sku: string;
  copies: 1;
  destination: { country: string; postal_code?: string; region?: string };
  currency: string;
}

export interface SupplierClient {
  readonly name: string;
  readonly apiVersion: string;
  getProduct(sku: string): Promise<SupplierProduct>;
  checkAvailability(input: { sku: string; country: string }): Promise<SupplierAvailability>;
  quote(input: QuoteRequest): Promise<SupplierQuote[]>;
}
