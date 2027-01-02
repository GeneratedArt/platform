// REL-107 (#49): the header account slot is a pure function of section and
// the two sessions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: [new URL("../client/lib/accountSlot.ts", import.meta.url).pathname], bundle: true, format: "esm", write: false, platform: "neutral" });
const m = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

const MAKER = { handle: "synthetic" };
const expect = {
  consumer: { none: "sign-in:Account", guest: "sign-in:Account", member: "member" },
  maker: { none: "sign-in:Artist sign-in", signed: "maker" },
};
const brief = (s) => (s.kind === "sign-in" ? `sign-in:${s.link.label}` : s.kind);

test("all section × consumer × maker combinations", () => {
  for (const section of ["consumer", "maker", "shared"]) {
    for (const consumer of ["none", "guest", "member"]) {
      for (const maker of [null, MAKER]) {
        const got = m.accountSlotState({ section, consumer, maker, pathname: "/make/" });
        let want;
        if (section === "consumer") want = expect.consumer[consumer];
        else if (section === "maker") want = maker ? "maker" : "sign-in:Artist sign-in";
        else want = consumer === "member" ? "member" : maker ? "maker" : "sign-in:Account";
        assert.equal(brief(got), want, `${section}/${consumer}/${maker ? "maker" : "-"}`);
      }
    }
  }
});

test("links and URLs per state", () => {
  const signIn = m.accountSlotState({ section: "consumer", consumer: "guest", maker: MAKER, pathname: "/make/" });
  assert.deepEqual(signIn.link, { label: "Account", href: "/account/?return_to=%2Fmake%2F" });
  const member = m.accountSlotState({ section: "shared", consumer: "member", maker: null });
  assert.deepEqual(member.links, [{ label: "Your pieces", href: "/pieces/" }, { label: "Orders", href: "/orders/" }]);
  assert.deepEqual(member.account, { label: "Account", href: "/account/" });
  const maker = m.accountSlotState({ section: "maker", consumer: "member", maker: MAKER });
  assert.equal(maker.kind, "maker");
  assert.equal(maker.handle, "synthetic");
  assert.equal(maker.link.href, "/dashboard/");
  const makerOut = m.accountSlotState({ section: "maker", consumer: "member", maker: null });
  assert.deepEqual(makerOut.link, { label: "Artist sign-in", href: "/connect/" });
});

test("next carries the pathname only, never a query, fragment or other origin", () => {
  assert.equal(m.nextParam("/orders/?o=SECRET#x"), "/orders/");
  assert.equal(m.nextParam("/pieces/#frag"), "/pieces/");
  assert.equal(m.nextParam("//evil.test/x"), "/");
  assert.equal(m.nextParam("https://evil.test/"), "/");
  assert.equal(m.signInHref("/orders/?o=SECRET"), "/account/?return_to=%2Forders%2F");
  // /make/ keeps only the random draft id and the step, so the guest draft survives sign-in (REL-102 #42).
  const id = "3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
  assert.equal(m.nextParam(`/make/?d=${id}&x=SECRET#step-3`), `/make/?d=${id}#step-3`);
  assert.equal(m.nextParam("/make/?d=SECRET#step-9"), "/make/");
  assert.equal(m.nextParam("/make/#step-2"), "/make/#step-2");
  assert.equal(m.nextParam(`/orders/?d=${id}#step-3`), "/orders/");
  assert.equal(m.signInHref(`/make/?d=${id}#step-3`), `/account/?return_to=${encodeURIComponent(`/make/?d=${id}#step-3`)}`);
  assert.equal(m.signInHref("/"), "/account/");
  assert.equal(m.signInHref("/account/"), "/account/");
});
