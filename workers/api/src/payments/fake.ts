// Scriptable fake payment provider (REL-403 #59). Opt-in only:
// PAYMENT_PROVIDER=fake is refused in production. Keeps sessions in memory,
// honours idempotency keys the way the provider does (same key, same
// session), records every call for payload assertions, and lets a test
// complete, decline or expire a session.

import { PaymentError, type CheckoutSession, type CheckoutSessionRequest, type CollectedAddress, type PaymentClient, type ProviderDispute, type ProviderRefund, type RefundRequest } from "./types";

export type FakeOp = "createCheckoutSession" | "retrieveSession" | "expireSession" | "createRefund" | "retrieveRefund" | "listRefunds" | "retrieveDispute";
export interface FakeCall {
  op: FakeOp;
  input: unknown;
}

export class FakePayments implements PaymentClient {
  readonly name = "fake";
  readonly apiVersion = "fake-1";
  readonly calls: FakeCall[] = [];
  readonly sessions = new Map<string, CheckoutSession>();
  readonly refunds = new Map<string, ProviderRefund>();
  private readonly refundByKey = new Map<string, string>();
  readonly disputes = new Map<string, ProviderDispute>();
  // Creates the refund, then loses the response (a timeout after the
  // provider acted), this many times.
  dropRefundResponses = 0;
  livemode = false;
  private readonly byKey = new Map<string, string>();
  script: Partial<Record<FakeOp, (input: any) => unknown | Promise<unknown>>> = {};
  private n = 0;

  count(op?: FakeOp): number {
    return op ? this.calls.filter((c) => c.op === op).length : this.calls.length;
  }

  private async run<T>(op: FakeOp, input: unknown, fallback: () => T): Promise<T> {
    this.calls.push({ op, input: structuredClone(input) });
    const s = this.script[op];
    if (s) {
      const out = await s(input);
      if (out !== undefined) return out as T;
    }
    return fallback();
  }

  createCheckoutSession(req: CheckoutSessionRequest): Promise<CheckoutSession> {
    return this.run("createCheckoutSession", req, () => {
      const existing = this.byKey.get(req.idempotencyKey);
      if (existing) return structuredClone(this.sessions.get(existing)!);
      const id = `cs_fake_${++this.n}`;
      const s: CheckoutSession = {
        id,
        url: `https://pay.example.test/c/${id}`,
        status: "open",
        paymentStatus: "unpaid",
        expiresAt: req.expiresAt,
        amountTotalMinor: req.unitAmountMinor + req.shippingAmountMinor,
        currency: req.currency,
        paymentIntentId: null,
        clientReferenceId: req.orderId,
        metadata: { order_id: req.orderId, attempt_no: String(req.attemptNo) },
        lastPaymentError: null,
        shippingCountry: null,
        shippingAddress: null,
        amountTaxMinor: null,
        livemode: this.livemode,
      };
      this.sessions.set(id, s);
      this.byKey.set(req.idempotencyKey, id);
      return structuredClone(s);
    });
  }

  retrieveSession(id: string): Promise<CheckoutSession> {
    return this.run("retrieveSession", { id }, () => {
      const s = this.sessions.get(id);
      if (!s) throw new PaymentError("not_found", "no such session", 404);
      return structuredClone(s);
    });
  }

  expireSession(id: string): Promise<CheckoutSession> {
    return this.run("expireSession", { id }, () => {
      const s = this.sessions.get(id);
      if (!s) throw new PaymentError("not_found", "no such session", 404);
      if (s.status !== "open") throw new PaymentError("invalid_request", "session not open", 400);
      s.status = "expired";
      s.url = null;
      return structuredClone(s);
    });
  }

  createRefund(req: RefundRequest): Promise<ProviderRefund> {
    return this.run("createRefund", req, () => {
      const existing = this.refundByKey.get(req.idempotencyKey);
      if (existing) return structuredClone(this.refunds.get(existing)!);
      const r: ProviderRefund = { id: `re_fake_${++this.n}`, status: "pending", amountMinor: req.amountMinor, paymentIntentId: req.paymentIntentId, currency: null, metadata: { ...req.metadata }, failureReason: null };
      this.refunds.set(r.id, r);
      this.refundByKey.set(req.idempotencyKey, r.id);
      if (this.dropRefundResponses > 0) {
        this.dropRefundResponses--;
        throw new PaymentError("timeout", "response lost");
      }
      return structuredClone(r);
    });
  }

  retrieveRefund(id: string): Promise<ProviderRefund> {
    return this.run("retrieveRefund", { id }, () => {
      const r = this.refunds.get(id);
      if (!r) throw new PaymentError("not_found", "no such refund", 404);
      return structuredClone(r);
    });
  }

  listRefunds(paymentIntentId: string): Promise<ProviderRefund[]> {
    return this.run("listRefunds", { paymentIntentId }, () => [...this.refunds.values()].filter((r) => r.paymentIntentId === paymentIntentId).map((r) => structuredClone(r)));
  }

  retrieveDispute(id: string): Promise<ProviderDispute> {
    return this.run("retrieveDispute", { id }, () => {
      const d = this.disputes.get(id);
      if (!d) throw new PaymentError("not_found", "no such dispute", 404);
      return structuredClone(d);
    });
  }

  // ── test controls ──
  complete(
    id: string,
    opts: { amount?: number; currency?: string; country?: string; tax?: number; address?: Partial<CollectedAddress>; paymentStatus?: "paid" | "unpaid"; intent?: string; ref?: string; attemptNo?: string } = {},
  ): CheckoutSession {
    const s = this.sessions.get(id)!;
    s.status = "complete";
    s.paymentStatus = opts.paymentStatus ?? "paid";
    s.url = null;
    s.paymentIntentId = opts.intent ?? `pi_fake_${id.slice(8)}`;
    if (opts.amount !== undefined) s.amountTotalMinor = opts.amount;
    if (opts.currency !== undefined) s.currency = opts.currency;
    if (opts.ref !== undefined) s.clientReferenceId = opts.ref;
    if (opts.attemptNo !== undefined) s.metadata.attempt_no = opts.attemptNo;
    if (opts.address) {
      s.shippingAddress = { name: null, line1: null, line2: null, city: null, state: null, postal_code: null, country: null, ...opts.address };
      s.shippingCountry = s.shippingAddress.country;
    } else s.shippingCountry = opts.country ?? null;
    s.amountTaxMinor = opts.tax ?? null;
    return structuredClone(s);
  }
  setRefund(id: string, status: ProviderRefund["status"], failureReason: string | null = null): void {
    const r = this.refunds.get(id)!;
    r.status = status;
    r.failureReason = failureReason;
  }
  // A refund made in the provider dashboard: no row, no metadata.
  dashboardRefund(paymentIntentId: string, amountMinor: number, status: ProviderRefund["status"] = "succeeded"): ProviderRefund {
    const r: ProviderRefund = { id: `re_dash_${++this.n}`, status, amountMinor, paymentIntentId, currency: null, metadata: {}, failureReason: null };
    this.refunds.set(r.id, r);
    return structuredClone(r);
  }
  dispute(paymentIntentId: string, opts: Partial<ProviderDispute> = {}): ProviderDispute {
    const d: ProviderDispute = { id: `dp_fake_${++this.n}`, paymentIntentId, amountMinor: 1000, currency: "EUR", reason: "product_not_received", status: "needs_response", dueBy: Math.floor(Date.now() / 1000) + 7 * 86400, ...opts };
    this.disputes.set(d.id, d);
    return structuredClone(d);
  }
  setDispute(id: string, status: ProviderDispute["status"]): void {
    this.disputes.get(id)!.status = status;
  }
  decline(id: string, code = "card_declined"): void {
    this.sessions.get(id)!.lastPaymentError = code;
  }
  lapse(id: string): void {
    const s = this.sessions.get(id)!;
    s.status = "expired";
    s.url = null;
  }
}
