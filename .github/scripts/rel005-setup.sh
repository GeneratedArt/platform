#!/usr/bin/env bash
# REL-005 (#29) render comparison: one setup path for both jobs of render-compare.yml.
# Playwright comes from tests/package-lock.json (the version the site tests pin), not from an
# ad-hoc install. playwright-install.sh gives each of up to three attempts its own time limit,
# and the step fails when the last attempt fails. Toolchain versions are logged so an upgrade is visible in the run.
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

bash "$GITHUB_WORKSPACE/.github/scripts/playwright-install.sh" "$@"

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
