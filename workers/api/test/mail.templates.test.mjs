// REL-110 (#33) templates: closed params, text + HTML, no artwork inputs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./helpers/app.mjs";

const reg = await loadModule("src/mail/templates/registry.ts", "mail-registry");

// Sentinel values in the style of REL-510a (#40): if any of these reached a
// template they would show up verbatim in its output.
const SENTINELS = ["61.8732", "1700000123", "Pixel Watch 9 SENTINEL", "0x5EED", "GA-EXAMPLE-K-0001", "heart_rate"];

test("registry: every template declares closed params with no artwork input", () => {
  const names = Object.keys(reg.TEMPLATES);
  assert.ok(names.includes("sign_in_code"));
  for (const name of names) {
    const def = reg.TEMPLATES[name];
    assert.equal(def.name, name);
    assert.ok(Number.isInteger(def.version) && def.version >= 1);
    for (const key of def.paramKeys) {
      for (const pat of reg.FORBIDDEN_PARAM_PATTERNS) {
        assert.ok(!pat.test(key), `${name}.${key} matches forbidden ${pat}`);
      }
    }
  }
});

test("registry: unknown template and unknown or forbidden params are refused", () => {
  assert.throws(() => reg.renderTemplate("nope", {}), /unknown_template/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "123456", expires_minutes: 10, recipe: [1, 2] }), /unknown_param:recipe/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "123456", expires_minutes: 10, device: "x" }), /unknown_param:device/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "12345", expires_minutes: 10 }), /bad_param:code/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "<b>12</b>", expires_minutes: 10 }), /bad_param:code/);
  assert.throws(() => reg.renderTemplate("sign_in_code", { code: "123456" }), /bad_param:expires_minutes/);
});

test("sign_in_code: code in text and HTML body, never in the subject; no link, image or tracking", () => {
  const { rendered, version } = reg.renderTemplate("sign_in_code", { code: "482910", expires_minutes: 10 });
  assert.equal(version, 1);
  assert.doesNotMatch(rendered.subject, /\d{6}/);
  assert.match(rendered.text, /482910/);
  assert.match(rendered.html, /482910/);
  assert.match(rendered.text, /10 minutes/);
  assert.match(rendered.text, /did not ask/);
  for (const part of [rendered.text, rendered.html]) {
    assert.doesNotMatch(part, /https?:\/\//, "no link");
    assert.doesNotMatch(part, /<img|<link|url\(|@import|<script/i, "no remote resource");
    for (const s of SENTINELS) assert.ok(!part.includes(s), `sentinel ${s}`);
  }
});

test("layout: HTML-escapes every interpolated string", async () => {
  const layout = await loadModule("src/mail/templates/layout.ts", "mail-layout");
  const r = layout.layout("<s>", { paragraphs: ["a <b>&\"'"], footer: "<i>" });
  assert.ok(!r.html.includes("<b>"));
  assert.ok(r.html.includes("&lt;b&gt;&amp;&quot;&#39;"));
  assert.ok(r.html.includes("<title>&lt;s&gt;</title>"));
});
