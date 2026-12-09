// REL-213 (#87): renewal reminder (fake clock) and the CI configuration guard.
// Synthetic dates and records only; no approval is recorded or implied.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { checkVerification } from "../../../scripts/lib/provider-verification.mjs";

const V = await loadModule("src/connect/verification.ts", "verification");
const C = await loadModule("src/cron.ts", "cron");
const at = (d) => Date.parse(`${d}T04:00:00Z`);

async function run(vars, day) {
  const env = makeEnv({ ALERT_MOCK: "1", ...vars });
  const { result, lines } = await captureLogs(() => V.checkProviderRenewal(env, at(day)));
  return { result, alerts: lines.filter((l) => l.includes('"alert"')) };
}

test("renewalState: ok until 60 days before, due inside 60 days, expired the day after", () => {
  const v = "2027-06-30";
  assert.deepEqual(V.renewalState(v, at("2027-04-30")), { state: "ok", daysLeft: 62 });
  assert.equal(V.renewalState(v, at("2027-05-02")).state, "due");
  assert.equal(V.renewalState(v, at("2027-05-02")).daysLeft, 60);
  assert.equal(V.renewalState(v, at("2027-06-30")).state, "due");
  assert.equal(V.renewalState(v, at("2027-07-01")).state, "expired");
  assert.equal(V.renewalState(undefined, at("2027-01-01")).state, "none");
  assert.equal(V.renewalState("30/06/2027", at("2027-01-01")).state, "none");
});

test("the daily job: silent when ok or when nothing is set, warns 60 days ahead, raises again once expired", async () => {
  const vars = { GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL: "2027-06-30", CONNECT_GOOGLE_HEALTH_MODE: "open" };
  assert.deepEqual((await run(vars, "2027-04-30")).alerts, []);
  assert.deepEqual((await run({}, "2027-04-30")).alerts, []);
  const due = await run(vars, "2027-05-02");
  assert.equal(due.result, "provider_renewal_due");
  assert.match(due.alerts[0], /provider_verification:google_health/);
  assert.match(due.alerts[0], /"severity":"warn"/);
  const exp = await run(vars, "2027-07-01");
  assert.equal(exp.result, "provider_assessment_expired");
  assert.match(exp.alerts[0], /"severity":"page"/, "expired while open pages");
  const expInvite = await run({ GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL: "2027-06-30" }, "2027-07-01");
  assert.match(expInvite.alerts[0], /"severity":"warn"/, "expired while invite-only only warns");
});

test("open mode with no assessment date pages (covers a mode set as a secret, which CI cannot see)", async () => {
  const r = await run({ CONNECT_GOOGLE_HEALTH_MODE: "open" }, "2027-01-01");
  assert.equal(r.result, "provider_open_unverified");
  assert.match(r.alerts[0], /"severity":"page"/);
});

test("the job is on the daily cron", () => {
  assert.equal(typeof C.JOBS["0 4 * * *"].provider_renewal, "function");
});

// ---- CI configuration guard -------------------------------------------------
const descriptor = readFileSync(new URL("../src/connect/providers/googleHealth.ts", import.meta.url), "utf8");
const record = JSON.parse(readFileSync(new URL("../../../docs/release/provider-verification.json", import.meta.url), "utf8"));
const S = record.providers.google_health.scopes;
const toml = (prod, staging = "") => `[vars]\nENVIRONMENT = "development"\n\n[env.production.vars]\n${prod}\n\n[env.staging.vars]\n${staging}\n`;
const approved = (over = {}) => ({ providers: { google_health: { ...record.providers.google_health, status: "approved", approved_at: "2027-01-10", assessment_valid_until: "2027-12-31", ...over } } });

test("guard: the committed record is not approved and the committed config is invite-only", () => {
  assert.equal(record.providers.google_health.approved_at, null);
  assert.deepEqual(checkVerification({ toml: readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8"), record, descriptor, today: "2026-12-09" }), []);
});

test("guard: production open fails without approved_at, with a past assessment, or with different scopes", () => {
  const open = 'CONNECT_GOOGLE_HEALTH_MODE = "open"\nGOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL = "2027-12-31"';
  const errs = (rec, today = "2027-02-01", t = toml(open)) => checkVerification({ toml: t, record: rec, descriptor, today });
  assert.match(errs(record).join(), /approved_at/);
  assert.match(errs(approved({ assessment_valid_until: "2027-01-31" }), "2027-02-01", toml('CONNECT_GOOGLE_HEALTH_MODE = "open"\nGOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL = "2027-01-31"')).join(), /in the past/);
  assert.match(errs(approved({ scopes: S.slice(0, 2) })).join(), /scopes/);
  assert.match(errs(approved(), "2027-02-01", toml('CONNECT_GOOGLE_HEALTH_MODE = "open"')).join(), /GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL/);
  assert.deepEqual(errs(approved()), [], "a complete record with matching config passes");
  assert.match(checkVerification({ toml: `[vars]\nCONNECT_GOOGLE_HEALTH_MODE = "open"\n`, record, descriptor, today: "2027-02-01" }).join(), /approved_at/, "top-level [vars] counts as production");
});

test("guard: staging may open for testers; the record must always match the descriptor", () => {
  assert.deepEqual(checkVerification({ toml: toml("", 'CONNECT_GOOGLE_HEALTH_MODE = "open"'), record, descriptor, today: "2027-02-01" }), []);
  const drift = { providers: { google_health: { ...record.providers.google_health, scopes: [...S, "https://www.googleapis.com/auth/googlehealth.location.readonly"] } } };
  assert.match(checkVerification({ toml: toml(""), record: drift, descriptor, today: "2027-02-01" }).join(), /scopes/);
  assert.match(checkVerification({ toml: toml("", 'CONNECT_GOOGLE_HEALTH_MODE = "opn"'), record, descriptor, today: "2027-02-01" }).join(), /invite_only or open/);
});
