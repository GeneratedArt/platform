// Review of #337: the per-command limit of the installed library, through its own Connection class.
// Unlike the other tests here, this one PASSES while the problem exists: it shows that the library gives up first.
import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { apiDir } from "../../helpers/d1.mjs";
const base = join(apiDir, "node_modules/@cloudflare/puppeteer/lib");
const { Connection } = await import(pathToFileURL(join(base, "puppeteer-core/cdp/Connection.js")));
test("#337: evidence, passes while the problem exists: a command without an answer is refused by the library before RENDER_DEADLINE_MS (240 s)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const c = new Connection("", { send() {}, close() {} });
  let err = null;
  c.send("Runtime.evaluate", { expression: "x", awaitPromise: true }).catch((e) => { err = e; });
  mock.timers.tick(179_000); await new Promise((r) => setImmediate(r)); assert.equal(err, null);
  mock.timers.tick(2_000); await new Promise((r) => setImmediate(r));
  console.log("timeout property", c.timeout, "error at 181 s:", err?.name, err?.message);
  mock.timers.reset();
  assert.ok(err);
});
