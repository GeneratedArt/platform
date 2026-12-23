#!/usr/bin/env bash
# Restore drill, STAGING ONLY (REL-605, GeneratedArt/platform#80).
#
#   DRILL_OPERATOR="name" bash scripts/restore_drill.sh --env staging --t1 <ISO> [--t2 <ISO>] [--fresh-db NAME] [--execute]
#
# Dry-run by default: prints every command and writes nothing. --execute runs
# them against staging (synthetic data only) and writes
# docs/release/restore-drill-YYYY-MM-DD.md with the bookmarks, timings and the
# operator. Refuses any --env other than staging.
#
# Steps (from #80): 1 import last night's export into a fresh EU D1 and
# compare counts with the manifest; 2 create a synthetic paid order and note
# T1/T2; 3 time-travel restore to T1 and record the undo bookmark; 4 replay
# the deletion ledger after T1; 5 run the sweeper (then the ledger match);
# 6 one supplier order per job and one payment per order; 7 ordered masters
# present with the snapshot sha256; 8 repeat 3-7 for T2; 9 record RPO/RTO.
# Steps 2 and 5-7 need REL-400..407a; until those land they are
# printed as PENDING with their issue and the drill record says so.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV=""; T1=""; T2=""; FRESH=""; EXECUTE=0; EXPORT_DIR=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env) ENV="$2"; shift 2 ;;
    --t1) T1="$2"; shift 2 ;;
    --t2) T2="$2"; shift 2 ;;
    --fresh-db) FRESH="$2"; shift 2 ;;
    --export-dir) EXPORT_DIR="$2"; shift 2 ;;
    --execute) EXECUTE=1; shift ;;
    *) echo "restore_drill: unknown argument $1" >&2; exit 2 ;;
  esac
done
if [[ "$ENV" != "staging" ]]; then
  echo "restore_drill: refuses --env '${ENV:-<none>}'; this drill runs against staging only" >&2
  exit 2
fi
[[ -n "$T1" ]] || { echo "restore_drill: --t1 <ISO timestamp> is required" >&2; exit 2; }
if [[ $EXECUTE -eq 1 && -z "${DRILL_OPERATOR:-}" ]]; then echo "restore_drill: set DRILL_OPERATOR to the person running it" >&2; exit 2; fi
if grep -q 'staging-pending-' wrangler.toml && [[ $EXECUTE -eq 1 ]]; then
  echo "restore_drill: staging D1 ids are still placeholders (staging-pending-*); create staging first (#23)" >&2; exit 2
fi
DAY="$(date -u +%Y-%m-%d)"
FRESH="${FRESH:-generatedart-consumer-drill-${DAY//-/}}"
EXPORT_DIR="${EXPORT_DIR:-$(mktemp -d)}"
W="npx wrangler"
LOG=()
step() { echo; echo "== $*"; LOG+=("$*"); }
run() {
  echo "+ $*"
  if [[ $EXECUTE -eq 1 ]]; then "$@"; fi
}
pending() { echo "PENDING: $*"; LOG+=("PENDING: $*"); }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

START="$(now)"
step "1. export staging CONSUMER_DB, build manifest, import into fresh EU D1 '$FRESH', compare counts"
run $W d1 export CONSUMER_DB --env staging --remote --output "$EXPORT_DIR/export.sql"
run node scripts/backup_manifest.mjs build --export "$EXPORT_DIR/export.sql" --out "$EXPORT_DIR/manifest.json" --database CONSUMER_DB --env staging
echo "  (create once, by the operator: $W d1 create $FRESH --jurisdiction eu)"
run $W d1 execute "$FRESH" --env staging --remote --file "$EXPORT_DIR/export.sql"
run node scripts/backup_manifest.mjs verify --export "$EXPORT_DIR/export.sql" --manifest "$EXPORT_DIR/manifest.json" --db "d1:$FRESH:staging"

step "2. synthetic paid order; note T1 (paid, before submission) and T2 (after supplier order)"
pending "needs checkout with the fake/sandbox payment client and test hooks (#59, #60, #69)"

BOOKMARKS=()
for T in "$T1" ${T2:+"$T2"}; do
  step "3. time-travel: bookmark at $T, restore CONSUMER_DB to it, keep the undo bookmark"
  run $W d1 time-travel info CONSUMER_DB --env staging --timestamp "$T" --json
  if [[ $EXECUTE -eq 1 ]]; then
    OUT="$($W d1 time-travel restore CONSUMER_DB --env staging --timestamp "$T" --json)"
    echo "$OUT"
    BOOKMARKS+=("$T: $(node -e 'try{const j=JSON.parse(process.argv[1]);console.log(`bookmark ${j.bookmark ?? "?"}, undo ${j.previous_bookmark ?? j.undo_bookmark ?? "?"}`)}catch{console.log("see output")}' "$OUT")")
  else
    echo "+ $W d1 time-travel restore CONSUMER_DB --env staging --timestamp $T --json"
  fi
  step "4. replay the deletion ledger for entries after $T"
  # Exit 1 of the first call means rows are back, which is what the drill has to
  # show; of the second, that something is still there or an order needs a look.
  run node scripts/replay_deletion_ledger.mjs --env staging --after "$T" || [[ $? -eq 1 ]]
  if ! run node scripts/replay_deletion_ledger.mjs --env staging --after "$T" --execute; then pending "the replay left something to look at (see its output)"; fi
  step "5. run the sweeper, then the ledger match"
  pending "sweeper (#64) via POST /v1/internal/test/tick (#69); ledger match (#79)"
  step "6. one supplier order per job, one successful payment per order"
  pending "supplier lookup by reference (#62) and payment sandbox listing (#60)"
  step "7. every non-terminal order's ordered master exists with the snapshot sha256"
  pending "print masters (#53)"
done
END="$(now)"

step "9. record"
REC="../../docs/release/restore-drill-$DAY.md"
if [[ $EXECUTE -eq 1 ]]; then
  {
    echo "# Restore drill $DAY (staging)"
    echo
    echo "- Operator: $DRILL_OPERATOR"
    echo "- Commit: $(git rev-parse HEAD)"
    echo "- Started $START, finished $END (RTO is the restore-to-verified span below)"
    echo "- Restore points: T1=$T1${T2:+, T2=$T2}"
    for b in "${BOOKMARKS[@]}"; do echo "- Time Travel: $b"; done
    echo "- Fresh database for step 1: $FRESH"
    echo "- RPO: the newest export's finished_at against the incident time; for Time Travel, one minute"
    echo
    echo "## Steps"
    for l in "${LOG[@]}"; do echo "- $l"; done
    echo
    echo "Gate G6 needs every step without PENDING, on the release candidate."
  } > "$REC"
  echo "wrote $REC"
else
  echo "dry run: nothing executed, no record written (add --execute, with DRILL_OPERATOR set)"
fi
