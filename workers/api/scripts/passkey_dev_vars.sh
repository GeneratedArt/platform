#!/usr/bin/env bash
# Appends the consumer sign-in and passkey vars to a CI .dev.vars written by
# scripts/ci_dev_vars.sh (REL-104 #88). Random keys; mocks only; local.
set -euo pipefail
OUT="${1:-.dev.vars}"
rnd() { node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))'; }
{
  echo "PASSKEYS_ENABLED=1"
  echo "WEBAUTHN_RP_ID=localhost"
  echo "WEBAUTHN_ORIGINS=http://localhost:5000"
  echo "MAIL_TRANSPORT=mock"
  echo "MAIL_HMAC_KEY=$(rnd)"
  echo "EMAIL_CODE_KEY=$(rnd)"
  echo "TURNSTILE_MOCK=1"
} >> "$OUT"
echo "passkey_dev_vars: appended consumer sign-in vars to $OUT"
