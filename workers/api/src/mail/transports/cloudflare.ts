// Cloudflare Email Sending transport (REL-110 #33), through the `EMAIL`
// send binding. The owner chose it as the primary provider on 2026-12-23.
//
// Read in Cloudflare's reference on 2026-12-23 (email-service/api/
// send-emails/workers-api): the structured message, `{ messageId }` as the
// result, and errors that carry a `code` property. Not yet run against the
// real service. A display name must be an object: a plain string is an
// address only. Click and open tracking are not requested.
import type { MailTransport } from "./types";
import { MailTransportError } from "./types";

// The same message can never go through, here or at the fallback. Every
// other code (setup, plan, quota, rate, internal) is ours or the
// provider's to fix, so the fallback may still deliver.
const PERMANENT = new Set(["E_VALIDATION_ERROR", "E_RECIPIENT_SUPPRESSED"]);

export function mailbox(raw: string): string | { email: string; name: string } {
  const m = /^\s*(.*?)\s*<([^<>\s]+)>\s*$/.exec(raw);
  if (!m) return raw.trim();
  const name = m[1].replace(/^"(.*)"$/, "$1").trim();
  return name ? { email: m[2], name } : m[2];
}

export const cloudflareTransport: MailTransport = {
  name: "cloudflare",
  async send(env, mail) {
    const binding = env.EMAIL;
    if (!binding || typeof binding.send !== "function") {
      throw new MailTransportError("transport_unconfigured", false);
    }
    try {
      const res = await binding.send({
        from: mailbox(mail.from),
        to: mail.to,
        ...(mail.replyTo ? { replyTo: mailbox(mail.replyTo) } : {}),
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
      // Only the code is kept: the message can name the recipient.
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (!/^E_[A-Z_]{3,40}$/.test(code)) throw new MailTransportError("provider_error", false);
      throw new MailTransportError(code.toLowerCase(), PERMANENT.has(code));
    }
  },
};
