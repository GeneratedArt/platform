// Leak-scan registry (REL-510a, GeneratedArt/platform#40).
//
// One entry per output the product creates. An issue that adds a table, an
// R2 prefix, an outbound client, a mail template, an analytics event, a file
// name or a URL parameter adds an entry here (and a journey step in
// scripts/leak_journey.mjs that exercises it with sentinel fixtures). Its
// acceptance includes "the leak scan passes with my entry".
//
// `file` is read from the capture directory the CI job fills
// (scripts/leak_capture.sh); `select` optionally narrows the text.

// Only what the Worker itself writes: wrangler dev adds its own request lines
// ("[wrangler:info] GET /path ...") that do not exist in production.
export function workerLines(text) {
  return text
    .split("\n")
    .map((l) => {
      const i = l.indexOf('{"ts"');
      return i >= 0 ? l.slice(i) : null;
    })
    .filter(Boolean)
    .join("\n");
}

export const REGISTRY = [
  { issue: "#40", name: "worker log lines", kind: "log", file: "worker.log", select: workerLines, nonEmpty: true },
  {
    issue: "#40",
    name: "client_error reports",
    kind: "log",
    file: "worker.log",
    select: (text) => workerLines(text).split("\n").filter((l) => l.includes('"msg":"client_error"')).join("\n"),
    nonEmpty: true, // the journey posts one; an empty selection means the format changed
  },
  { issue: "#40", name: "maker D1 dump", kind: "d1_dump", file: "maker.sql" },
  { issue: "#40", name: "consumer D1 dump", kind: "d1_dump", file: "consumer.sql", optional: true },
  { issue: "#40", name: "R2 object listing (keys)", kind: "r2_list", file: "r2_keys.txt" },
  { issue: "#40", name: "KV key listing", kind: "kv_list", file: "kv_keys.txt" },
  // Response bodies (responses.jsonl) are kept for debugging only: echoing a
  // requester's own input back to them is not an outbound leak.
];

export function captureAll(dir, { readFile, exists }) {
  const captures = [];
  const missing = [];
  for (const e of REGISTRY) {
    const p = `${dir}/${e.file}`;
    if (!exists(p)) {
      if (!e.optional) missing.push(`${e.issue} ${e.name}: ${e.file} not captured`);
      continue;
    }
    const text = readFile(p);
    const content = e.select ? e.select(text) : text;
    // An empty selection would pass every scan: treat it as not captured.
    if (e.nonEmpty && !content.trim()) {
      missing.push(`${e.issue} ${e.name}: ${e.file} has nothing to scan`);
      continue;
    }
    captures.push({ name: e.name, kind: e.kind, content, issue: e.issue });
  }
  return { captures, missing };
}
