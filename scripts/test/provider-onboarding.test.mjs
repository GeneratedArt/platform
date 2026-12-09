// REL-212 (#31) acceptance tests for the onboarding record and the authorise-URL helper.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { D1_SCOPES, loadRecord, openItems, validateRecord } from "../lib/provider-onboarding.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const md = join(root, "docs/release/provider-onboarding/google-health.md");
const fresh = () => structuredClone(loadRecord(md).record);
const { buildAuthorizeUrl } = await import(pathToFileURL(join(root, "workers/api/scripts/build_authorize_url.mjs")).href);

test("record: the committed record validates and claims no approval", () => {
  const { record, raw } = loadRecord(md);
  assert.deepEqual(validateRecord(record, raw), []);
  assert.deepEqual(record.evidenced_approvals, []);
  assert.equal(record.path_classes.invite_only.available, false);
  assert.equal(record.path_classes.verified_live.available, false);
  assert.ok(openItems(record).length > 10);
});

test("evidence: progress claimed without evidence fails", () => {
  const cases = [
    (r) => (r.terms_log[0].status = "read"),
    (r) => (r.written_request.status = "sent"),
    (r) => (r.projects[0].status = "created"),
    (r) => (r.worker_secrets.staging_set = true),
    (r) => (r.verification.status = "approved"),
    (r) => (r.security_assessment.status = "booked"),
    (r) => r.evidenced_approvals.push({ what: "verification approved" }),
    (r) => (r.path_classes.invite_only.available = true),
    (r) => (r.path_classes.verified_live.available = true),
    (r) => (r.consent_checks.listed_account.status = "passed"),
    (r) => { r.questions[0].status = "permitted"; },
    (r) => Object.assign(r.verification, { status: "approved", submitted_on: "2027-01-01", case_reference: "x" }),
  ];
  for (const [i, mutate] of cases.entries()) {
    const r = fresh();
    mutate(r);
    assert.notDeepEqual(validateRecord(r), [], `case ${i} must fail`);
  }
});

test("evidence: a fully evidenced staging project passes; wrong scopes fail", () => {
  const r = fresh();
  Object.assign(r.projects[0], { status: "created", project_id: "ga-health-staging", client_id: "000-example.apps.googleusercontent.com", consent_screen_status: "testing", scopes: [...D1_SCOPES], evidence: { date: "2026-12-20", reference: "ops log 2026-12-20" } });
  assert.deepEqual(validateRecord(r), []);
  r.projects[0].scopes = [...D1_SCOPES, "https://www.googleapis.com/auth/googlehealth.location.readonly"];
  assert.match(validateRecord(r).join(), /exactly the three D1 scopes/);
});

test("refused branch: (i) or (ii) refused requires D1 superseded and Slice B blocked", () => {
  const r = fresh();
  Object.assign(r.written_request, { status: "replied", channel: "developer support case", date: "2027-01-05", reference: "case 0001", reply_summary: "paid derived goods not permitted", reply_date: "2027-01-20" });
  Object.assign(r.questions[1], { status: "refused", clause: "no clause found", our_reading: "refused in the written reply" });
  assert.match(validateRecord(r).join(), /question ii refused/);
  Object.assign(r.fallback, { fired: true, d1_superseded_by: "D1b", slice_b_blocked: true });
  assert.deepEqual(validateRecord(r), []);
});

test("privacy: secrets and email addresses are refused in the record", () => {
  const r = fresh();
  assert.match(validateRecord(r, JSON.stringify(r) + ' "client_secret": "GOCSPX-abc"').join(), /secret/);
  assert.match(validateRecord(r, JSON.stringify(r) + " tester@example.com").join(), /email address/);
});

test("authorise URL: three D1 scopes, no location, no offline access, PKCE S256", () => {
  const u = new URL(buildAuthorizeUrl({ clientId: "x.apps.googleusercontent.com", redirectUri: "https://api.staging.example/v1/connect/google/callback", state: "s", codeVerifier: "v".repeat(50) }));
  assert.deepEqual(u.searchParams.get("scope").split(" ").sort(), [...D1_SCOPES].sort());
  assert.ok(!u.searchParams.get("scope").includes("location"));
  assert.equal(u.searchParams.get("access_type"), "online");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.throws(() => buildAuthorizeUrl({ clientId: "x", redirectUri: "https://evil.example/cb", state: "s", codeVerifier: "v" }));
  assert.throws(() => buildAuthorizeUrl({ clientId: "", redirectUri: "https://api.staging.example/v1/connect/google/callback", state: "s", codeVerifier: "v" }));
});
