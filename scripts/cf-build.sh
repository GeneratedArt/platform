#!/usr/bin/env bash
set -Eeuo pipefail

# Cloudflare Workers Builds invokes this script from the repository root.
# Keep diagnostics here because Cloudflare's build UI can omit the useful
# portion of a failed custom-build traceback.

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

on_error() {
  local exit_code=$?
  echo "cf-build: failed at line ${BASH_LINENO[0]} with exit code ${exit_code}" >&2
  echo "cf-build: pwd=$(pwd)" >&2
  echo "cf-build: ruby=$(command -v ruby || echo missing)" >&2
  echo "cf-build: bundle=$(command -v bundle || echo missing)" >&2
  exit "$exit_code"
}
trap on_error ERR

echo "cf-build: starting in $ROOT_DIR"
echo "cf-build: ruby=$(ruby --version)"
echo "cf-build: bundler=$(bundle --version)"

bundle check || bundle install --jobs 4 --retry 3
if ! bundle exec ruby -e 'require "csv"; require "base64"; puts "csv=#{CSV::VERSION} base64=available"'; then
  echo "cf-build: required Ruby default gems are unavailable from the bundle" >&2
  exit 1
fi

export JEKYLL_ENV="${JEKYLL_ENV:-production}"

# REL-002 (#23): an extra config overlay, e.g. JEKYLL_CONFIG_EXTRA=_config.staging.yml
JEKYLL_ARGS=()
if [[ -n "${JEKYLL_CONFIG_EXTRA:-}" ]]; then
  test -f "$JEKYLL_CONFIG_EXTRA" || { echo "cf-build: JEKYLL_CONFIG_EXTRA=$JEKYLL_CONFIG_EXTRA not found" >&2; exit 1; }
  JEKYLL_ARGS+=(--config "_config.yml,${JEKYLL_CONFIG_EXTRA}")
  echo "cf-build: config overlay ${JEKYLL_CONFIG_EXTRA}"
fi
bundle exec jekyll build "${JEKYLL_ARGS[@]}"

test -f "_site/index.html"

# REL-609 finding F6: publish the commit this build came from so the served
# commit can be read with a plain GET /build.txt (no secret, no build time).
COMMIT="${WORKERS_CI_COMMIT_SHA:-${CF_PAGES_COMMIT_SHA:-${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || echo unknown)}}}"
printf 'commit=%s\n' "$COMMIT" > _site/build.txt
echo "cf-build: wrote _site/build.txt (commit=${COMMIT:0:12})"

# REL-607a/b (#39, #98): security headers. Jekyll skips underscore files, so
# _headers is rendered into _site here. Staging must never be indexed,
# including pages that do not use the ga layout; the renderer adds that to its
# `/*` rule, because a second `/*` rule would replace the first one.
if [[ "${JEKYLL_CONFIG_EXTRA:-}" == *staging* ]]; then
  # The policy must name staging's own API, or the pages could not call it.
  STAGING_API="$(sed -n 's/^api_base: *"\([^"]*\)".*/\1/p' "$JEKYLL_CONFIG_EXTRA")"
  test -n "$STAGING_API"
  export API_ORIGIN="${API_ORIGIN:-$STAGING_API}"
  export SITE_NOINDEX=1 SITE_CSP_MODE="${SITE_CSP_MODE:-enforce}"
  echo "cf-build: staging build; noindex on every route"
fi
node scripts/render-headers.mjs _site
test -f "_site/_headers"
echo "cf-build: Jekyll build succeeded; generated _site/index.html"
