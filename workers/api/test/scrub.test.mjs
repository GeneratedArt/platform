// REL-607a (#39): no query string, fragment or id-like path segment survives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: [new URL("../src/lib/scrub.ts", import.meta.url).pathname], bundle: true, format: "esm", write: false, platform: "neutral" });
const { scrubUrls, scrubUrl, isIdLike } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

test("the issue's sentinel message loses query and fragment", () => {
  const out = scrubUrls("fail https://generatedart.com/orders/view/?o=SENTINELTOKEN#frag");
  assert.equal(out, "fail https://generatedart.com/orders/view/");
  assert.doesNotMatch(out, /SENTINEL|frag/);
});

test("stack frames keep line and column but not the query", () => {
  const stack = "Error: x\n    at f (https://generatedart.com/assets/js/ga-make.js?v=SENTINELQ:12:34)\n    at https://generatedart.com/make/?x=SENTINELQ:1:2";
  const out = scrubUrls(stack);
  assert.doesNotMatch(out, /SENTINEL/);
  assert.match(out, /ga-make\.js:12:34\)/);
  assert.match(out, /\/make\/:1:2/);
});

test("relative URLs with a query are scrubbed too", () => {
  assert.equal(scrubUrls('GET "/orders/view/?o=SENTINEL" failed'), 'GET "/orders/view/" failed');
  assert.equal(scrubUrls("page=/make/?x=SENTINEL#y"), "page=/make/");
});

test("id-like path segments become :id; ordinary words stay", () => {
  assert.equal(scrubUrls("https://api.example/v1/pieces/3f2b8c1a-1d2e-4f50-9a7b-0c1d2e3f4a5b/proof"), "https://api.example/v1/pieces/:id/proof");
  assert.equal(scrubUrls("https://x.test/o/GA-EXAMPLE-0001"), "https://x.test/o/:id");
  assert.equal(scrubUrls("https://x.test/t/abcdef0123456789abcd"), "https://x.test/t/:id");
  assert.equal(scrubUrls("https://x.test/assets/js/ga-consumer-chrome.js"), "https://x.test/assets/js/ga-consumer-chrome.js");
  assert.equal(isIdLike("dashboard"), false);
  assert.equal(isIdLike("1234567"), true);
});

test("scrubUrl returns origin and path only", () => {
  assert.equal(scrubUrl("https://generatedart.com/orders/?o=SENTINEL#f"), "https://generatedart.com/orders/");
  assert.equal(scrubUrl("/make/?x=1", "https://generatedart.com"), "https://generatedart.com/make/");
});

test("text without URLs is unchanged", () => {
  assert.equal(scrubUrls("TypeError: a is undefined"), "TypeError: a is undefined");
});
