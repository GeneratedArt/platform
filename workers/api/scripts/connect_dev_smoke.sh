#!/usr/bin/env bash
# REL-203 (#70): runs scripts/smoke_connect.mjs against `wrangler dev` with CONNECT_MOCK=1.
#
# Uses a temporary wrangler config (like consumer_migrations_check.sh) so workers/api/wrangler.toml,
# owned by REL-002 (#23), is neither read for bindings nor edited. Local state only, in a temp
# directory; no Cloudflare account is touched. All values are local test values.
set -euo pipefail
cd "$(dirname "$0")/.."
API="$(pwd)"
TMP="$(mktemp -d)"
PORT="${PORT:-8788}"
cleanup() {
  if [ -n "${PID:-}" ]; then
    pkill -TERM -P "$PID" 2>/dev/null || true
    kill "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64url"))')"
cat > "$TMP/wrangler.toml" <<TOML
name = "connect-dev-smoke"
main = "$API/src/index.ts"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]
[[rules]]
type = "Text"
globs = ["**/p5.min.js", "**/three.min.js"]
fallthrough = true
[[d1_databases]]
binding = "DB"
database_name = "maker-smoke"
database_id = "local-maker-smoke"
migrations_dir = "$API/migrations"
[[d1_databases]]
binding = "CONSUMER_DB"
database_name = "consumer-smoke"
database_id = "local-consumer-smoke"
migrations_dir = "$API/migrations-consumer"
[[kv_namespaces]]
binding = "SESSIONS"
id = "local-smoke-sessions"
[[kv_namespaces]]
binding = "RATE_LIMIT"
id = "local-smoke-rate-limit"
[vars]
ALLOWED_ORIGINS = "http://localhost:4000"
COOKIE_DOMAIN = "localhost"
JWT_SECRET = "local-smoke-jwt-secret-0123456789abcdef0123"
TURNSTILE_MOCK = "1"
MAIL_TRANSPORT = "mock"
MAIL_HMAC_KEY = "local-smoke-mail-hmac-key-0123456789abcdef"
CONNECT_MOCK = "1"
CONNECT_STATE_KEY = "$KEY"
CONNECT_RETURN_ORIGIN = "http://localhost:4000"
CONNECT_CALLBACK_BASE = "http://127.0.0.1:$PORT"
TOML
W="$API/node_modules/.bin/wrangler"
(cd "$TMP" && CI=1 "$W" d1 migrations apply CONSUMER_DB --local --persist-to "$TMP/state" >/dev/null)
if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
  echo "port $PORT is already serving; stop that server or set PORT" >&2; exit 2
fi
(cd "$TMP" && CI=1 exec "$W" dev --port "$PORT" --ip 127.0.0.1 --persist-to "$TMP/state" >"$TMP/dev.log" 2>&1) &
PID=$!
for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
status=0
BASE="http://127.0.0.1:$PORT" ORIGIN="http://localhost:4000" node scripts/smoke_connect.mjs || status=$?
# Leak check on the dev log: no flow cookie, code or bearer token value is printed.
if grep -Eq "mt\.[A-Za-z0-9_-]{8,}\.[0-9a-f]{64}|mc\.[A-Za-z0-9_-]+\.[0-9a-f]{64}|__Host-ga_cx=[A-Za-z0-9_-]" "$TMP/dev.log"; then
  echo "FAIL  a code, token or flow cookie appears in the wrangler dev log"; status=1
else
  echo "PASS  wrangler dev log holds no code, token or flow cookie"
fi
exit $status
