#!/usr/bin/env bash
# Writes a CI-only workers/api/.dev.vars (REL-003, GeneratedArt/platform#24).
# Random JWT secret, localhost cookie and origin, and every local mock on.
# No real credential is ever written; .dev.vars is gitignored.
set -euo pipefail
OUT="${1:-workers/api/.dev.vars}"
if [[ -e "$OUT" && "${FORCE:-0}" != "1" ]]; then
  echo "ci_dev_vars: $OUT exists; refusing to overwrite (FORCE=1 to replace)" >&2
  exit 1
fi
{
  echo "JWT_SECRET=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
  echo "COOKIE_DOMAIN=localhost"
  echo "ALLOWED_ORIGINS=http://localhost:5000"
  for m in GITHUB_MOCK PINNING_MOCK RENDER_MOCK TRAINING_MOCK AI_MOCK; do echo "$m=1"; done
  # REL-510 #40: an unlisted log field or message type throws in CI.
  echo "LOG_STRICT=1"
  # REL-604a #41: analytics and alerts go to mock sinks (log lines) in CI.
  echo "ANALYTICS_MOCK=1"
  echo "ALERT_MOCK=1"
} > "$OUT"
echo "ci_dev_vars: wrote $OUT (mocks on, random JWT_SECRET)"
