#!/usr/bin/env bash
# Grant curator status to a user by handle. Idempotent — running twice
# is a no-op. Prefer POST /v1/internal/users/:id/curator (#97) once the
# Cloudflare Access application exists; until then this is the way to flip
# `users.is_curator = 1` so a verified curator can use /galleries/new.
# Both write a row to `admin_audit`.
#
# Usage:
#   ./scripts/grant_curator.sh <handle> --actor <users.id> --reason "<why>"            # local D1
#   ./scripts/grant_curator.sh <handle> --actor <users.id> --reason "<why>" --remote   # production D1
#   ./scripts/grant_curator.sh <handle> --actor <users.id> --reason "<why>" --revoke   # set to 0 again
#
# The script runs from anywhere — it cd's into workers/api so the
# wrangler.toml [[d1_databases]] block is picked up.

set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: $0 <handle> --actor <users.id> --reason \"<why>\" [--remote] [--revoke]" >&2
  exit 1
fi

HANDLE="$1"
shift || true
TARGET="--local"
VALUE=1
ACTOR=""
REASON=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    # Remote always means production: name the environment explicitly so the
    # top-level (dev) bindings are never used against the remote API (#100).
    --remote) TARGET="--env production --remote" ;;
    --local)  TARGET="--local"  ;;
    --revoke) VALUE=0 ;;
    --actor)  ACTOR="${2:-}"; shift ;;
    --reason) REASON="${2:-}"; shift ;;
    *) echo "unknown flag: $1" >&2; exit 1 ;;
  esac
  shift
done

# Ensure we're in workers/api regardless of caller's cwd.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

# Lowercase the handle to match the column's normalisation.
LC_HANDLE="$(printf '%s' "$HANDLE" | tr '[:upper:]' '[:lower:]')"

# Defence-in-depth: even though this is an operator-only tool, validate
# the handle against the same regex the API uses (^[a-z0-9][a-z0-9-]{1,30}$)
# so a typo can't smuggle SQL through the interpolated UPDATE.
if ! [[ "$LC_HANDLE" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]]; then
  echo "error: handle '${HANDLE}' is not a valid handle." >&2
  echo "  must match ^[a-z0-9][a-z0-9-]{1,30}$ — letters, digits, dashes; 2-31 chars." >&2
  exit 1
fi

if ! [[ "$ACTOR" =~ ^[1-9][0-9]*$ ]]; then
  echo "error: --actor needs your own users.id; it goes in the audit row." >&2
  exit 1
fi
# The reason is interpolated into SQL, so the character set is closed.
if ! [[ "$REASON" =~ ^[A-Za-z0-9\ .,:/#_-]{10,500}$ ]]; then
  echo "error: --reason needs 10-500 characters: letters, digits, spaces and . , : / # _ -" >&2
  exit 1
fi

echo "Setting is_curator=${VALUE} for handle='${LC_HANDLE}' on ${TARGET}…"

# The audit row is written first, from the row as it stands before the update.
SQL="INSERT INTO admin_audit (actor_user_id, action, target_kind, target_id, reason, before_json, after_json, created_at) SELECT ${ACTOR}, 'curator_set', 'user', CAST(id AS TEXT), '${REASON}', json_object('is_curator', is_curator), json_object('is_curator', ${VALUE}), CAST(strftime('%s','now') AS INTEGER) FROM users WHERE handle = '${LC_HANDLE}'; UPDATE users SET is_curator = ${VALUE}, updated_at = strftime('%s','now') WHERE handle = '${LC_HANDLE}';"

npx wrangler d1 execute DB ${TARGET} --command "${SQL}"

# Confirm the result so a typo'd handle is obvious.
npx wrangler d1 execute DB ${TARGET} --command \
  "SELECT id, handle, is_curator FROM users WHERE handle = '${LC_HANDLE}';"
