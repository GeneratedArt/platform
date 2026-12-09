// Cloudflare Email Sending transport (REL-110 #33), through the `EMAIL`
// send binding.
//
// UNVERIFIED (grade B): the structured `send({from, to, subject, text,
// html})` shape is taken from search excerpts of the beta Email Sending
// docs. REL-004a (#25) re-reads the docs; if the binding only accepts a
// raw MIME `EmailMessage`, only this file changes. Click and open tracking
// are not requested.
import type { MailTransport } from "./types";
import { MailTransportError } from "./types";

export const cloudflareTransport: MailTransport = {
  name: "cloudflare",
  async send(env, mail) {
    const binding = env.EMAIL;
    if (!binding || typeof binding.send !== "function") {
      throw new MailTransportError("transport_unconfigured", false);
    }
    try {
      const res = await binding.send({
        from: mail.from,
        to: mail.to,
        replyTo: mail.replyTo,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        headers: { "X-Entity-Ref-ID": mail.idempotencyKey },
      });
      const id = (res && typeof res === "object" && "messageId" in res && typeof res.messageId === "string")
        ? res.messageId
        : `cf_${crypto.randomUUID()}`;
      return { providerMessageId: id };
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      // Recipient and content rejections are permanent; everything else
      // (rate, quota, internal) is retried / falls back.
      if (/recipient|address|invalid/.test(msg)) throw new MailTransportError("invalid_recipient", true);
      throw new MailTransportError("provider_error", false);
    }
  },
};
