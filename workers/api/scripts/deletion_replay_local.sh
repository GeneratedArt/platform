#!/usr/bin/env bash
# Local rehearsal of the deletion replay (REL-605, GeneratedArt/platform#80)
# on a real local D1 and R2 (Miniflare), as drill step 4 runs it. It starts from
# what a restore leaves (the deleted account back in D1, its ledger entry in
# R2), then replays and checks. Synthetic data; no Cloudflare account.
set -euo pipefail
cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
W="$(pwd)/node_modules/.bin/wrangler"
export CI=1 WRANGLER_SEND_METRICS=false
d1() { local st="$1"; shift; "$W" d1 "$@" --local --persist-to "$st" 2>/dev/null; }
count() { d1 "$1" execute CONSUMER_DB --json --command "SELECT COUNT(*) AS n FROM $2" | node -e 'let s="";process.stdin.on("data",(c)=>(s+=c)).on("end",()=>console.log(JSON.parse(s.slice(s.indexOf("[")))[0].results[0].n))'; }
expect() { if [[ "$2" == "$3" ]]; then echo "PASS $1"; else echo "FAIL $1: got $2, expected $3"; exit 1; fi; }

NOW="$(date +%s)"
AFTER="$(date -u -d "@$((NOW - 60))" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$((NOW - 60))" +%Y-%m-%dT%H:%M:%SZ)"
# The state a restore leaves: both accounts in D1, the ledger object in R2.
d1 "$TMP/st" migrations apply CONSUMER_DB >/dev/null
for a in gone stays; do
  d1 "$TMP/st" execute CONSUMER_DB --command "INSERT INTO accounts (id, kind, created_at, updated_at) VALUES ('acct_$a', 'member', $NOW, $NOW); INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES ('idn_$a', 'acct_$a', 'email', '$a@zz-synthetic.example', $NOW, $NOW); INSERT INTO sessions (id_hash, account_id, created_at, last_seen_at, expires_at) VALUES ('$(printf '%064d' 0 | sed "s/^..../$a/" | cut -c1-64)', 'acct_$a', $NOW, $NOW, $((NOW + 86400)));" >/dev/null
done
echo "{\"subject_kind\":\"account\",\"subject_id\":\"acct_gone\",\"deleted_at\":$NOW}" > "$TMP/entry.json"
"$W" r2 object put "generatedart-consumer-dev/ops/deletion-ledger/$(date -u +%Y/%m/%d)/account-acct_gone.json" --file "$TMP/entry.json" --local --persist-to "$TMP/st" --jurisdiction eu >/dev/null 2>&1

replay() { node scripts/replay_deletion_ledger.mjs --env local --persist-to "$TMP/st" --after "$AFTER" "$@"; }
code=0; replay || code=$?
expect "dry run reports the account is back (exit 1)" "$code" 1
expect "dry run deletes nothing" "$(count "$TMP/st" accounts)" 2
code=0; replay --execute || code=$?
expect "replay finishes (exit 0)" "$code" 0
for t in accounts identities sessions; do expect "$t: only the other account's row is left" "$(count "$TMP/st" "$t")" 1; done
expect "the ledger table holds the account again" "$(count "$TMP/st" "deletion_ledger WHERE subject_kind = 'account' AND subject_id = 'acct_gone'")" 1
code=0; replay || code=$?
expect "nothing is left to replay (exit 0)" "$code" 0
echo "deletion replay rehearsal: OK"
