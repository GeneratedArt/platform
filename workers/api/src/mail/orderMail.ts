// The order mail seam (S07, src/orders/mailer.ts) over the REL-110 (#33)
// adapter. Registered from src/index.ts. S07's receipt drain and the
// shipped step call it with the message and the Worker env; it answers
// {ok:true} once the message is sent (now or earlier under the same key).
//
// Retries: S07 retries on its own schedule (lease, 5 attempts). sendMail
// dedupes on the idempotency key, so a retry would only replay a failed
// message; retryFailed lets it be sent again under the same key. A sent,
// in-flight or suppressed message is never sent twice.
import type { Env } from "../types";
import type { OrderMail } from "../orders/mailer";
import { sendMail, MailMisconfigured } from "./index";
import { getMessageByKey } from "../db/mail";

export async function orderMailAdapter(m: OrderMail, env?: Env): Promise<{ ok: boolean; code?: string }> {
  if (!env?.CONSUMER_DB) return { ok: false, code: "no_env" };
  try {
    const r = await sendMail(env, { template: m.template, to: m.to, params: m.params as unknown as Record<string, unknown>, idempotencyKey: m.idempotencyKey }, { retryFailed: true });
    if (r.status === "sent") return { ok: true };
    if (r.status === "replayed") {
      const row = await getMessageByKey(env.CONSUMER_DB, m.idempotencyKey);
      return row?.status === "sent" ? { ok: true } : { ok: false, code: row?.status === "queued" ? "in_flight" : (row?.status ?? "unknown") };
    }
    return { ok: false, code: r.status };
  } catch (e) {
    if (e instanceof MailMisconfigured) return { ok: false, code: "mail_unconfigured" };
    const msg = (e as Error).message ?? "";
    return { ok: false, code: /^(invalid_recipient|unknown_template|bad_param|unknown_param)/.test(msg) ? msg.split(":")[0] : "send_threw" };
  }
}
