// REL-213 (#87): boundaries of the configuration guard, the disclosure check and the renewal
// reminder that the main file does not pin. Synthetic records and dates; no approval is implied.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { checkVerification, checkDisclosure, disclosureText, sha256, isDate, unreadableGuardedLines } from "../../../scripts/lib/provider-verification.mjs";

const V = await loadModule("src/connect/verification.ts", "verification-b");
const record = JSON.parse(readFileSync(new URL("../../../docs/release/provider-verification.json", import.meta.url), "utf8"));
const descriptor = readFileSync(new URL("../src/connect/providers/googleHealth.ts", import.meta.url), "utf8");
const at = (d) => Date.parse(`${d}T04:00:00Z`);
const approved = (over = {}) => ({ providers: { google_health: { ...record.providers.google_health, status: "approved", approved_at: "2027-01-10", assessment_valid_until: "2027-06-30", ...over } } });
const prodOpen = (until = "2027-06-30", q = '"') => `[env.production.vars]\nCONNECT_GOOGLE_HEALTH_MODE = ${q}open${q}\nGOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL = ${q}${until}${q}\n`;
const guard = (toml, rec = approved(), today = "2027-02-01") => checkVerification({ toml, record: rec, descriptor, today });

test("date boundary: open is allowed through the last valid day and refused the day after", () => {
  assert.deepEqual(guard(prodOpen(), approved(), "2027-06-30"), [], "valid until today: still valid");
  assert.match(guard(prodOpen(), approved(), "2027-07-01").join(), /ended 2027-06-30, in the past/);
  assert.match(guard(prodOpen(), approved(), "2028-01-01").join(), /in the past/, "across a year boundary");
});

test("impossible dates are not dates: approval, assessment and disclosure approval fail closed", () => {
  assert.deepEqual(["2027-02-28", "2028-02-29", "2027-02-29", "2027-02-30", "2027-13-01", "2027-00-10", "27-02-01", ""].map(isDate), [true, true, false, false, false, false, false, false]);
  assert.match(guard(prodOpen("2027-02-30"), approved({ assessment_valid_until: "2027-02-30" })).join(), /no assessment_valid_until/);
  assert.match(guard(prodOpen(), approved({ approved_at: "2027-13-01" })).join(), /no approved_at/);
  const page = `<section data-disclosure="google-limited-use"><p>SYNTHETIC placeholder.</p></section>`;
  const d = { page: "p", block: "google-limited-use", text_sha256: sha256(disclosureText(page, "google-limited-use")), approved_by: "synthetic", approved_on: "2027-02-30" };
  const r = checkDisclosure({ toml: prodOpen(), record: { providers: { google_health: { disclosure: d } } }, page });
  assert.match(r.errs.join(), /approved_by and approved_on/);
  assert.deepEqual(checkDisclosure({ toml: prodOpen(), record: { providers: { google_health: { disclosure: { ...d, approved_on: "2027-02-01" } } } }, page }).errs, []);
});

test("mode spelled another way: single quotes are read; anything the guard cannot read fails closed", () => {
  assert.match(guard(prodOpen("2027-06-30", "'"), approved({ approved_at: null })).join(), /approved_at/, "a TOML literal string 'open' is read as open");
  assert.deepEqual(guard(prodOpen("2027-06-30", "'")), [], "and passes when the record is complete");
  for (const t of [
    `[env.production]\nvars = { CONNECT_GOOGLE_HEALTH_MODE = "open" }\n`,
    `[env.production.vars]\nCONNECT_GOOGLE_HEALTH_MODE = """open"""\n`,
    `[env.production.vars]\nCONNECT_GOOGLE_HEALTH_MODE = open\n`,
    `[env.production.vars]\n  CONNECT_GOOGLE_HEALTH_MODE="open" ; x\n`,
  ]) assert.match(guard(t, record).join(), /form the guard cannot read/, t);
  assert.deepEqual(unreadableGuardedLines(`# CONNECT_GOOGLE_HEALTH_MODE = "open" in a comment\n[env.production.vars]\nCONNECT_GOOGLE_HEALTH_MODE = "invite_only"  # fine\n`), []);
  for (const m of ["Open", "OPEN", " open", "open ", "opened"]) assert.match(guard(`[env.production.vars]\nCONNECT_GOOGLE_HEALTH_MODE = "${m}"\n`, record).join(), /invite_only or open/, JSON.stringify(m));
});

test("the Worker's accessFor matches the guard: only the exact value open opens", async () => {
  const { accessFor } = await loadModule("src/connect/providers/index.ts", "providers-b");
  const gh = { key: "google_health", access: "invite_only" };
  for (const [mode, want] of [["open", "open"], ["Open", "invite_only"], [" open", "invite_only"], ["invite_only", "invite_only"], [undefined, "invite_only"]])
    assert.equal(accessFor({ CONNECT_GOOGLE_HEALTH_MODE: mode }, gh), want, JSON.stringify(mode));
});

test("renewal reminder: 61 days ok, 60 due, last day due, day after expired; impossible dates count as none and page when open", async () => {
  const v = "2027-06-30";
  assert.deepEqual(V.renewalState(v, at("2027-05-01")), { state: "ok", daysLeft: 61 });
  assert.deepEqual(V.renewalState(v, at("2027-05-02")), { state: "due", daysLeft: 60 });
  assert.deepEqual(V.renewalState(v, at("2027-06-30")), { state: "due", daysLeft: 1 });
  assert.deepEqual(V.renewalState(v, at("2027-07-01")), { state: "expired", daysLeft: 0 });
  for (const bad of ["2027-13-45", "2027-02-30"]) assert.deepEqual(V.renewalState(bad, at("2027-01-01")), { state: "none", daysLeft: null }, bad);
  const env = makeEnv({ ALERT_MOCK: "1", CONNECT_GOOGLE_HEALTH_MODE: "open", GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL: "2027-13-45" });
  const { lines } = await captureLogs(() => V.checkProviderRenewal(env, at("2027-01-01")));
  assert.ok(lines.some((l) => l.includes('"alert"') && l.includes('"page"')), "open with an impossible date pages");
});

test("time-zone boundary (S04 item 77): the assessment day is a UTC day in the Worker and in the guard, whatever the host zone", async () => {
  const v = "2027-06-30";
  const ms = (s) => Date.parse(s);
  assert.deepEqual(V.renewalState(v, ms("2027-06-30T23:59:59.999Z")), { state: "due", daysLeft: 1 }, "last UTC millisecond still valid");
  assert.deepEqual(V.renewalState(v, ms("2027-07-01T00:00:00Z")), { state: "expired", daysLeft: 0 }, "first UTC moment of the next day expired");
  // The same instants written with offsets give the same answer: the offset never moves the day.
  assert.deepEqual(V.renewalState(v, ms("2027-06-30T16:59:59.999-07:00")), V.renewalState(v, ms("2027-06-30T23:59:59.999Z")));
  assert.deepEqual(V.renewalState(v, ms("2027-07-01T09:00:00+09:00")), { state: "expired", daysLeft: 0 }, "already 1 July in Tokyo and in UTC");
  assert.deepEqual(V.renewalState(v, ms("2027-06-30T20:00:00-07:00")), { state: "expired", daysLeft: 0 }, "still 30 June in California but 1 July UTC: fails closed early, never late");
  // The guard's today is the UTC date (scripts/check_provider_verification.mjs: toISOString), so the two agree.
  assert.deepEqual(guard(prodOpen(), approved(), new Date(ms("2027-06-30T23:59:59Z")).toISOString().slice(0, 10)), []);
  assert.match(guard(prodOpen(), approved(), new Date(ms("2027-06-30T20:00:00-07:00")).toISOString().slice(0, 10)).join(), /in the past/);
});
