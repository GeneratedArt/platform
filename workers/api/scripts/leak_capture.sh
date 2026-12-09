#!/usr/bin/env bash
# Collect leak-scan captures from a local wrangler dev run
# (REL-510a, GeneratedArt/platform#40).
#   scripts/leak_capture.sh <captureDir> <workerLogFile>
# Reads only local Miniflare state under .wrangler/state; no account access.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="$1"; LOG="$2"
mkdir -p "$DIR"
cp "$LOG" "$DIR/worker.log"
npx wrangler d1 export DB --local --output "$DIR/maker.sql" >/dev/null 2>&1 || echo "-- maker export failed" > "$DIR/maker.sql"
npx wrangler d1 export CONSUMER_DB --local --output "$DIR/consumer.sql" >/dev/null 2>&1 || rm -f "$DIR/consumer.sql"
STATE=".wrangler/state/v3"
# R2 and KV: Miniflare keeps keys in per-namespace SQLite metadata stores.
dump_keys() {
  local root="$1" out="$2"
  : > "$out"
  if [[ -d "$root" ]]; then
    find "$root" -name '*.sqlite' -print0 | while IFS= read -r -d '' db; do
      node -e '
        const { DatabaseSync } = require("node:sqlite");
        const db = new DatabaseSync(process.argv[1], { readOnly: true });
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type=\"table\" AND name IN (\"_mf_objects\",\"_mf_entries\")").all();
        for (const { name } of t) for (const r of db.prepare(`SELECT key FROM ${name}`).all()) console.log(r.key);
      ' "$db" >> "$out" 2>/dev/null || true
    done
  fi
}
dump_keys "$STATE/r2" "$DIR/r2_keys.txt"
dump_keys "$STATE/kv" "$DIR/kv_keys.txt"
echo "leak_capture: $(ls "$DIR" | tr '\n' ' ')"
