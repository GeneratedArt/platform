#!/usr/bin/env bash
# Local rehearsal of the nightly consumer backup and drill step 1 (REL-605,
# GeneratedArt/platform#80): migrate a throwaway local D1, seed synthetic
# rows, export it with `wrangler d1 export` (the same command and format the
# backup uses), build the manifest, import the export into a FRESH database
# and check per-table counts against the manifest. Touches no account and
# no developer state; all data is synthetic (zz-synthetic.example).
set -euo pipefail
cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
W="$(pwd)/node_modules/.bin/wrangler"
OUT="${1:-$TMP/out}"
mkdir -p "$OUT"
cp -r migrations-consumer "$TMP/migrations-consumer"
cat > "$TMP/wrangler.toml" <<TOML
name = "consumer-backup-rehearsal"
main = "noop.js"
compatibility_date = "2026-04-01"
[[d1_databases]]
binding = "CONSUMER_DB"
database_name = "consumer-backup-rehearsal"
database_id = "local-consumer-backup-rehearsal"
migrations_dir = "migrations-consumer"
TOML
echo "export default {}" > "$TMP/noop.js"
# State stays inside $TMP (.wrangler/state there): `d1 export` takes no --persist-to.
d1() { (cd "$TMP" && CI=1 "$W" d1 "$@" --local 2>/dev/null); }

STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
d1 migrations apply CONSUMER_DB >/dev/null
node -e '
  const now = 1765000000; const rows = [];
  for (let i = 0; i < 25; i++) {
    const id = `acct_synth_${String(i).padStart(3, "0")}`;
    rows.push(`INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (\x27${id}\x27, \x27${i % 3 ? "guest" : "member"}\x27, ${now + i}, ${now + i});`);
    if (i % 3 === 0) rows.push(`INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (\x27idn_${i}\x27, \x27${id}\x27, \x27email\x27, \x27user${i}@zz-synthetic.example\x27, ${now}, ${now});`);
    rows.push(`INSERT INTO sessions (id_hash, account_id, created_at, last_seen_at, expires_at) VALUES (\x27${"0".repeat(60)}${String(i).padStart(4, "0")}\x27, \x27${id}\x27, ${now}, ${now}, ${now + 86400});`);
  }
  require("fs").writeFileSync(process.argv[1], rows.join("\n") + "\n");
' "$TMP/seed.sql"
d1 execute CONSUMER_DB --file "$TMP/seed.sql" >/dev/null
d1 export CONSUMER_DB --output "$OUT/export.sql" >/dev/null
node scripts/backup_manifest.mjs build --export "$OUT/export.sql" --out "$OUT/manifest.json" --database CONSUMER_DB --env local --started "$STARTED"

# Drill step 1: import into a fresh database (here a new SQLite file; in
# staging a new EU D1, see scripts/restore_drill.sh) and compare.
node -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[2]);
  db.exec(require("fs").readFileSync(process.argv[1], "utf8"));
  db.close();
' "$OUT/export.sql" "$OUT/restored.sqlite"
node scripts/backup_manifest.mjs verify --export "$OUT/export.sql" --manifest "$OUT/manifest.json" --db "sqlite:$OUT/restored.sqlite"
