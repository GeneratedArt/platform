// One GET /v1/session per /make/ load (REL-107 #49 header + REL-306 #52 Keep key binding, S06's
// make-draft): the header and the draft share the page-load read (lib/sessionRead.ts). The Keep
// keys held in this tab follow that read: kept for the same member, forgotten when signed out or
// when another member is signed in, and a read that fails in transport is retried rather than
// taken for "signed out". Synthetic sessions and keys only; the API is mocked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { launch, openPage, serveSite, settle, mockApi } from "./lib/harness.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
// localhost is a secure context, as production (HTTPS) is: S06's owner tag needs crypto.subtle,
// which the harness's plain-http production-like host does not have.
const origin = () => `http://localhost:${site.port}`;

const session = (id, kind) => ({ status: 200, json: { account: { id, kind }, session: { expires_at: 4102444800 }, has_email: kind === "member" } });
const A = session("acct-member-a-synthetic", "member");
const B = session("acct-member-b-synthetic", "member");
const GUEST = session("acct-guest-synthetic", "guest");
const OUT = { status: 401, json: { error: "unauthenticated" } };
/** S06's owner tag (consumer/keep-scope.ts ownerTag): SHA-256 of "ga.keep-owner:<id>", 12 bytes, hex. */
const tag = (id) => createHash("sha256").update(`ga.keep-owner:${id}`).digest("hex").slice(0, 24);
const KEY = "ga.keep.0123456789abcdef0123456789abcdef";
const VAL = "11111111-2222-4333-8444-555555555555";

/** /make/ with `reply` for GET /v1/session; the tab already holds one Keep key, owned by `owner` (or none). */
async function load(reply, { owner = A.json.account.id, abortFirst = false } = {}) {
  const o = await openPage(browser, { siteOrigin: origin(), api: mockApi({ "GET /v1/session": reply }) });
  await o.context.addInitScript(({ KEY, VAL, ownerTag }) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    sessionStorage.setItem(KEY, VAL);
    if (ownerTag) sessionStorage.setItem("ga.keep-owner", ownerTag);
  }, { KEY, VAL, ownerTag: owner ? tag(owner) : null });
  let aborted = 0;
  if (abortFirst) await o.context.route("**/v1/session", (r) => { aborted++; return r.abort("failed"); }, { times: 1 });
  await o.page.goto(origin() + "/make/?api=https://api.generatedart.com");
  await settle(o.page, 800);
  const store = await o.page.evaluate((KEY) => ({ key: sessionStorage.getItem(KEY), owner: sessionStorage.getItem("ga.keep-owner") }), KEY);
  const reads = o.log.filter((r) => r.path === "/v1/session" && r.method === "GET").length;
  return { ...o, store, reads, aborted };
}

test("signed in (same member): one session read on load; the tab's Keep key and owner are kept", async () => {
  const { context, page, store, reads } = await load(A);
  assert.equal(reads, 1, "the header and the draft share one read");
  assert.deepEqual(store, { key: VAL, owner: tag(A.json.account.id) });
  assert.equal(await page.isVisible("[data-ga-member]"), true, "member links shown");
  await context.close();
});

test("signed out (401): one session read; every Keep key and the owner tag are forgotten", async () => {
  const { context, store, reads } = await load(OUT);
  assert.equal(reads, 1);
  assert.deepEqual(store, { key: null, owner: null });
  await context.close();
});

test("guest: one session read; a guest's key is kept for the upgrade (S06's rule)", async () => {
  const { context, store, reads } = await load(GUEST, { owner: null });
  assert.equal(reads, 1);
  assert.deepEqual(store, { key: VAL, owner: null });
  await context.close();
});

test("account switch: another member signed in in this tab forgets the first member's keys and takes the owner tag", async () => {
  const { context, store, reads } = await load(B);
  assert.equal(reads, 1);
  assert.deepEqual(store, { key: null, owner: tag(B.json.account.id) });
  await context.close();
});

test("retry: a session read lost in transport is not taken for signed out; the draft reads again and keeps the member's key", async () => {
  const { context, store, reads, aborted } = await load(A, { abortFirst: true });
  assert.equal(aborted, 1, "the page-load read was lost");
  assert.equal(reads, 1, "one more read, by the draft, which answers");
  assert.deepEqual(store, { key: VAL, owner: tag(A.json.account.id) }, "nothing forgotten on a lost read");
  await context.close();
});
