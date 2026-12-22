#!/usr/bin/env bash
# REL-005 (#29): run one node --test file set, keep its TAP, and report it explicitly.
#   rel005-step.sh <label> <tap-file> <command...>
# - The TAP is kept (artifact) and printed whatever happens.
# - No TAP summary (a crash, a timeout, a kill) is an error, said as such.
# - Any skipped test is an error: a browser that cannot launch is a skip in the harness.
# - The command's own exit status is returned unchanged.
# REL005_ADVISORY=1 (diagnostics): failing tests are reported as a warning and the step
# passes; a crash or a skip is still an error.
set -uo pipefail
label=$1 tap=$2; shift 2
"$@" > "$tap"; rc=$?
cat "$tap"
num() { grep -m1 -E "^# $1 [0-9]+$" "$tap" | awk '{print $3}'; }
tests=$(num tests) pass=$(num pass) fail=$(num fail) skipped=$(num skipped) cancelled=$(num cancelled)
status=0
if [ -z "$tests" ]; then
  echo "::error::$label: no TAP summary (exit $rc). The run crashed or was cut off; partial TAP is kept in the artifact."
  status=1
elif [ "${cancelled:-0}" != 0 ]; then
  echo "::error::$label: $cancelled test(s) cancelled (timed out or cut off) of $tests; $pass passed. An incomplete run is not a pass, advisory or not."
  grep -E "error: 'test timed out|^not ok" "$tap" | sed 's/^/  /' || true
  status=1
elif [ "${skipped:-0}" != 0 ]; then
  echo "::error::$label: $skipped test(s) skipped. A browser did not launch, or a test skipped itself; this job allows no skips."
  grep -E '# SKIP' "$tap" | sed 's/^/  /' || true
  status=1
fi
if [ "$rc" -ne 0 ]; then
  if [ "$status" -eq 0 ] && [ "${REL005_ADVISORY:-0}" = 1 ]; then
    echo "::warning::$label: $fail failing (advisory diagnostics, exit $rc). See the TAP in the artifact."
  else
    status=$rc
  fi
fi
[ -n "${GITHUB_STEP_SUMMARY:-}" ] && echo "| ${label} | ${tests:-none} | ${pass:--} | ${fail:--} | ${skipped:--} | ${cancelled:--} | ${rc} |$([ "${REL005_ADVISORY:-0}" = 1 ] && echo ' advisory' || echo ' gating') |" >> "$GITHUB_STEP_SUMMARY"
exit "$status"
