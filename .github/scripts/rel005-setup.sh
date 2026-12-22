#!/usr/bin/env bash
# REL-005 (#29) render comparison: one setup path for both jobs of render-compare.yml.
# Playwright comes from tests/package-lock.json (the version the site tests pin), not from an
# ad-hoc install. The browsers are installed with up to three attempts, and the step fails
# when the last attempt fails. Toolchain versions are logged so an upgrade is visible in the run.
# Usage: rel005-setup.sh chromium firefox webkit
set -euo pipefail
[ "$#" -gt 0 ] || { echo "::error::rel005-setup.sh: name the browsers to install"; exit 2; }

echo "::group::toolchain"
. /etc/os-release && echo "os: $PRETTY_NAME (${ImageOS:-?} ${ImageVersion:-?})"
echo "node: $(node --version)  npm: $(npm --version)"
echo "::endgroup::"

cd "$GITHUB_WORKSPACE/tests"
npm ci --no-audit --no-fund
echo "playwright: $(npx playwright --version)"

ok=0
for attempt in 1 2 3; do
  if npx playwright install --with-deps "$@"; then ok=1; break; fi
  echo "::warning::playwright install attempt $attempt of 3 failed"
  if [ "$attempt" -lt 3 ]; then sleep $((attempt * 20)); fi
done
if [ "$ok" -ne 1 ]; then echo "::error::playwright could not install $* after 3 attempts"; exit 1; fi

# Launch each browser once and log its build: a browser that cannot start fails here, by name.
node - "$@" <<'JS'
const pw = require(process.env.PLAYWRIGHT_MODULE);
(async () => {
  let bad = 0;
  for (const name of process.argv.slice(2)) {
    try { const b = await pw[name].launch(); console.log(`${name}: ${b.version()}`); await b.close(); }
    catch (e) { bad++; console.log(`::error::${name} does not launch: ${String(e.message).split("\n")[0]}`); }
  }
  process.exit(bad ? 1 : 0);
})();
JS
