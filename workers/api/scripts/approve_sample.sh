#!/usr/bin/env bash
# REL-411 (#83): approve a physical sample, or take it back. Requires an explicit --env.
#   ./scripts/approve_sample.sh --env staging --variant var_giclee_30x40 --record docs/release/sample-print-YYYY-MM-DD.md [--yes]
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/approve_sample.mjs" "$@"
