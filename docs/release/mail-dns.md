# Mail: sending domain, DNS and delivery check (REL-110 #33)

Nothing here is set up yet. "Not recorded" means nobody has read or chosen the value; do not fill it from memory. No secret value belongs in this file.

## Decisions (owner, #26)

| Decision | Value |
|---|---|
| Sending subdomain (never the apex) | not recorded |
| Primary provider (`MAIL_TRANSPORT`) | not recorded |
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

A provider may offer to add a DMARC record with `p=reject` when there is none. Decline that until every existing sender of the domain is listed above: it would cover them too.

## DNS after the change

| Name | Type | Value | Added on, by |
|---|---|---|---|
| sending subdomain | TXT (SPF) | not recorded | |
| DKIM on the subdomain | TXT or CNAME | not recorded | |
| DMARC on the subdomain | TXT | not recorded | |
| return path, if the provider needs one | CNAME or MX | not recorded | |

Rollback: remove these rows' records and set `MAIL_TRANSPORT` back.

## Worker settings

| Setting | Kind | Note |
|---|---|---|
| `MAIL_TRANSPORT`, `MAIL_FALLBACK_TRANSPORT`, `MAIL_FROM`, `MAIL_REPLY_TO` | var | `mock` is refused in production |
| `MAIL_ALLOWED_RECIPIENT_DOMAINS` | var, staging only | other recipients are refused |
| `MAIL_HTTP_ENDPOINT` | var | `http` transport only |
| `EMAIL` | binding | `cloudflare` transport only |
| `MAIL_HMAC_KEY` | secret | at least 32 characters. Changing it makes every stored suppression unmatched, so do not rotate it without re-keying them |
| `MAIL_HTTP_API_KEY`, `MAIL_WEBHOOK_SECRET` | secret | from the provider |

Turn the provider's open and click tracking off: the links in order mail carry access tokens.

**Still to build once a provider is chosen:** its own webhook signature check and event format. `src/mail/events.ts` uses a neutral placeholder scheme that no real provider sends, so bounces do not reach the suppression list until then.

## Staging delivery check

Use a team mailbox on an allowed domain, never a customer's.

| Check | Result | Date, by |
|---|---|---|
| Sign-in code arrives; SPF, DKIM and DMARC pass in the received headers | not run | |
| The message has text and HTML parts, no remote image, no rewritten link | not run | |
| A hard bounce is recorded and the next send answers `suppressed` | not run | |
| Primary switched off: the fallback delivers one message, not two | not run | |
