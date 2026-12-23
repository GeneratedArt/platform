#!/usr/bin/env bash
# One way to install Playwright browsers and their system packages in CI (#24).
#   playwright-install.sh chromium [firefox] [webkit]
# Run it from the directory whose node_modules holds playwright.
#
# Why not `playwright install --with-deps`: it runs apt with no time limit. When the
# runner's Azure mirror crawls (a few kB/s instead of ~80 MB/s; run 51173786973 and four
# before it) the first attempt uses up the whole step, and a retry loop around it never
# gets a second turn. Here every attempt is bounded, and a retry leaves that mirror out.
# apt keeps partial downloads, so a retry continues where the last one stopped.
#
# Worst case with the defaults: 3 x 180 s packages + 3 x 90 s browsers, under 15 minutes.
set -euo pipefail
[ "$#" -gt 0 ] || { echo "::error::playwright-install.sh: name the browsers to install"; exit 2; }

bin="$PWD/node_modules/.bin/playwright"
[ -x "$bin" ] || { echo "::error::playwright-install.sh: no playwright in $PWD/node_modules"; exit 2; }
deps_limit=${PW_DEPS_TIMEOUT:-180}
browser_limit=${PW_BROWSER_TIMEOUT:-90}
pause=${PW_RETRY_PAUSE:-5}
mirrors=${PW_APT_MIRRORS:-/etc/apt/apt-mirrors.txt}
as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo env "PATH=$PATH" "$@"; fi; }

# GitHub's images list the Azure mirror first and the Ubuntu archive after it.
drop_azure_mirror() {
  if [ -f "$mirrors" ] && grep -q 'azure\.' "$mirrors" && grep -v 'azure\.' "$mirrors" | grep -q '://'; then
    as_root sed -i '/azure\./d' "$mirrors"
    echo "apt: leaving out the Azure mirror for the next attempt"
  fi
}

# `timeout` runs as root so that it can stop apt, which also runs as root.
ok=0
for attempt in 1 2 3; do
  rc=0
  as_root timeout -k 15 "$deps_limit" "$bin" install-deps "$@" </dev/null || rc=$?
  if [ "$rc" -eq 0 ]; then ok=1; break; fi
  why="exit $rc"; if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then why="stopped after ${deps_limit}s"; fi
  echo "::warning::system packages for $*: attempt $attempt of 3 failed ($why)"
  if [ "$attempt" -lt 3 ]; then
    drop_azure_mirror
    # an attempt stopped while unpacking leaves packages to configure
    as_root dpkg --configure -a </dev/null || true
    sleep "$pause"
  fi
done
[ "$ok" -eq 1 ] || { echo "::error::system packages for $* could not be installed in 3 attempts (apt mirror or network); no browser test ran"; exit 1; }

ok=0
for attempt in 1 2 3; do
  if timeout -k 10 "$browser_limit" "$bin" install "$@" </dev/null; then ok=1; break; fi
  echo "::warning::browser download for $*: attempt $attempt of 3 failed"
  if [ "$attempt" -lt 3 ]; then sleep "$pause"; fi
done
[ "$ok" -eq 1 ] || { echo "::error::$* could not be downloaded in 3 attempts; no browser test ran"; exit 1; }
