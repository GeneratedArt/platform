# Order notices (REL-505, #84)

Five notices besides receipt, shipped and cancelled: `order_in_production`,
`order_delivered`, `order_delivery_check`, `order_issue_action_needed` and
`order_reprint_started`.

- **Write.** Each row goes into `notifications` in the same D1 batch as the state change that causes it: a status transition, the shipped step, an address attention or a reprint job. The batch is guarded on that change applying. `dedupe_key` is unique, so duplicate or out-of-order supplier callbacks add no rows.
- **Send.** The `notify_drain` cron runs every minute. It claims a row (`sending`, 10 min lease), then sends it through the registered order mailer (#33), using the dedupe key as the idempotency key.
- **Superseded at send time.** These rows are not sent and become `suppressed`:
  - `in_production` once the order has shipped
  - a print's delivery check once that print is confirmed delivered, a reprint of it is on its way, or the order has ended; each reprint has its own check
  - action-needed once the address attention is resolved
  - any row more than 24 h past its time (`stale`)
- **Retries.** Backoff is 60·2^n s. After 5 failures the row is `failed` and the `notification_failed:{kind}` alert fires. A `suppressed` answer from the mailer is final.
- **No mailer registered.** Rows stay `pending` and send once one is registered.

| Setting | Meaning |
| --- | --- |
| `NOTIFY_KINDS_DISABLED` | Comma list of kinds to skip. Matching rows are marked `suppressed` with reason `disabled`. This is the rollback for one kind. |
| `DELIVERY_CHECK_DELAY_DAYS` | Days after the latest delivery estimate before the check is sent. The default is 3 and the allowed range is 0–30. |

**Re-send.** The workbench `resend_mail` action with `mail_kind` set to a notice kind writes a new row under `…:resend:{audit_id}`. The row is audited and replay-safe.

**Rollback.** Set `NOTIFY_KINDS_DISABLED` to all five kinds. The table is additive, and `down/0044` drops it.

## Transport (S06, #33 / #189)

The drain calls the registered order mailer as `send(mail, env)`. With #189 that mailer is `orderMailAdapter`, and the drain treats its codes as follows:
- `suppressed`: final.
- `mail_unconfigured` and `no_env`: the row stays pending, without using an attempt.
- `unknown_template`, `bad_param`, `unknown_param` and `invalid_recipient`: the row is marked failed at once and an alert fires.
- Any other code: retried with backoff.

The five templates are in `src/notify/templateDefs.ts` (`NOTICE_TEMPLATE_DEFS`), in the registry's `TemplateDef` shape. S06 adds them to `TEMPLATES` in `src/mail/templates/registry.ts`.
