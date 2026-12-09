// Scriptable fake payment provider (REL-403 #59). Opt-in only:
// PAYMENT_PROVIDER=fake is refused in production. Keeps sessions in memory,
// honours idempotency keys the way the provider does (same key, same
// session), records every call for payload assertions, and lets a test
// complete, decline or expire a session.

import { PaymentError, type CheckoutSession, type CheckoutSessionRequest, type PaymentClient } from "./types";

export type FakeOp = "createCheckoutSession" | "retrieveSession" | "expireSession";
export interface FakeCall {
  op: FakeOp;
  input: unknown;
}

export class FakePayments implements PaymentClient {
  readonly name = "fake";
  readonly apiVersion = "fake-1";
  readonly calls: FakeCall[] = [];
  readonly sessions = new Map<string, CheckoutSession>();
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
        amountTaxMinor: null,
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

  // ── test controls ──
  complete(id: string, opts: { amount?: number; country?: string; tax?: number } = {}): CheckoutSession {
    const s = this.sessions.get(id)!;
    s.status = "complete";
    s.paymentStatus = "paid";
    s.url = null;
    s.paymentIntentId = `pi_fake_${id.slice(8)}`;
    if (opts.amount !== undefined) s.amountTotalMinor = opts.amount;
    s.shippingCountry = opts.country ?? null;
    s.amountTaxMinor = opts.tax ?? null;
    return structuredClone(s);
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
