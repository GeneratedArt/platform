// Hosted-checkout adapter for the D8 provider (REL-403 #59), over fetch with
// form encoding; no SDK in the Worker bundle. The API version, timeout and
// retry count are explicit. MAPPING_VERIFIED stays false until the field
// mapping is checked against the sandbox (REL-004a #25): getPaymentClient
// refuses this adapter in production while it is false.

import { PaymentError, type CheckoutSession, type CheckoutSessionRequest, type PaymentClient, type ProviderDispute, type ProviderRefund, type DisputeStatus, type ProviderPayment, type ListWindow } from "./types";

export const MAPPING_VERIFIED = false;
export const TIMEOUT_MS = 10_000;
export const MAX_RETRIES = 1;

export interface StripeConfig {
  key: string;
  apiVersion: string;
  paymentMethodConfigId: string;
  base?: string;
}

export interface StripeDeps {
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

// Flattens nested params into the provider's bracketed form keys.
export function formEncode(params: Record<string, unknown>, prefix = "", out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === "object" ? formEncode(x as Record<string, unknown>, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x))));
    else if (typeof v === "object") formEncode(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export function sessionParams(req: CheckoutSessionRequest, paymentMethodConfigId: string): Record<string, unknown> {
  const days = req.deliveryDays;
  return {
    mode: "payment",
    ui_mode: "hosted",
    client_reference_id: req.orderId,
    metadata: { order_id: req.orderId, attempt_no: String(req.attemptNo) },
    // On the payment as well: refunds, disputes and the ledger match (#79)
    // start from the payment, which does not carry the session's metadata.
    payment_intent_data: { metadata: { order_id: req.orderId, attempt_no: String(req.attemptNo) } },
    customer_email: req.customerEmail,
    expires_at: req.expiresAt,
    success_url: req.successUrl,
    cancel_url: req.cancelUrl,
    payment_method_configuration: paymentMethodConfigId,
    adaptive_pricing: { enabled: false },
    automatic_tax: { enabled: true },
    shipping_address_collection: { allowed_countries: [req.country] },
    line_items: [req, ...(req.moreItems ?? [])].map((i) => ({
      quantity: i.quantity ?? 1,
      price_data: {
        currency: req.currency.toLowerCase(),
        unit_amount: i.unitAmountMinor,
        tax_behavior: "inclusive",
        product_data: { name: i.productName, ...(i.taxCode ? { tax_code: i.taxCode } : {}) },
      },
    })),
    shipping_options: [
      {
        shipping_rate_data: {
          type: "fixed_amount",
          display_name: req.shippingLabel,
          tax_behavior: "inclusive",
          fixed_amount: { amount: req.shippingAmountMinor, currency: req.currency.toLowerCase() },
          ...(days.min && days.max
            ? { delivery_estimate: { minimum: { unit: "business_day", value: days.min }, maximum: { unit: "business_day", value: days.max } } }
            : {}),
        },
      },
    ],
  };
}

export function mapSession(j: any): CheckoutSession {
  if (!j || typeof j.id !== "string" || !["open", "complete", "expired"].includes(j.status)) throw new PaymentError("bad_response");
  const pi = typeof j.payment_intent === "string" ? j.payment_intent : j.payment_intent?.id ?? null;
  return {
    id: j.id,
    url: j.url ?? null,
    status: j.status,
    paymentStatus: j.payment_status,
    expiresAt: j.expires_at,
    amountTotalMinor: j.amount_total ?? null,
    currency: j.currency ? String(j.currency).toUpperCase() : null,
    paymentIntentId: pi,
    clientReferenceId: j.client_reference_id ?? null,
    metadata: j.metadata ?? {},
    lastPaymentError: j.payment_intent?.last_payment_error?.code ?? null,
    shippingCountry: j.collected_information?.shipping_details?.address?.country ?? j.shipping_details?.address?.country ?? null,
    shippingAddress: mapAddress(j.collected_information?.shipping_details ?? j.shipping_details ?? null),
    amountTaxMinor: j.total_details?.amount_tax ?? null,
    livemode: j.livemode === true,
  };
}

function mapAddress(d: any) {
  const a = d?.address;
  if (!a) return null;
  return { name: d.name ?? null, line1: a.line1 ?? null, line2: a.line2 ?? null, city: a.city ?? null, state: a.state ?? null, postal_code: a.postal_code ?? null, country: a.country ?? null };
}

export function mapRefund(j: any): ProviderRefund {
  if (!j || typeof j.id !== "string" || typeof j.status !== "string") throw new PaymentError("bad_response");
  const pi = typeof j.payment_intent === "string" ? j.payment_intent : j.payment_intent?.id ?? null;
  const meta: Record<string, string> = {};
  for (const k of ["order_id", "refund_id"]) if (typeof j.metadata?.[k] === "string") meta[k] = j.metadata[k];
  return { id: j.id, status: j.status, amountMinor: j.amount, paymentIntentId: pi, currency: j.currency ? String(j.currency).toUpperCase() : null, metadata: meta, failureReason: typeof j.failure_reason === "string" ? j.failure_reason : null };
}

const DISPUTE_STATUSES: DisputeStatus[] = ["warning_needs_response", "warning_under_review", "warning_closed", "needs_response", "under_review", "won", "lost"];

// Evidence, cardholder and free-text fields are deliberately not mapped.
export function mapDispute(j: any): ProviderDispute {
  if (!j || typeof j.id !== "string" || !DISPUTE_STATUSES.includes(j.status) || !Number.isInteger(j.amount)) throw new PaymentError("bad_response");
  const pi = typeof j.payment_intent === "string" ? j.payment_intent : j.payment_intent?.id ?? null;
  const due = j.evidence_details?.due_by;
  return { id: j.id, paymentIntentId: pi, amountMinor: j.amount, currency: String(j.currency ?? "").toUpperCase(), reason: typeof j.reason === "string" ? j.reason : null, status: j.status, dueBy: Number.isInteger(due) && due > 0 ? due : null };
}

const PI_STATUS = new Set(["succeeded", "processing", "requires_payment_method", "canceled"]);
function listPath(base: string, w: ListWindow): string {
  const q = new URLSearchParams({ "created[gte]": String(w.gte), "created[lt]": String(w.lt), limit: "100" });
  if (w.cursor) q.set("starting_after", w.cursor);
  return `${base}?${q.toString()}`;
}
export function mapPayment(j: any): ProviderPayment {
  if (!j || typeof j.id !== "string" || !Number.isInteger(j.amount)) throw new PaymentError("bad_response");
  return {
    id: j.id,
    status: PI_STATUS.has(j.status) ? j.status : "other",
    amountMinor: Number.isInteger(j.amount_received) && j.amount_received > 0 ? j.amount_received : j.amount,
    currency: String(j.currency ?? "").toUpperCase(),
    orderId: typeof j.metadata?.order_id === "string" ? j.metadata.order_id : null,
    livemode: j.livemode === true,
    created: Number(j.created) || 0,
  };
}

export function createStripeClient(cfg: StripeConfig, deps: StripeDeps): PaymentClient {
  const base = cfg.base ?? "https://api.stripe.com";
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  async function call(method: "GET" | "POST", path: string, body?: URLSearchParams, idempotencyKey?: string): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      let res: Response;
      try {
        res = await deps.fetch(base + path, {
          method,
          signal: ctrl.signal,
          headers: {
            Authorization: `Bearer ${cfg.key}`,
            "Stripe-Version": cfg.apiVersion,
            ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
            // Same key on a retry: the provider replays the first outcome.
            ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
          },
          body: body?.toString(),
        });
      } catch (e) {
        clearTimeout(timer);
        if (attempt < MAX_RETRIES) { await sleep(300); continue; }
        throw new PaymentError((e as Error)?.name === "AbortError" ? "timeout" : "unavailable");
      }
      clearTimeout(timer);
      if (res.status >= 500 && attempt < MAX_RETRIES) { await sleep(300); continue; }
      const json = await res.json().catch(() => null);
      if (res.ok) return json;
      // Never surface the provider body: it can echo customer data.
      const code =
        res.status === 401 || res.status === 403 ? "auth"
        : res.status === 404 ? "not_found"
        : res.status === 429 ? "rate_limited"
        : res.status >= 500 ? "unavailable"
        : "invalid_request";
      throw new PaymentError(code, `payment_${code}`, res.status);
    }
  }

  return {
    name: "stripe",
    apiVersion: cfg.apiVersion,
    async createCheckoutSession(req) {
      const form = formEncode(sessionParams(req, cfg.paymentMethodConfigId));
      return mapSession(await call("POST", "/v1/checkout/sessions", form, req.idempotencyKey));
    },
    async retrieveSession(id) {
      return mapSession(await call("GET", `/v1/checkout/sessions/${encodeURIComponent(id)}?expand[]=payment_intent`));
    },
    async createRefund(req) {
      const form = formEncode({ payment_intent: req.paymentIntentId, amount: req.amountMinor, reason: req.reason ?? undefined, metadata: req.metadata });
      return mapRefund(await call("POST", "/v1/refunds", form, req.idempotencyKey));
    },
    async retrieveRefund(id) {
      return mapRefund(await call("GET", `/v1/refunds/${encodeURIComponent(id)}`));
    },
    async listRefunds(pi) {
      const j = await call("GET", `/v1/refunds?payment_intent=${encodeURIComponent(pi)}&limit=100`);
      if (!Array.isArray(j?.data)) throw new PaymentError("bad_response");
      return j.data.map(mapRefund);
    },
    async retrieveDispute(id) {
      return mapDispute(await call("GET", `/v1/disputes/${encodeURIComponent(id)}`));
    },
    async retrievePayment(id) {
      return mapPayment(await call("GET", `/v1/payment_intents/${encodeURIComponent(id)}`));
    },
    // REL-407b (#79): created-window listing, 100 per page, cursor = last id.
    async listPayments(w) {
      const j = await call("GET", listPath("/v1/payment_intents", w));
      if (!Array.isArray(j?.data)) throw new PaymentError("bad_response");
      const items = j.data.map(mapPayment);
      return { items, next: j.has_more && items.length ? items[items.length - 1].id : null };
    },
    async listRefundsCreated(w) {
      const j = await call("GET", listPath("/v1/refunds", w));
      if (!Array.isArray(j?.data)) throw new PaymentError("bad_response");
      const items = j.data.map((x: any) => ({ ...mapRefund(x), created: Number(x.created) || 0, livemode: x.livemode === true }));
      return { items, next: j.has_more && items.length ? items[items.length - 1].id : null };
    },
    async listDisputesCreated(w) {
      const j = await call("GET", listPath("/v1/disputes", w));
      if (!Array.isArray(j?.data)) throw new PaymentError("bad_response");
      const items = j.data.map((x: any) => ({ ...mapDispute(x), created: Number(x.created) || 0, livemode: x.livemode === true }));
      return { items, next: j.has_more && items.length ? items[items.length - 1].id : null };
    },
    async expireSession(id) {
      return mapSession(await call("POST", `/v1/checkout/sessions/${encodeURIComponent(id)}/expire`, new URLSearchParams()));
    },
  };
}
