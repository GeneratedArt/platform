# Mail: sending domain, DNS and delivery check (REL-110 #33)

The primary provider is chosen; nothing is set up yet. "Not recorded" means nobody has read or chosen the value; do not fill it from memory. No secret value belongs in this file.

## Decisions (owner, #26)

| Decision | Value |
|---|---|
| Sending subdomain (never the apex) | not recorded |
| Primary provider (`MAIL_TRANSPORT`) | `cloudflare`: Cloudflare Email Sending (owner, 2026-12-23) |
| Fallback provider (`MAIL_FALLBACK_TRANSPORT`) | not recorded |
| From and reply-to addresses (`MAIL_FROM`, `MAIL_REPLY_TO`) | not recorded |
| How long a suppressed address stays suppressed | not recorded |

## DNS before the change

Read these first and paste the answers, so that a rollback has something to go back to. Apex records are not changed.

| Name | Type | Value | Read on, by |
|---|---|---|---|
| apex | MX | not recorded | |
| apex | TXT (SPF) | not recorded | |
| `_dmarc` | TXT | not recorded | |
| known DKIM selectors | TXT or CNAME | not recorded | |

Cloudflare adds a DMARC record with `p=reject` on the domain being onboarded when it has none. Onboard the subdomain, never the apex, where it would cover every other sender too.

## DNS after the change

| Name | Type | Value | Added on, by |
|---|---|---|---|
| `cf-bounce.<subdomain>` | MX, three records | not recorded | |
| `cf-bounce.<subdomain>` | TXT (SPF) | not recorded | |
| `cf-bounce._domainkey.<subdomain>` | TXT (DKIM) | not recorded | |
| `_dmarc.<subdomain>` | TXT | not recorded | |

Cloudflare creates these when the subdomain is onboarded; copy the values from its settings page.

Rollback: remove these rows' records and set `MAIL_TRANSPORT` back.

## Worker settings

| Setting | Kind | Note |
|---|---|---|
| `MAIL_TRANSPORT`, `MAIL_FALLBACK_TRANSPORT`, `MAIL_FROM`, `MAIL_REPLY_TO` | var | `mock` is refused in production |
| `MAIL_ALLOWED_RECIPIENT_DOMAINS` | var, staging only | other recipients are refused |
| `MAIL_HTTP_ENDPOINT` | var | `http` transport only |
| `EMAIL` | `send_email` binding | `cloudflare` transport only |
| `mail-events` | queue consumer | bounces and complaints from Cloudflare |
| `MAIL_HMAC_KEY` | secret | at least 32 characters. Changing it makes every stored suppression unmatched, so do not rotate it without re-keying them |
| `MAIL_HTTP_API_KEY`, `MAIL_WEBHOOK_SECRET` | secret | fallback provider only |

Turn the provider's open and click tracking off: the links in order mail carry access tokens.

## Turning Cloudflare on (OPS)

Not run yet. Source: Cloudflare's Email Service and Queues reference, read 2026-12-23.

1. The account needs the Workers Paid plan. On the free plan mail goes only to addresses verified in the account. New accounts also start with a low daily limit that Cloudflare does not publish; ask for a higher one before launch.
2. Onboard the sending subdomain under Email Sending, and turn **Email preview** off. It is on by default and keeps each message's content, sign-in codes included, for about seven days.
3. Create the queues and the subscription, once per environment:

   ```bash
   npx wrangler queues create mail-events-staging
   ```

   ```bash
   npx wrangler queues create mail-events-staging-dead
   ```

   ```bash
   npx wrangler queues subscription create mail-events-staging --source email.sending --events message.bounced,message.complained --zone-id <zone id> --domain <sending subdomain>
   ```

4. Add to `wrangler.toml`. It is not there yet because a deploy fails when the queue does not exist:

   ```toml
   [[env.staging.send_email]]
   name = "EMAIL"

   [[env.staging.queues.consumers]]
   queue             = "mail-events-staging"
   max_retries       = 10
   dead_letter_queue = "mail-events-staging-dead"
   ```

5. Set `MAIL_TRANSPORT = "cloudflare"` and `MAIL_FROM`, then run the checks below.

**Bounces and complaints.** `src/mail/queue.ts` reads the queue. A hard bounce or a complaint puts the address, as an HMAC, on our suppression list; a soft bounce does not. Cloudflare keeps a list of its own as well, so releasing a person means removing them from both.

**Fallback.** `src/mail/events.ts` still uses a placeholder webhook format that no real provider sends. It has to be replaced once a fallback is chosen.

## Staging delivery check

Use a team mailbox on an allowed domain, never a customer's.

| Check | Result | Date, by |
|---|---|---|
| Sign-in code arrives; SPF, DKIM and DMARC pass in the received headers | not run | |
| The message has text and HTML parts, no remote image, no rewritten link | not run | |
| A hard bounce is recorded and the next send answers `suppressed` | not run | |
| Primary switched off: the fallback delivers one message, not two | not run | |
