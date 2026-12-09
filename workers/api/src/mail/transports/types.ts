// One interface for every mail transport (REL-110 #33).
import type { Env } from "../../types";

export interface OutgoingMail {
  from: string;
  replyTo?: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  // Passed through for the mock outbox and provider-side dedupe headers.
  idempotencyKey: string;
  template: string;
}

export interface MailTransport {
  name: "mock" | "cloudflare" | "http";
  send(env: Env, mail: OutgoingMail): Promise<{ providerMessageId: string }>;
}

// `permanent` = do not retry, do not fall back (invalid recipient,
// rejected content). Anything else (timeout, 5xx, quota, a transport that
// is not configured) is transient, so it falls back.
export class MailTransportError extends Error {
  constructor(
    public code: string,
    public permanent: boolean,
  ) {
    super(code);
    this.name = "MailTransportError";
  }
}

export function asTransportError(err: unknown): MailTransportError {
  if (err instanceof MailTransportError) return err;
  // Duck-typed so an error built by another copy of this module (tests,
  // a separately bundled provider adapter) keeps its classification.
  if (err && typeof err === "object" && typeof (err as MailTransportError).code === "string" && typeof (err as MailTransportError).permanent === "boolean") {
    const e = err as MailTransportError;
    return new MailTransportError(e.code, e.permanent);
  }
  return new MailTransportError("transport_exception", false);
}
