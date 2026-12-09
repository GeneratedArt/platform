// Mock transport (REL-110 #33): writes to `mail_mock_outbox` in the
// consumer database. Refused in production by sendMail and by
// scripts/check_prod_config.mjs.
//
// Synthetic failure hooks for tests and smoke runs, keyed on the local
// part of a reserved example.com / example.org address:
//   bounce+…@example.com     → permanent failure (invalid_recipient)
//   transient+…@example.com  → transient failure (provider_5xx)
import type { MailTransport } from "./types";
import { MailTransportError } from "./types";

export const mockTransport: MailTransport = {
  name: "mock",
  async send(env, mail) {
    const local = mail.to.split("@")[0] ?? "";
    const domain = mail.to.split("@")[1] ?? "";
    if (/^example\.(com|org|net)$/.test(domain)) {
      if (local.startsWith("bounce")) throw new MailTransportError("invalid_recipient", true);
      if (local.startsWith("transient")) throw new MailTransportError("provider_5xx", false);
    }
    const id = `mock_${crypto.randomUUID()}`;
    await env
      .CONSUMER_DB!.prepare(
        "INSERT INTO mail_mock_outbox (id, idempotency_key, template, to_address, subject, text, html, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(id, mail.idempotencyKey, mail.template, mail.to, mail.subject, mail.text, mail.html, Math.floor(Date.now() / 1000))
      .run();
    return { providerMessageId: id };
  },
};
