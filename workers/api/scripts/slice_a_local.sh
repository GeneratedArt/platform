#!/usr/bin/env bash
# Slice A local stack (REL-608a #69, part 3): a wrangler dev Worker with the
# fake payment client, the mock supplier and the test hooks on, seeded with
# synthetic accounts. Local D1/R2 only; nothing remote is touched.
#
#   bash scripts/slice_a_local.sh STATE_DIR [N_ACCOUNTS]
#
# Leaves in STATE_DIR: seed.json, hooks.key and ops.key (random per run, never a real
# secret), wrangler-dev.log, wrangler.pid. The journey reads them through
# SLICE_A_STATE=STATE_DIR. Stop with: kill "$(cat STATE_DIR/wrangler.pid)".
set -euo pipefail
cd "$(dirname "$0")/.."
STATE="${1:?usage: slice_a_local.sh STATE_DIR [N]}"
N="${2:-3}"
PORT="${SLICE_A_PORT:-8787}"
mkdir -p "$STATE"
PERSIST="$STATE/wrangler-state"
# The seed inserts fixed synthetic identities, so a second run on the same
# local D1 fails on a UNIQUE constraint. FORCE=1 starts from empty local state.
if [[ -d "$PERSIST" ]]; then
  if [[ "${FORCE:-0}" != "1" ]]; then
    echo "slice_a_local: $PERSIST holds an earlier run; use a new STATE_DIR or FORCE=1 to start it empty" >&2
    exit 1
  fi
  rm -rf -- "${PERSIST:?}"
fi

rnd() { node -e 'process.stdout.write(require("crypto").randomBytes(+process.argv[1]).toString("hex"))' "$1"; }

# 1. .dev.vars: the CI mocks, then the commerce fakes and the hooks.
if [[ -e .dev.vars && "${FORCE:-0}" != "1" ]]; then
  echo "slice_a_local: .dev.vars exists; refusing to overwrite (FORCE=1 to replace)" >&2
  exit 1
fi
FORCE=1 bash ../../scripts/ci_dev_vars.sh .dev.vars >/dev/null
KEY="$(rnd 24)"
OPS="$(rnd 24)"
{
  echo "ENVIRONMENT=dev"
  echo "PAYMENT_PROVIDER=fake"
  echo "SUPPLIER=mock"
  echo "CHECKOUT_ENABLED=1"
  echo "CART_ENABLED=1"
  echo "TERMS_VERSION=0.1.0-draft"
  # The receipt template refuses a non-https status URL (order_receipt.ts).
  echo "SITE_ORIGIN=https://site.test"
  echo "PUBLIC_API_BASE=http://127.0.0.1:$PORT"
  echo "STRIPE_WEBHOOK_SECRET=whsec_local_$(rnd 16)"
  echo "SUPPLIER_TOKEN_KEY=$(rnd 24)"
  echo "TEST_HOOKS=1"
  echo "TEST_HOOKS_KEY=$KEY"
  # Ops queue (#67) for the journey's exception-artifact scan; random per run.
  echo "OPS_ACTION_TOKEN=$OPS"
  # Keep and proofs (REL-303/305/307/308) for the buyer journey's own piece:
  # random per run, synthetic, the mock master renderer.
  echo "CONSUMER_KEEP_ENABLED=1"
  echo "SIGNAL_SALT=$(rnd 32)"
  echo "PIECE_KEY_V1=$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))')"
  echo "PROOFS_ENABLED=1"
  echo "MASTER_RENDER_MOCK=1"
  # Order mail through the REL-110 adapter (#33) when the tree registers it:
  # the mock transport writes to the local mail_mock_outbox; synthetic
  # recipients only.
  echo "MAIL_TRANSPORT=mock"
  echo "MAIL_HMAC_KEY=$(rnd 32)"
  echo "MAIL_ALLOWED_RECIPIENT_DOMAINS=example.com,example.test"
  # A short hold for e2e/slice-a/workflow-engine.test.mjs, which waits it out.
  if [[ -n "${SLICE_A_HOLD_MINUTES:-}" ]]; then echo "ORDER_HOLD_MINUTES=$SLICE_A_HOLD_MINUTES"; fi
} >> .dev.vars
printf '%s' "$KEY" > "$STATE/hooks.key"
printf '%s' "$OPS" > "$STATE/ops.key"
chmod 600 "$STATE/hooks.key" "$STATE/ops.key"
if [[ -n "${SLICE_A_HOLD_MINUTES:-}" ]]; then printf '%s' "$SLICE_A_HOLD_MINUTES" > "$STATE/hold.minutes"; fi

# 2. Local D1: migrations, the staging catalogue, the seed.
npx wrangler d1 migrations apply DB --local --persist-to "$PERSIST" >/dev/null
npx wrangler d1 migrations apply CONSUMER_DB --local --persist-to "$PERSIST" >/dev/null
node --input-type=module -e 'import { readFileSync, writeFileSync } from "node:fs"; import { buildSql } from "./scripts/catalog_apply.mjs"; const d = JSON.parse(readFileSync("catalog/catalog.staging.json", "utf8")); delete d._comment; writeFileSync(process.argv[1], buildSql(d).join("\n") + "\n");' "$STATE/catalog.sql"
npx wrangler d1 execute CONSUMER_DB --local --persist-to "$PERSIST" --file "$STATE/catalog.sql" >/dev/null
node scripts/slice_a_seed.mjs "$STATE" "$N"
npx wrangler d1 execute CONSUMER_DB --local --persist-to "$PERSIST" --file "$STATE/seed.sql" >/dev/null

# 3. Local R2: each account's draft master.
for k in $(node -e 'for (const a of require(process.argv[1]).accounts) console.log(a.draftKey)' "$STATE/seed.json"); do
  npx wrangler r2 object put "generatedart-consumer-dev/$k" --local --persist-to "$PERSIST" --file "$STATE/master.png" --content-type image/png >/dev/null
done

# 4. Boot.
nohup npx wrangler dev --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" > "$STATE/wrangler-dev.log" 2>&1 &
echo $! > "$STATE/wrangler.pid"
for _ in $(seq 1 120); do
  if curl -fsS "http://127.0.0.1:$PORT/health" > "$STATE/health.json" 2>/dev/null; then
    echo "slice_a_local: up on 127.0.0.1:$PORT ($N synthetic accounts)"
    exit 0
  fi
  sleep 1
done
echo "slice_a_local: wrangler dev did not answer /health" >&2
tail -40 "$STATE/wrangler-dev.log" >&2
exit 1
