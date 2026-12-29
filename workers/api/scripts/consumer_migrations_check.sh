#!/usr/bin/env bash
# Applies workers/api/migrations-consumer/ to a throwaway local D1 through
# wrangler (the real D1/SQLite engine, not the node:sqlite shim used by the
# unit tests), checks the constraints REL-101 (#32) relies on, runs every
# down file in reverse order, and checks that no table is left.
#
# Local only: a temporary wrangler config with a placeholder database id
# and --persist-to a temp directory. No Cloudflare account is touched and
# workers/api/wrangler.toml (owned by REL-002 #23) is not read or edited.
#
# Usage: bash scripts/consumer_migrations_check.sh
set -euo pipefail
cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp -r migrations-consumer "$TMP/migrations-consumer"
cat > "$TMP/wrangler.toml" <<TOML
name = "consumer-migrations-check"
main = "noop.js"
compatibility_date = "2026-04-01"
[[d1_databases]]
binding = "CONSUMER_DB"
database_name = "consumer-check"
database_id = "local-consumer-check"
migrations_dir = "migrations-consumer"
TOML
echo "export default {}" > "$TMP/noop.js"
W="$(pwd)/node_modules/.bin/wrangler"
run() { (cd "$TMP" && CI=1 "$W" d1 "$@" --local --persist-to "$TMP/state" 2>&1); }
sql() { run execute CONSUMER_DB --json --command "$1"; }

run migrations apply CONSUMER_DB | tail -n 5
fail=0
expect_fail() {
  local label="$1" stmt="$2" pat="$3"
  if out="$(sql "$stmt")"; then
    echo "FAIL  $label: statement succeeded"; fail=1
  elif grep -qi "$pat" <<<"$out"; then
    echo "PASS  $label"
  else
    echo "FAIL  $label: unexpected error"; echo "$out" | tail -n 3; fail=1
  fi
}
expect_ok() {
  local label="$1" stmt="$2"
  if sql "$stmt" >/dev/null; then echo "PASS  $label"; else echo "FAIL  $label"; fail=1; fi
}

expect_ok   "seed account" "INSERT INTO accounts (id,kind,created_at,updated_at) VALUES ('a1','member',1,1); INSERT INTO identities (id,account_id,type,subject,created_at) VALUES ('i1','a1','email','visitor@example.com',1); INSERT INTO sessions (id_hash,account_id,created_at,last_seen_at,expires_at,revoked_at) VALUES ('h1','a1',1,1,9999999999,NULL);"
expect_fail "identities (type, subject) unique" "INSERT INTO identities (id,account_id,type,subject,created_at) VALUES ('i2','a1','email','visitor@example.com',1);" "UNIQUE"
expect_fail "accounts.kind CHECK" "INSERT INTO accounts (id,kind,created_at,updated_at) VALUES ('a2','admin',1,1);" "CHECK"
expect_ok   "delete account" "DELETE FROM accounts WHERE id='a1';"
left="$(sql "SELECT (SELECT COUNT(*) FROM identities) + (SELECT COUNT(*) FROM sessions) AS n;")"
if grep -q '"n": 0' <<<"$left"; then echo "PASS  cascade removes identities and sessions"; else echo "FAIL  cascade"; echo "$left"; fail=1; fi

# REL-203 (#70): one open connect attempt per account and provider; no token column.
if [ -f migrations-consumer/0007_connect.sql ]; then
  expect_ok   "seed connect attempt" "INSERT INTO accounts (id,kind,created_at,updated_at) VALUES ('c1','guest',1,1); INSERT INTO connect_attempts (id,account_id,session_id_hash,provider,state_hash,status,return_to,scopes_requested,consent_event_id,created_at,expires_at) VALUES ('x1','c1','s','mock','h1','started','make','[]','e',1,601);"
  expect_fail "second open attempt for one provider" "INSERT INTO connect_attempts (id,account_id,session_id_hash,provider,state_hash,status,return_to,scopes_requested,consent_event_id,created_at,expires_at) VALUES ('x2','c1','s','mock','h2','returned','make','[]','e',1,601);" "UNIQUE"
  expect_fail "connect_attempts.status CHECK" "INSERT INTO connect_attempts (id,account_id,session_id_hash,provider,state_hash,status,return_to,scopes_requested,consent_event_id,created_at,expires_at) VALUES ('x3','c1','s','mock','h3','stored','make','[]','e',1,601);" "CHECK"
  cols="$(sql "SELECT group_concat(name) AS c FROM pragma_table_info('connect_attempts');")"
  if grep -qiE 'token\b|access_token|refresh|verifier|\bcode\b|email|device' <<<"$(grep -o '"c": "[^"]*"' <<<"$cols")"; then echo "FAIL  connect_attempts has a secret-shaped column"; fail=1; else echo "PASS  connect_attempts has no code, verifier or token column"; fi
  expect_ok   "delete connect account" "DELETE FROM accounts WHERE id='c1';"
fi

# REL-302 (#44): consent_events is append-only on real D1 too.
if [ -f migrations-consumer/0006_consent.sql ]; then
  expect_ok   "seed consent event" "INSERT INTO consent_principals (id, account_id, created_at) VALUES ('p1', NULL, 1); INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at) VALUES ('e1','p1','keep_recipe','given','v','h','en',1,'[]','\"\"',1);"
  expect_fail "consent_events UPDATE aborts" "UPDATE consent_events SET purpose = 'make_artwork';" "append-only"
  expect_fail "consent_events DELETE aborts" "DELETE FROM consent_events;" "append-only"
  expect_fail "second withdrawal of one event" "INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, supersedes_id, created_at) VALUES ('w1','p1','keep_recipe','withdrawn','v','h','en',1,'[]','\"\"','e1',2), ('w2','p1','keep_recipe','withdrawn','v','h','en',1,'[]','\"\"','e1',3);" "UNIQUE"
fi

# REL-207 (#73): one append-only disconnect record per attempt.
if [ -f migrations-consumer/0016_connect_disconnect.sql ]; then
  expect_ok   "seed connection event" "INSERT INTO consent_principals (id, account_id, created_at) VALUES ('p7', NULL, 1); INSERT INTO connection_events VALUES ('ce1','p7','att1','connection_revoked','mock','keep',0,'user_disconnect',1);"
  expect_fail "second connection event for one attempt" "INSERT INTO connection_events VALUES ('ce2','p7','att1','connection_revoked','mock','delete',0,'user_disconnect',2);" "UNIQUE"
  expect_fail "connection_events.choice CHECK" "INSERT INTO connection_events VALUES ('ce3','p7','att3','connection_revoked','mock','maybe',0,'user_disconnect',2);" "CHECK"
  expect_fail "connection_events UPDATE aborts" "UPDATE connection_events SET choice = 'delete';" "append-only"
  expect_fail "connection_events DELETE aborts" "DELETE FROM connection_events;" "append-only"
fi

# Down files, newest first.
for f in $(ls migrations-consumer/down/*.down.sql | sort -r); do
  run execute CONSUMER_DB --file "$f" >/dev/null
done
tables="$(sql "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations';")"
if grep -q '"name"' <<<"$tables"; then echo "FAIL  down files leave tables:"; echo "$tables"; fail=1; else echo "PASS  down files leave no table"; fi
exit $fail
