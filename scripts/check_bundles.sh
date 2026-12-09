#!/usr/bin/env bash
# Bundle drift gate (REL-003, GeneratedArt/platform#24): `npm run build:all`
# must leave assets/js/ identical to the committed bundles, so a client
# source change cannot ship without its rebuilt bundle.
#
#   bash scripts/check_bundles.sh            # fail on drift
#   BUNDLE_DRIFT=warn bash scripts/check_bundles.sh   # report only
#
# On 2026-12-09 main already drifts in 5 bundles (the esbuild bump in PR #19
# changed the __esm helper), so CI runs this in warn mode until those bundles
# are rebuilt on main; then the workflow drops BUNDLE_DRIFT=warn.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/workers/api"
npm run -s build:all >/dev/null
cd "$ROOT"
DRIFT="$(git status --porcelain -- assets/js | awk '{print $2}')"
if [[ -z "$DRIFT" ]]; then
  echo "check_bundles: assets/js matches build:all"
  exit 0
fi
LEVEL=error
[[ "${BUNDLE_DRIFT:-fail}" == "warn" ]] && LEVEL=warning
while read -r f; do echo "::${LEVEL} file=${f}::${f} differs from npm run build:all output; rebuild and commit it"; done <<< "$DRIFT"
echo "check_bundles: $(wc -l <<< "$DRIFT" | tr -d ' ') file(s) drift"
git checkout -- assets/js
[[ "$LEVEL" == "warning" ]] && exit 0 || exit 1
