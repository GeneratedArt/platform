// REL-607b (#98): POST /v1/internal/csp-report through the real router —
// size limit, per-address rate limit, and a log line with no query string —
// and the inline-script ratchet. Synthetic reports only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, caller } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { handlerInMarkup, inlineCount, parseAllow } from "../../../scripts/check-inline.mjs";

const worker = await loadWorker();
const report = (doc, blocked = "inline") => ({ "csp-report": { "document-uri": doc, "violated-directive": "script-src-elem", "effective-directive": "script-src-elem", "blocked-uri": blocked } });
const post = (call, body, ip = "192.0.2.10") => call("POST", "/v1/internal/csp-report", { body, ip, headers: { "Content-Type": "application/csp-report" } });

test("a 20 KB report is 413", async () => {
  const call = caller(worker, makeEnv());
  const r = await post(call, JSON.stringify({ pad: "x".repeat(20 * 1024) }));
  assert.equal(r.status, 413);
});

test("200 reports in a minute from one address end in 429; another address is unaffected", async () => {
  const call = caller(worker, makeEnv());
  const statuses = [];
  for (let i = 0; i < 200; i++) statuses.push((await post(call, report("https://generatedart.com/explore/"))).status);
  assert.equal(statuses[0], 204);
  assert.ok(statuses.includes(429), "rate limited");
  assert.equal(statuses.at(-1), 429);
  assert.equal((await post(call, report("https://generatedart.com/explore/"), "192.0.2.99")).status, 204);
});

test("the stored log line has the path only: no query string, fragment or full blocked URL", async () => {
  const call = caller(worker, makeEnv());
  const { lines: logs } = await captureLogs(async () => {
    const r = await post(call, report("https://generatedart.com/orders/?o=SENTINELQ#SENTINELF", "https://evil.example/x.js?k=SENTINELB"));
    assert.equal(r.status, 204);
  });
  const line = logs.find((l) => l.includes("csp_violation"));
  assert.ok(line, "a csp_violation line was logged");
  assert.doesNotMatch(line, /SENTINEL/);
  const j = JSON.parse(line.slice(line.indexOf("{")));
  assert.equal(j.document_path, "/orders/");
  assert.equal(j.blocked_origin, "https://evil.example");
});

test("inline ratchet: counts executable inline scripts and on* attributes, not data scripts or src scripts", () => {
  assert.equal(inlineCount('<script src="/a.js"></script><script type="application/ld+json">{}</script>'), 0);
  assert.equal(inlineCount("<script>x()</script>"), 1);
  assert.equal(inlineCount('<script type="module">x()</script><button onclick="y()">b</button>'), 2);
  assert.equal(inlineCount('<script>var s = "<a onclick=\\"z\\">";</script>'), 1, "on* inside a script body is not double counted");
  assert.equal(inlineCount('<script>var s = "<a onclick=\\"z\\">";</script ><button onclick="y()">b</button>'), 2, "a closing tag with space before > still ends the script");
  assert.equal(handlerInMarkup('x.innerHTML=`<img src="${u(a)}" alt="Map"\n onerror="f()" />`'), "onerror", "markup written by a bundle");
  assert.equal(handlerInMarkup('a<b;x.onclick=function(){};y=`<button class="on-air" data-on="1">`'), null);
  assert.deepEqual([...parseAllow("# c\n/a/ 2\n\n/b/ 1\n")], [["/a/", 2], ["/b/", 1]]);
});
