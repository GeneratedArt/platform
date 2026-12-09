#!/usr/bin/env node
// REL-212 (#31): print the staging authorisation URL for the manual consent-screen check.
//
// Exactly the three D1 read scopes; no location scope (D14); no offline access and no
// refresh token (D3); PKCE S256. Prints the URL to stdout and the PKCE verifier to stderr
// so the person running the check can complete the token exchange by hand if they choose.
// Makes no network request.
//
// Usage:
//   GOOGLE_HEALTH_CLIENT_ID=<staging client id> node workers/api/scripts/build_authorize_url.mjs \
//     --redirect-uri https://<staging-api-host>/v1/connect/<provider>/callback
//
// The redirect URI must equal the one REL-203 (#70) defines and the one registered on the
// staging OAuth client. The authorization endpoint below is Google's documented OAuth 2.0
// endpoint (grade C in the provider matrix until REL-004a #25 re-reads it).
import { createHash, randomBytes } from "node:crypto";

export const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const D1_SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
];

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function buildAuthorizeUrl({ clientId, redirectUri, state, codeVerifier }) {
  if (!clientId) throw new Error("GOOGLE_HEALTH_CLIENT_ID is not set");
  if (!/^https:\/\/[^/]+\/v1\/connect\/[^/]+\/callback$/.test(redirectUri ?? "") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(redirectUri ?? "")) {
    throw new Error("--redirect-uri must be https://<api host>/v1/connect/<provider>/callback (or a localhost URL)");
  }
  const challenge = b64url(createHash("sha256").update(codeVerifier).digest());
  const u = new URL(AUTH_ENDPOINT);
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", D1_SCOPES.join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("access_type", "online"); // D3: never "offline", so no refresh token
  u.searchParams.set("prompt", "consent");
  return u.toString();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf("--redirect-uri");
  const redirectUri = i > 0 ? process.argv[i + 1] : undefined;
  const codeVerifier = b64url(randomBytes(48));
  const state = b64url(randomBytes(24));
  try {
    const url = buildAuthorizeUrl({ clientId: process.env.GOOGLE_HEALTH_CLIENT_ID, redirectUri, state, codeVerifier });
    process.stderr.write(`state=${state}\ncode_verifier=${codeVerifier}\n(keep these local; do not paste them into an issue)\n`);
    process.stdout.write(url + "\n");
  } catch (e) {
    process.stderr.write(String(e.message) + "\n");
    process.exit(2);
  }
}
