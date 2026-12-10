// REL-213 (#87): renewal reminder (fake clock) and the CI configuration guard.
// Synthetic dates and records only; no approval is recorded or implied.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { checkVerification, checkDisclosure, disclosureText, sha256 } from "../../../scripts/lib/provider-verification.mjs";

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

// ---------------------------------------------------------------- disclosure across modes (#87)
// The text below is a placeholder for the tests, not a disclosure: OWNER + COUNSEL write the real one.
const PLACEHOLDER = `<section data-disclosure="google-limited-use"><h2>Placeholder heading</h2>
  <p>SYNTHETIC placeholder text for the check &amp; nothing else.</p><div><p>Nested part.</p></div></section><p>after</p>`;
const placeholderHash = sha256(disclosureText(PLACEHOLDER, "google-limited-use"));
const rec = (d = {}) => ({ providers: { google_health: { scopes: [], disclosure: { page: "privacy/health-data/index.html", block: "google-limited-use", text_sha256: null, approved_by: null, approved_on: null, ...d } } } });
const tomlFor = (sections) => Object.entries(sections).map(([sec, mode]) => `[${sec}]\nCONNECT_GOOGLE_HEALTH_MODE = "${mode}"\n`).join("\n");

test("disclosureText reads the whole block (nested elements, entities) and nothing after it", () => {
  assert.equal(disclosureText(PLACEHOLDER, "google-limited-use"), "Placeholder heading SYNTHETIC placeholder text for the check & nothing else. Nested part.");
  assert.equal(disclosureText("<p>no block</p>", "google-limited-use"), null);
  assert.equal(disclosureText(null, "google-limited-use"), null);
  // Each entity is decoded once: an escaped entity stays literal text.
  const esc = (t) => disclosureText(`<section data-disclosure="b">${t}</section>`, "b");
  assert.equal(esc("A &amp;quot;B&amp;quot; &amp;amp; C"), "A &quot;B&quot; &amp; C");
  assert.equal(esc("&quot;x&quot; &#39;y&rsquo; &amp; z"), `"x" 'y' & z`);
});

test("disclosure, invite_only or unset (the default): passes without a block and says it is still needed", () => {
  for (const toml of ["", tomlFor({ vars: "invite_only" }), tomlFor({ "env.production.vars": "invite_only" })]) {
    const r = checkDisclosure({ toml, record: rec(), page: "<main></main>" });
    assert.deepEqual(r.errs, [], toml);
    assert.ok(r.notes.some((n) => /required before production opens/.test(n)));
  }
});

test("disclosure, staging open: a note without the block (listed testers), never an error", () => {
  const r = checkDisclosure({ toml: tomlFor({ "env.staging.vars": "open" }), record: rec(), page: "<main></main>" });
  assert.deepEqual(r.errs, []);
  assert.ok(r.notes.some((n) => /for testers/.test(n)));
});

test("disclosure, production open: fails closed without the block, without an approved hash, or without approval", () => {
  for (const sec of ["vars", "env.production.vars"]) {
    const toml = tomlFor({ [sec]: "open" });
    const none = checkDisclosure({ toml, record: rec(), page: "<main></main>" }).errs.join("\n");
    assert.match(none, /no data-disclosure="google-limited-use" block/);
    assert.match(none, /no approved disclosure text/);
    assert.match(none, /no approved_by and approved_on/);
    const unapproved = checkDisclosure({ toml, record: rec(), page: PLACEHOLDER }).errs.join("\n");
    assert.doesNotMatch(unapproved, /no data-disclosure/);
    assert.match(unapproved, /no approved disclosure text/);
    const ok = checkDisclosure({ toml, record: rec({ text_sha256: placeholderHash, approved_by: "SYNTHETIC", approved_on: "2027-01-01" }), page: PLACEHOLDER });
    assert.deepEqual(ok.errs, [], sec);
  }
});

test("disclosure, any mode: an approved text that changed or vanished from the page is an error", () => {
  const approved = rec({ text_sha256: placeholderHash, approved_by: "SYNTHETIC", approved_on: "2027-01-01" });
  for (const toml of ["", tomlFor({ "env.production.vars": "open" })]) {
    assert.match(checkDisclosure({ toml, record: approved, page: PLACEHOLDER.replace("Nested part.", "Edited part.") }).errs.join("\n"), /differs from the approved text/);
    assert.match(checkDisclosure({ toml, record: approved, page: "<main></main>" }).errs.join("\n"), /approved google-limited-use disclosure block is missing/);
  }
  assert.match(checkDisclosure({ toml: "", record: rec({ text_sha256: "abc" }), page: PLACEHOLDER }).errs.join("\n"), /must be null or 64 hex/);
});

test("the committed record and page: no approved disclosure, and the repository's own configuration passes", () => {
  const root = new URL("../../../", import.meta.url);
  const record = JSON.parse(readFileSync(new URL("docs/release/provider-verification.json", root), "utf8"));
  assert.equal(record.providers.google_health.disclosure.text_sha256, null, "no disclosure approval is recorded");
  assert.equal(record.providers.google_health.disclosure.approved_by, null);
  const r = checkDisclosure({ toml: readFileSync(new URL("workers/api/wrangler.toml", root), "utf8"), record, page: readFileSync(new URL("privacy/health-data/index.html", root), "utf8") });
  assert.deepEqual(r.errs, []);
});
