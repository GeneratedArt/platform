// Shared helpers for the REL-004a (#25) sandbox probes.
//
// Two guarantees, both unit-tested without network in test/probe_redaction.test.mjs:
//  - assertSandbox*: a probe refuses to run unless the key or host is recognisably a sandbox one,
//    so no live charge or live print order can result from running a probe by mistake.
//  - redact / writeTranscript: transcripts committed to docs/release/transcripts/ never contain a
//    key, a bearer or basic credential, an email address, or a value of a sensitive field.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class ProbeRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "ProbeRefused";
  }
}

// Stripe: secret keys are sk_test_… or sk_live_…, restricted keys rk_test_… / rk_live_….
// Only *_test_ keys are accepted.
export function assertSandboxPaymentKey(key) {
  if (typeof key !== "string" || key.length < 12) throw new ProbeRefused("payment key missing");
  if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key)) {
    throw new ProbeRefused("payment key is not a sandbox (test-mode) key; refusing to run");
  }
}

// Supplier: the base URL must be https and its host must contain a 'sandbox' label.
export function assertSandboxSupplierBase(base) {
  let url;
  try {
    url = new URL(base);
  } catch {
    throw new ProbeRefused("supplier base URL missing or invalid");
  }
  if (url.protocol !== "https:") throw new ProbeRefused("supplier base must be https");
  const labels = url.hostname.toLowerCase().split(".");
  if (!labels.some((l) => l === "sandbox" || l.startsWith("sandbox-") || l.endsWith("-sandbox"))) {
    throw new ProbeRefused(`supplier host ${url.hostname} is not recognisably a sandbox host; refusing to run`);
  }
}

const SENSITIVE_KEYS = /^(authorization|x-api-key|api[_-]?key|secret|password|token|cookie|set-cookie|email|customer_email|phone|name|line1|line2|address1|address2|postal_code|postalcode|zip|street)$/i;

const PATTERNS = [
  [/\b(sk|rk|pk|whsec)_(test|live)_[A-Za-z0-9]+/g, "[redacted-key]"],
  [/\bwhsec_[A-Za-z0-9]+/g, "[redacted-key]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]"],
];

export function redactString(s, extraSecrets = []) {
  let out = s;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join("[redacted-secret]");
  }
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function redact(value, extraSecrets = []) {
  if (typeof value === "string") return redactString(value, extraSecrets);
  if (Array.isArray(value)) return value.map((v) => redact(v, extraSecrets));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEYS.test(k) && v != null && v !== "" ? "[redacted]" : redact(v, extraSecrets);
    }
    return out;
  }
  return value;
}

// A transcript is a list of {step, request:{method, path, headers?, body?}, response:{status, body}}.
export function renderTranscript(meta, steps, extraSecrets = []) {
  const doc = { ...meta, steps };
  const text = JSON.stringify(redact(doc, extraSecrets), null, 2) + "\n";
  // Belt and braces: the rendered text must not contain any raw secret.
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6 && text.includes(secret)) throw new Error("redaction failed");
  }
  return text;
}

export function writeTranscript(path, meta, steps, extraSecrets = []) {
  const text = renderTranscript(meta, steps, extraSecrets);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return text;
}

export function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}
