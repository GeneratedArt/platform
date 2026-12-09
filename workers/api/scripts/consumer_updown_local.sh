#!/usr/bin/env bash
# Generic up -> down -> up rehearsal of every consumer migration on a
# throwaway local D1 (REL-003, GeneratedArt/platform#24). Uses the real
# wrangler/D1 engine with --persist-to a temp directory; touches no account
# and no developer state. Fails if the schema after up/down/up differs from
# a single up, or if down leaves any table behind.
set -euo pipefail
cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
W="$(pwd)/node_modules/.bin/wrangler"
cp -r migrations-consumer "$TMP/migrations-consumer"
cat > "$TMP/wrangler.toml" <<TOML
name = "consumer-updown"
main = "noop.js"
compatibility_date = "2026-04-01"
[[d1_databases]]
binding = "CONSUMER_DB"
database_name = "consumer-updown"
database_id = "local-consumer-updown"
migrations_dir = "migrations-consumer"
TOML
echo "export default {}" > "$TMP/noop.js"
d1() { (cd "$TMP" && CI=1 "$W" d1 "$@" --local --persist-to "$TMP/state" 2>/dev/null); }
schema() { d1 execute CONSUMER_DB --json --command "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(JSON.parse(s)[0].results)))'; }

d1 migrations apply CONSUMER_DB >/dev/null
ONCE="$(schema)"
for f in $(ls "$TMP"/migrations-consumer/down/*.down.sql | sort -r); do d1 execute CONSUMER_DB --file "$f" >/dev/null; done
LEFT="$(schema)"
if [[ "$LEFT" != "[]" ]]; then echo "consumer_updown: down files left objects: $LEFT" >&2; exit 1; fi
d1 execute CONSUMER_DB --command "DELETE FROM d1_migrations" >/dev/null
d1 migrations apply CONSUMER_DB >/dev/null
AGAIN="$(schema)"
if [[ "$ONCE" != "$AGAIN" ]]; then echo "consumer_updown: schema after up/down/up differs from a single up" >&2; exit 1; fi
echo "consumer_updown: $(ls migrations-consumer/*.sql | wc -l | tr -d ' ') migration(s) up -> down -> up OK ($(node -e "console.log(JSON.parse(process.argv[1]).length)" "$ONCE") objects)"
