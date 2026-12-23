// Payment seam (REL-403 #59). One interface, a scriptable fake for CI and
// one hosted-checkout adapter for the provider chosen under D8. REL-404 (#60)
// adds webhook verification; REL-410 (#61) adds refunds.

export type PaymentErrorCode = "unconfigured" | "auth" | "invalid_request" | "not_found" | "rate_limited" | "unavailable" | "timeout" | "bad_response";

export class PaymentError extends Error {
  readonly code: PaymentErrorCode;
  readonly status: number | null;
  constructor(code: PaymentErrorCode, message?: string, status: number | null = null) {
    super(message ?? code);
    this.name = "PaymentError";
    this.code = code;
    this.status = status;
  }
}

// Everything comes from the order snapshot. Never an image, a piece title,
// a piece or proof id, or a kept/preview number.
export interface CheckoutSessionRequest {
  idempotencyKey: string; // checkout:{order_id}:{attempt_no}
  orderId: string;
  attemptNo: number;
  currency: string; // ISO 4217 upper-case
  unitAmountMinor: number;
  productName: string; // product title + size label
  taxCode: string | null;
  quantity?: number; // absent means 1
  /** Further prints in the same payment (#89); absent for one. */
  moreItems?: { unitAmountMinor: number; productName: string; taxCode: string | null; quantity: number }[];
  shippingAmountMinor: number;
  shippingLabel: string;
  deliveryDays: { min: number | null; max: number | null };
  country: string; // the only country address collection allows
  customerEmail: string;
  expiresAt: number; // unix seconds
  successUrl: string;
  cancelUrl: string;
}

export type SessionStatus = "open" | "complete" | "expired";
export type SessionPaymentStatus = "paid" | "unpaid" | "no_payment_required";

export interface CheckoutSession {
  id: string;
  url: string | null;
  status: SessionStatus;
  paymentStatus: SessionPaymentStatus;
  expiresAt: number;
  amountTotalMinor: number | null;
  currency: string | null;
  paymentIntentId: string | null;
  clientReferenceId: string | null;
  metadata: Record<string, string>;
  // Set when the provider reports a failed payment attempt on an open
  // session. Unconfirmed field mapping (REL-004a #25): null means unknown,
  // and the return page then falls back from `declined` to `abandoned`.
  lastPaymentError: string | null;
  // Address typed on the hosted page; #60 compares it to the snapshot.
  shippingCountry: string | null;
  // Full address typed on the hosted page, for the mismatch note (#60).
  shippingAddress: CollectedAddress | null;
  amountTaxMinor: number | null;
  livemode: boolean;
}

export interface CollectedAddress {
  name: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  country: string | null;
}

export interface RefundRequest {
  idempotencyKey: string; // refund:{refund_row_id}
  paymentIntentId: string;
  amountMinor: number;
  reason: "duplicate" | "requested_by_customer" | "fraudulent" | null;
  metadata: Record<string, string>;
}

export interface ProviderRefund {
  id: string;
  status: "pending" | "succeeded" | "failed" | "canceled" | "requires_action";
  amountMinor: number;
  // REL-410 (#61). Optional so older fixtures still type-check.
  paymentIntentId?: string | null;
  currency?: string | null;
  metadata?: Record<string, string>;
  failureReason?: string | null;
}

// REL-410 (#61). No cardholder data, evidence or free text is mapped.
export type DisputeStatus = "warning_needs_response" | "warning_under_review" | "warning_closed" | "needs_response" | "under_review" | "won" | "lost";
export const CLOSED_DISPUTE: ReadonlySet<DisputeStatus> = new Set(["warning_closed", "won", "lost"]);

export interface ProviderDispute {
  id: string;
  paymentIntentId: string | null;
  amountMinor: number;
  currency: string;
  reason: string | null; // provider reason code, never shown to the customer
  status: DisputeStatus;
  dueBy: number | null; // 0 or null: no response allowed
}

// REL-407b (#79): read-only listing for the daily ledger match. Window is
// [gte, lt) in unix seconds on the provider's creation time; pages follow
// `next` until it is null. Grade C until REL-004a (#25) confirms the calls.
export interface ProviderPayment {
  id: string; // payment intent id
  status: "succeeded" | "processing" | "requires_payment_method" | "canceled" | "other";
  amountMinor: number;
  currency: string;
  orderId: string | null; // metadata.order_id
  livemode: boolean;
  created: number;
}
export interface ListedRefund extends ProviderRefund {
  created: number;
  livemode: boolean;
}
export interface ListedDispute extends ProviderDispute {
  created: number;
  livemode: boolean;
}
export interface ListWindow {
  gte: number;
  lt: number;
  cursor?: string | null;
}
export interface ListPage<T> {
  items: T[];
  next: string | null;
}

export interface PaymentClient {
  readonly name: string;
  readonly apiVersion: string;
  createCheckoutSession(req: CheckoutSessionRequest): Promise<CheckoutSession>;
  retrieveSession(id: string): Promise<CheckoutSession>;
  // Only an open session can be expired; the result is read back by the caller.
  expireSession(id: string): Promise<CheckoutSession>;
  createRefund(req: RefundRequest): Promise<ProviderRefund>;
  // REL-410 (#61): every refund and dispute event is applied after a re-fetch.
  retrieveRefund(id: string): Promise<ProviderRefund>;
  listRefunds(paymentIntentId: string): Promise<ProviderRefund[]>;
  retrieveDispute(id: string): Promise<ProviderDispute>;
  retrievePayment(id: string): Promise<ProviderPayment>;
  listPayments(w: ListWindow): Promise<ListPage<ProviderPayment>>;
  listRefundsCreated(w: ListWindow): Promise<ListPage<ListedRefund>>;
  listDisputesCreated(w: ListWindow): Promise<ListPage<ListedDispute>>;
}
