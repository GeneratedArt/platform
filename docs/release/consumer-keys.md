# Keys and bot check for consumer accounts and kept pieces (#42, #43, #45, #46)

What the owner has to create, with no values. Use different values in staging and production. Until a key exists the routes that need it answer 503.

| Name | Format | Needed for | If it is lost |
|---|---|---|---|
| `PIECE_KEY_V1` | exactly 32 random bytes, base64 (44 characters) | opening and saving every kept piece; exports | every piece kept under it is unreadable for good |
| `SIGNAL_SALT` | at least 32 random characters | the kept number of new pieces | existing numbers stay; the same artwork kept again would get a different number |
| `EMAIL_CODE_KEY` | at least 32 random characters | sign-in and order-lookup codes | codes in flight stop working; people ask for a new one |
| `TURNSTILE_SECRET_KEY` | from Cloudflare | guest sessions, codes, lookup, support | create a new widget |

## Create

1. Generate `PIECE_KEY_V1` and `SIGNAL_SALT` inside the password vault, or with `openssl rand -base64 32` on a trusted machine, and **save them in the vault first**. Cloudflare never shows a secret again.
2. Set each at the prompt of `npx wrangler secret put <NAME> --env <env>`. Do not pass the value on the command line, and do not paste it in an issue, chat or CI log.
3. A second person confirms that the vault entry opens.
4. Record below who did it and when. Never the value, a part of it or a hash of it.

| Name | Staging: set on, by | Production: set on, by | Vault and second holder |
|---|---|---|---|
| `PIECE_KEY_V1` | not recorded | not recorded | not recorded |
| `SIGNAL_SALT` | not recorded | not recorded | not recorded |

**Never overwrite `PIECE_KEY_V1` or `SIGNAL_SALT` once a piece has been kept.**

## Rotate the piece key

1. Create `PIECE_KEY_V2` the same way. Leave `PIECE_KEY_V1` set.
2. From the next request, new pieces and exports are sealed with V2. Older pieces still open, because each object names its key.
3. V1 may be removed only when this returns 0 in the consumer database and every V1 export has expired: `SELECT COUNT(*) FROM piece_inputs WHERE key_version = 1`.

No job re-encrypts old pieces yet, so if V1 leaks, V2 protects only new ones. A third key needs a code change.

`SIGNAL_SALT` has no rotation. If it must change, raise `SALT_VERSION` in `src/consumer/number.ts` in the same deploy, so that each piece records which salt made its number.

## Turnstile

1. Create one widget per environment in Cloudflare and list the site's host names on it.
2. Set `TURNSTILE_SECRET_KEY` on the Worker.
3. Put the site key (public) in `turnstile_site_key`: `_config.yml` for production, `_config.staging.yml` for staging. The next build adds it to the pages and lets `/make/`, `/account/`, `/orders/` and `/support/` load `challenges.cloudflare.com`. No other page may.

Do both 2 and 3: with only one of them, guest sessions and codes stay closed. To switch it off, empty `turnstile_site_key`.
