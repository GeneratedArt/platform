// Fallback HTTP transport (REL-110 #33).
//
// The fallback provider is an owner decision in REL-004b (#26) and is not
// signed yet. This posts a provider-neutral JSON body to
// MAIL_HTTP_ENDPOINT with `Authorization: Bearer MAIL_HTTP_API_KEY` and
// an Idempotency-Key header; once the provider is chosen, only the body
// mapping below changes. Status mapping: 2xx sent; 400/422 permanent;
// 401/403 (misconfiguration), 408/429/5xx and network errors
// transient. A 10 s timeout counts as transient.
import type { MailTransport } from "./types";
import { MailTransportError } from "./types";

export const HTTP_TIMEOUT_MS = 10_000;

export const httpTransport: MailTransport = {
  name: "http",
  async send(env, mail) {
    if (!env.MAIL_HTTP_ENDPOINT || !env.MAIL_HTTP_API_KEY) {
      throw new MailTransportError("transport_unconfigured", false);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(env.MAIL_HTTP_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.MAIL_HTTP_API_KEY}`,
          "Idempotency-Key": mail.idempotencyKey,
        },
        body: JSON.stringify({
          from: mail.from,
          to: [mail.to],
          reply_to: mail.replyTo,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          tracking: { clicks: false, opens: false },
        }),
        signal: ctrl.signal,
      });
    } catch {
      throw new MailTransportError("network_error", false);
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
      const id = body && typeof body.id === "string" ? body.id : `http_${crypto.randomUUID()}`;
      return { providerMessageId: id };
    }
    if (res.status === 400 || res.status === 422) throw new MailTransportError("invalid_recipient", true);
    if (res.status === 401 || res.status === 403) throw new MailTransportError("transport_auth", false);
    throw new MailTransportError(`provider_${res.status >= 500 ? "5xx" : res.status}`, false);
  },
};
