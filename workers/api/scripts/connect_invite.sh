#!/usr/bin/env bash
# REL-203 (#70) OPS: issue one wearable-connection invite code.
#
# Generates a random code, stores only its HMAC-SHA-256 under CONNECT_STATE_KEY (prefix
# "invite:") in connect_invites, and prints the code once to stdout for the person running
# the REL-212 (#31) test-user runbook to hand over. The code is never written to a file,
# a log or the database.
#
# Always passes --env: unlike grant_curator.sh, which can resolve the placeholder database
# when no environment is given, this script refuses to run without one.
#
# Usage:
#   CONNECT_STATE_KEY=<the environment's key> ./scripts/connect_invite.sh --env staging --provider google [--remote]
#   (--local is the default target; --remote is for the authorised operator only.)
set -euo pipefail

ENV_NAME=""; PROVIDER=""; TARGET="--local"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --env) ENV_NAME="${2:-}"; shift ;;
    --provider) PROVIDER="${2:-}"; shift ;;
    --remote) TARGET="--remote" ;;
    --local) TARGET="--local" ;;
    *) echo "unknown flag: $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$ENV_NAME" ] || { echo "--env is required (staging | production)" >&2; exit 2; }
[[ "$PROVIDER" =~ ^[a-z][a-z0-9_]{1,31}$ ]] || { echo "--provider must be a provider key, e.g. google" >&2; exit 2; }
[ "${#CONNECT_STATE_KEY}" -ge 32 ] 2>/dev/null || { echo "CONNECT_STATE_KEY (>= 32 characters) must be set in the environment" >&2; exit 2; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

read -r CODE HASH ID NOW < <(node -e '
const c = require("crypto");
const code = "GA-" + c.randomBytes(9).toString("base64url").toUpperCase().replace(/[^A-Z0-9]/g, "X");
const hash = c.createHmac("sha256", process.env.CONNECT_STATE_KEY).update("invite:" + code).digest("hex");
console.log(code, hash, "inv_" + c.randomBytes(12).toString("hex"), Math.floor(Date.now() / 1000));
')
npx wrangler d1 execute CONSUMER_DB --env "$ENV_NAME" "$TARGET" \
  --command "INSERT INTO connect_invites (id, provider, code_hash, created_at) VALUES ('$ID', '$PROVIDER', '$HASH', $NOW);" >/dev/null
echo "$CODE"
