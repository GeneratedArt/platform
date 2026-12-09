// REL-101 (#32): the consumer section of scripts/smoke_api.mjs.
//
// Runs against `wrangler dev` with the local D1 databases, after the maker
// section. Sessions are seeded straight into the local CONSUMER_DB (the
// guest route needs Turnstile, which the CI .dev.vars leave unset), so this
// section only runs when BASE is a loopback address; elsewhere it reports
// itself skipped and adds no result.
//
// Covers the smoke bullets of #32:
//   - GET /v1/session: seeded guest 200 kind 'guest' + no-store; no cookie
//     401 unauthenticated; expired or revoked 401 session_expired with a
//     cookie-clearing Set-Cookie;
//   - isolation both ways: the consumer cookie alone is 401 on the maker
//     routes; the maker ga_session alone is 401 on GET /v1/session;
//   - DELETE /v1/session: foreign or missing Origin 403 origin_forbidden and
//     the row is not revoked; the allowed Origin 204 and revoked_at is set;
//   - no token grant: token_accounts and token_ledger row counts in the
//     maker DB are unchanged across the section;
//   - logs: when WORKER_LOG names the wrangler dev log, no line carries a
//     seeded token or its id_hash.
// Synthetic rows only (ids start with "smk_"); nothing is cleaned up because
// the local state is thrown away with the run.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const COOKIE = "__Host-ga_c";
const token = () => randomBytes(32).toString("base64url");
const sha = (t) => createHash("sha256").update(t).digest("hex");
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

function d1(binding, sql) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", binding, "--local", "--json", "--command", sql], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  const parsed = JSON.parse(out);
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((r) => r.results ?? []);
}

export function isLoopback(base) {
  try {
    const h = new URL(base).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
  } catch {
    return false;
  }
}

/**
 * @param {{ BASE: string, ORIGIN: string, record: (name: string, ok: boolean, detail?: string) => void, makerCookie: string }} ctx
 */
export async function runConsumerSmoke({ BASE, ORIGIN, record, makerCookie }) {
  if (!isLoopback(BASE)) {
    console.log(`SKIP  consumer section: BASE ${BASE} is not local; sessions are seeded into the local D1`);
    return;
  }
  const call = async (method, path, { cookie, origin = ORIGIN } = {}) => {
    const headers = {};
    if (origin) headers.Origin = origin;
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(BASE + path, { method, headers, redirect: "manual" });
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await res.json().catch(() => null) : await res.text();
    return { status: res.status, data, headers: res.headers };
  };
  const counts = () =>
    d1("DB", "SELECT (SELECT COUNT(*) FROM token_accounts) AS accounts, (SELECT COUNT(*) FROM token_ledger) AS ledger")[0];
  const before = counts();

  // Seed: a guest with a live session, one expired, one revoked; a member
  // with an email identity and a live session.
  const now = Math.floor(Date.now() / 1000);
  const run = randomBytes(4).toString("hex");
  const guest = `smk_g_${run}`;
  const member = `smk_m_${run}`;
  const live = token(), expired = token(), revoked = token(), memberTok = token(), del = token();
  const sess = (t, acct, exp, rev = "NULL") =>
    `INSERT INTO sessions (id_hash, account_id, created_at, last_seen_at, expires_at, revoked_at) VALUES (${q(sha(t))}, ${q(acct)}, ${now}, ${now}, ${exp}, ${rev});`;
  d1(
    "CONSUMER_DB",
    [
      `INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (${q(guest)}, 'guest', ${now}, ${now});`,
      `INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (${q(member)}, 'member', ${now}, ${now});`,
      `INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (${q(`smk_i_${run}`)}, ${q(member)}, 'email', ${q(`smoke-${run}@example.test`)}, ${now}, ${now});`,
      sess(live, guest, now + 3600),
      sess(expired, guest, now - 60),
      sess(revoked, guest, now + 3600, now - 1),
      sess(memberTok, member, now + 3600),
      sess(del, guest, now + 3600),
    ].join(" "),
  );
  const c = (t) => `${COOKIE}=${t}`;
  const clears = (r) => {
    const sc = r.headers.get("set-cookie") || "";
    return sc.includes(`${COOKIE}=`) && /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(sc);
  };

  {
    const r = await call("GET", "/v1/session", { cookie: c(live) });
    record(
      "consumer: GET /v1/session with a seeded guest → 200 kind guest, no-store",
      r.status === 200 && r.data?.account?.kind === "guest" && r.data?.account?.id === guest && /no-store/.test(r.headers.get("cache-control") || ""),
      `status=${r.status} kind=${r.data?.account?.kind}`,
    );
    const m = await call("GET", "/v1/session", { cookie: c(memberTok) });
    record("consumer: GET /v1/session with a seeded member → 200 kind member", m.status === 200 && m.data?.account?.kind === "member", `status=${m.status}`);
  }
  {
    const r = await call("GET", "/v1/session");
    record("consumer: GET /v1/session with no cookie → 401 unauthenticated", r.status === 401 && r.data?.error === "unauthenticated", `status=${r.status} ${JSON.stringify(r.data)}`);
  }
  for (const [label, t] of [["an expired", expired], ["a revoked", revoked]]) {
    const r = await call("GET", "/v1/session", { cookie: c(t) });
    record(
      `consumer: GET /v1/session with ${label} session → 401 session_expired, cookie cleared`,
      r.status === 401 && r.data?.error === "session_expired" && clears(r),
      `status=${r.status} ${JSON.stringify(r.data)} set-cookie=${r.headers.get("set-cookie") ? "present" : "absent"}`,
    );
  }

  // Isolation, consumer → maker.
  for (const [method, path] of [["GET", "/v1/me"], ["GET", "/v1/tokens/account"], ["POST", "/v1/projects"], ["GET", "/v1/internal/stats"]]) {
    const r = await call(method, path, { cookie: c(memberTok) });
    record(`consumer: the consumer cookie alone on ${method} ${path} → 401`, r.status === 401, `status=${r.status}`);
  }
  // Isolation, maker → consumer.
  {
    const ok = /^ga_session=./.test(makerCookie || "");
    const r = ok ? await call("GET", "/v1/session", { cookie: makerCookie }) : { status: 0 };
    record("consumer: a maker ga_session alone on GET /v1/session → 401", ok && r.status === 401, ok ? `status=${r.status}` : "no maker session from the maker section");
  }

  // Origin check on DELETE /v1/session.
  const revokedAt = () => d1("CONSUMER_DB", `SELECT revoked_at FROM sessions WHERE id_hash = ${q(sha(del))}`)[0]?.revoked_at ?? null;
  for (const [label, origin] of [["Origin https://evil.example", "https://evil.example"], ["no Origin", null]]) {
    const r = await call("DELETE", "/v1/session", { cookie: c(del), origin });
    record(
      `consumer: DELETE /v1/session with ${label} → 403 origin_forbidden, not revoked`,
      r.status === 403 && r.data?.error === "origin_forbidden" && revokedAt() === null,
      `status=${r.status} ${JSON.stringify(r.data)}`,
    );
  }
  {
    const r = await call("DELETE", "/v1/session", { cookie: c(del) });
    const at = revokedAt();
    record("consumer: DELETE /v1/session with the allowed Origin → 204, revoked_at set", r.status === 204 && at !== null, `status=${r.status} revoked_at=${at}`);
  }

  const after = counts();
  record(
    "consumer: no token grant (token_accounts and token_ledger counts unchanged)",
    after.accounts === before.accounts && after.ledger === before.ledger,
    `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
  );

  if (process.env.WORKER_LOG) {
    let text = "";
    try {
      text = readFileSync(process.env.WORKER_LOG, "utf8");
    } catch (e) {
      record("consumer: worker log readable for the token check", false, e.code || String(e));
      return;
    }
    const secrets = [live, expired, revoked, memberTok, del].flatMap((t) => [t, sha(t)]);
    const hits = text.split("\n").filter((l) => secrets.some((s) => l.includes(s))).length;
    record("consumer: no worker log line carries a seeded token or its id_hash", hits === 0, `lines=${hits}`);
  } else {
    console.log("SKIP  consumer: worker log token check (set WORKER_LOG to the wrangler dev log)");
  }
}
