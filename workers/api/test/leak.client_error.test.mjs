// REL-510a (GeneratedArt/platform#40) acceptance, in its own fixture file: a
// browser error report that carries a sample value, a window time or a device
// label must not put them in the Worker's log. Today client_error keeps the
// browser's message, stack and page apart from URL scrubbing, so all three
// reach the log; test/leak/known_leaks.json lists the same six findings for
// the CI leak journey. Synthetic sentinels only (test/leak/sentinels.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWorker, caller } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { SAMPLE_VALUE, WINDOW_START, DEVICE_LABEL } from "./leak/sentinels.mjs";

const worker = await loadWorker();
const NEEDLES = [String(SAMPLE_VALUE), String(WINDOW_START), DEVICE_LABEL];

async function report(body) {
  const env = makeEnv();
  const call = caller(worker, env);
  const { result, lines } = await captureLogs(() => call("POST", "/v1/internal/client-error", { origin: null, body }));
  return { status: result.status, lines };
}

const CASES = [
  ["the message", { message: `TypeError: cannot read ${SAMPLE_VALUE} from ${DEVICE_LABEL} at ${WINDOW_START}` }],
  ["the stack", { message: "TypeError", stack: `TypeError: x\n    at render (make.js:1:2) value=${SAMPLE_VALUE} device=${DEVICE_LABEL} t=${WINDOW_START}` }],
  ["the page", { message: "TypeError", page: `/make/?v=${SAMPLE_VALUE}&d=${DEVICE_LABEL}&t=${WINDOW_START}` }],
  ["a relative page path", { message: "TypeError", page: `/make/${DEVICE_LABEL}/${SAMPLE_VALUE}` }],
];

for (const [where, body] of CASES) {
  test(`a client_error report with sentinels in ${where} logs none of them`, async () => {
    const { status, lines } = await report(body);
    assert.ok(status < 500, `status ${status}`);
    assert.ok(lines.some((l) => l.includes("client_error")), "a client_error line is still written");
    const leaked = NEEDLES.filter((n) => lines.some((l) => l.includes(n)));
    assert.deepEqual(leaked, [], `leaked into the log: ${leaked.join(", ")}`);
  });
}
