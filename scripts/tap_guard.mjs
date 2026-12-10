// REL-003 (GeneratedArt/platform#24): fail a CI step when a node:test TAP
// report ran less than it should have. The inline guard
//   grep -q '^# skipped 0$' tap && ! grep -q '# SKIP' tap
// catches skipped tests and skipped describes, but not a file that registered
// no test at all (node --test reports it as one passing test) nor a project
// that silently dropped out of the matrix. This adds both checks.
//
//   node scripts/tap_guard.mjs TAP [--min-pass N] [--project NAME ...] [--allow-skip REASON ...]
//
// Fails (exit 1, one ::error:: line per reason) when the report
//   - has a `# SKIP` directive or `# skipped` other than 0, except skips whose
//     reason contains one of the --allow-skip strings (a known conditional
//     skip, such as a suite that needs a key this job does not have); the
//     `# skipped` count must then equal the number of allowed SKIP lines,
//   - has `# fail` other than 0 or a top-level `not ok`,
//   - passed fewer than N top-level tests (--min-pass, default 1),
//   - lacks a top-level `ok` line ending in ` · NAME` for a --project.
import { readFileSync } from "node:fs";

export function checkTap(text, { minPass = 1, projects = [], allowSkips = [] } = {}) {
  const errors = [];
  const summary = (k) => {
    const m = new RegExp(`^# ${k} (\\d+)$`, "m").exec(text);
    return m ? Number(m[1]) : null;
  };
  const skipped = summary("skipped");
  const fail = summary("fail");
  const top = text.split(/\r?\n/).filter((l) => /^(not )?ok \d+ - /.test(l));
  const passed = top.filter((l) => l.startsWith("ok ") && !/ # (SKIP|TODO)\b/i.test(l));
  const skipLines = text.split(/\r?\n/).filter((l) => /^\s*ok \d+ - .*# SKIP\b/.test(l));
  const reason = (l) => l.replace(/^.*# SKIP\b\s*/, "");
  const allowed = skipLines.filter((l) => allowSkips.some((a) => reason(l).includes(a)));
  const unexplained = skipLines.filter((l) => !allowed.includes(l));
  if (skipped === null) errors.push("no `# skipped` summary: not a complete node:test report");
  else if (skipped !== allowed.length) errors.push(`${skipped} test(s) skipped, ${allowed.length} with an allowed reason`);
  if (unexplained.length) errors.push(`SKIP directive: ${unexplained.map((l) => l.trim().slice(0, 120)).join(" | ")}`);
  if (fail) errors.push(`${fail} test(s) failed`);
  else if (top.some((l) => l.startsWith("not ok "))) errors.push("a top-level test is `not ok`");
  if (passed.length < minPass) errors.push(`${passed.length} top-level test(s) passed, at least ${minPass} expected`);
  for (const p of projects) {
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!top.some((l) => new RegExp(`^ok \\d+ - .* · ${esc}$`).test(l))) errors.push(`project ${p} did not pass (missing, skipped or failed)`);
  }
  return { errors, passed: passed.length, skipped, fail, allowedSkips: allowed.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) {
    console.error("usage: tap_guard.mjs TAP [--min-pass N] [--project NAME ...] [--allow-skip REASON ...]");
    process.exit(2);
  }
  let minPass = 1;
  const projects = [];
  const allowSkips = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--min-pass") minPass = Number(rest[++i]);
    else if (rest[i] === "--project") projects.push(rest[++i]);
    else if (rest[i] === "--allow-skip" && rest[i + 1]) allowSkips.push(rest[++i]);
    else { console.error(`tap_guard: unknown argument ${rest[i]}`); process.exit(2); }
  }
  const r = checkTap(readFileSync(file, "utf8"), { minPass, projects, allowSkips });
  for (const e of r.errors) console.log(`::error::${file}: ${e}`);
  console.log(`tap_guard: ${file}: ${r.passed} passed, skipped ${r.skipped}${allowSkips.length ? ` (${r.allowedSkips} allowed)` : ""}, fail ${r.fail ?? 0}${projects.length ? `, projects ${projects.length}` : ""} -> ${r.errors.length ? "FAIL" : "ok"}`);
  process.exit(r.errors.length ? 1 : 0);
}
