#!/usr/bin/env bash
# REL-509 (#76): grant an operator role. Requires an explicit --env.
#   ./scripts/grant_role.sh --env staging --email ops@example.test --role admin --reason "first admin for staging" [--remote] [--dry-run]
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/grant_role.mjs" "$@"
