// Test Cloudflare Access signer (REL-509 #76): a local RSA key set served
// through a stubbed fetch of https://{team}/cdn-cgi/access/certs.
import { generateKeyPairSync, createSign } from "node:crypto";

export const TEAM = "ga-test.cloudflareaccess.com";
export const AUD = "aud-test-0123456789abcdef";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const KID = "kid-test-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };

const b64u = (b) => Buffer.from(b).toString("base64url");
export function accessToken(email, { aud = AUD, iss = `https://${TEAM}`, exp = Math.floor(Date.now() / 1000) + 600, kid = KID, wrongKey = false, alg = "RS256" } = {}) {
  const head = b64u(JSON.stringify({ alg, kid, typ: "JWT" }));
  const body = b64u(JSON.stringify({ aud: [aud], email, exp, iat: exp - 600, nbf: exp - 600, iss, type: "app", sub: "s" }));
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(wrongKey ? other.privateKey : privateKey);
  return `${head}.${body}.${b64u(sig)}`;
}

export let certFetches = 0;
export function installAccessFetch() {
  const orig = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url === `https://${TEAM}/cdn-cgi/access/certs`) {
      certFetches++;
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return orig(input, init);
  };
  return () => (globalThis.fetch = orig);
}
export const ACCESS_ENV = { ADMIN_WORKBENCH_ENABLED: "1", CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };
export const asOperator = (email, opts) => ({ "Cf-Access-Jwt-Assertion": accessToken(email, opts) });
