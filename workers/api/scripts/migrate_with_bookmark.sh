#!/usr/bin/env bash
# Apply D1 migrations with a Time Travel bookmark recorded first
# (REL-002, GeneratedArt/platform#23).
#
#   scripts/migrate_with_bookmark.sh <BINDING> <env> [--yes]
#     BINDING  DB | CONSUMER_DB
#     env      staging | production   (local applies need no bookmark: use npm run migrate:local)
#
# Steps:
#   1. list pending migrations (wrangler d1 migrations list, read-only)
#   2. read the current Time Travel bookmark (wrangler d1 time-travel info)
#   3. append database, environment, pending names, bookmark, operator and UTC
#      time to docs/release/migration-log.md
#   4. only then run wrangler d1 migrations apply
# A production apply needs --yes and MIGRATE_APPROVED_BY=<owner> in the
# environment; the wrapper refuses otherwise. Restore with:
#   npx wrangler d1 time-travel restore <database> --bookmark <bookmark> --env <env>
#
# DRY_RUN=1 prints every command and writes the log line to stdout only.
# WRANGLER overrides the wrangler command (tests use a stub).
set -Eeuo pipefail

BINDING="${1:-}"
ENVIRONMENT="${2:-}"
CONFIRM="${3:-}"
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="${MIGRATION_LOG:-$HERE/../../docs/release/migration-log.md}"
WRANGLER="${WRANGLER:-npx wrangler}"

die() { echo "migrate_with_bookmark: $*" >&2; exit 2; }

case "$BINDING" in DB|CONSUMER_DB) ;; *) die "binding must be DB or CONSUMER_DB" ;; esac
case "$ENVIRONMENT" in staging|production) ;; *) die "env must be staging or production" ;; esac
if [[ "$ENVIRONMENT" == "production" && "${DRY_RUN:-0}" != "1" ]]; then
  [[ "$CONFIRM" == "--yes" ]] || die "production apply needs --yes"
  [[ -n "${MIGRATE_APPROVED_BY:-}" ]] || die "production apply needs MIGRATE_APPROVED_BY=<owner who approved the window>"
fi

cd "$HERE"
# Resolve the database name for the binding from wrangler.toml (no network).
DBNAME="$(node --input-type=module -e "
  import { unstable_readConfig } from 'wrangler';
  const c = unstable_readConfig({ config: 'wrangler.toml', env: process.argv[1] });
  const d = (c.d1_databases || []).find((x) => x.binding === process.argv[2]);
  if (!d) { console.error('no binding ' + process.argv[2] + ' in env ' + process.argv[1]); process.exit(3); }
  if (String(d.database_id).startsWith('staging-pending')) { console.error('database id for ' + process.argv[2] + ' is still a placeholder; create it first (docs/release/environments.md)'); process.exit(3); }
  console.log(d.database_name);
" "$ENVIRONMENT" "$BINDING" 2>/dev/null | tail -1)" || die "could not resolve $BINDING in env.$ENVIRONMENT"
[[ -n "$DBNAME" ]] || die "could not resolve $BINDING in env.$ENVIRONMENT"

run() { if [[ "${DRY_RUN:-0}" == "1" ]]; then echo "+ $*"; else "$@"; fi; }

PENDING="$($WRANGLER d1 migrations list "$BINDING" --env "$ENVIRONMENT" --remote 2>/dev/null | grep -Eo '[0-9]{4}_[A-Za-z0-9_]+\.sql' | tr '\n' ' ' || true)"
if [[ -z "${PENDING// /}" ]]; then
  echo "migrate_with_bookmark: nothing pending for $BINDING ($DBNAME) in $ENVIRONMENT"
  exit 0
fi

BOOKMARK="$($WRANGLER d1 time-travel info "$DBNAME" --env "$ENVIRONMENT" --json 2>/dev/null | node -e '
  let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
    try { const j = JSON.parse(s); console.log(j.bookmark || (Array.isArray(j) && j[0] && j[0].bookmark) || ""); } catch { console.log(""); }
  });')"
[[ -n "$BOOKMARK" ]] || die "could not read a Time Travel bookmark for $DBNAME; refusing to apply without one"

LINE="| $(date -u +%Y-%m-%dT%H:%M:%SZ) | $ENVIRONMENT | $DBNAME ($BINDING) | ${PENDING% } | \`$BOOKMARK\` | ${MIGRATE_APPROVED_BY:-${USER:-operator}} |"
if [[ "${DRY_RUN:-0}" == "1" ]]; then
  echo "log: $LINE"
else
  if [[ ! -f "$LOG" ]]; then
    printf '# D1 migration log\n\nWritten by workers/api/scripts/migrate_with_bookmark.sh before every remote apply.\n\n| UTC | Env | Database | Pending | Bookmark before apply | Operator |\n|---|---|---|---|---|---|\n' > "$LOG"
  fi
  echo "$LINE" >> "$LOG"
fi

run $WRANGLER d1 migrations apply "$BINDING" --env "$ENVIRONMENT" --remote
echo "migrate_with_bookmark: applied; restore point $BOOKMARK recorded in ${LOG#$HERE/../../}"
