// Consent routes (REL-302 #44).
//   GET  /v1/consents/texts?locale=en       public
//   POST /v1/consents                       requireAllowedOrigin, requireConsumer
//   GET  /v1/consents                       requireConsumer
//   GET  /v1/consents/:id/receipt[?format=text]  requireConsumer, owner only (else 404)
//   POST /v1/consents/:id/withdraw          requireAllowedOrigin, requireConsumer, owner only
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { readStrictJson, strictError } from "../consumer/body";
import { nowSeconds } from "../consumer/session";
import { checkRateLimit } from "../lib/rateLimit";
import {
  ensurePrincipal,
  getEvent,
  insertEventStmt,
  latestEventForAccount,
  latestEventsForAccount,
  principalsFor,
  withdrawalOf,
  type ConsentEventRow,
} from "../db/consents";
import {
  AGE_STATEMENT,
  CURRENT_POLICY_VERSION,
  LOCALES,
  PURPOSES,
  ageHash,
  textHash,
  textsFor,
  type Purpose,
} from "./texts";
import { buildReceipt, receiptText } from "./receipt";
import { WITHDRAW_EFFECTS, mailPendingReceipts, siteOrigin } from "./service";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export async function consentTextsHandler(c: Ctx) {
  const locale = c.req.query("locale") ?? "en";
  const texts = textsFor(locale);
  if (!texts) return c.json({ error: "unknown_locale" }, 400);
  return c.json({
    policy_version: CURRENT_POLICY_VERSION,
    draft: true,
    age_statement: { text: AGE_STATEMENT.text, note: AGE_STATEMENT.note, text_hash: await ageHash(CURRENT_POLICY_VERSION) },
    texts: await Promise.all(
      texts.map(async (t) => ({ ...t, text_hash: await textHash(CURRENT_POLICY_VERSION, t) })),
    ),
  });
}

function view(given: ConsentEventRow, withdrawn: ConsentEventRow | null) {
  return {
    id: given.id,
    purpose: given.purpose,
    title: textsFor("en")!.find((t) => t.purpose === given.purpose)!.title,
    state: withdrawn ? "withdrawn" : "given",
    given_at: given.created_at,
    withdrawn_at: withdrawn?.created_at ?? null,
    policy_version: given.policy_version,
  };
}

export async function createConsentHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const db = c.env.CONSUMER_DB!;
  const body = await readStrictJson(c, ["purpose", "policy_version", "text_hash", "age_18", "locale"]);
  if (!body.ok) return strictError(c, body);
  const { purpose, policy_version, text_hash, age_18, locale } = body.data;
  if (typeof purpose !== "string" || typeof policy_version !== "string" || typeof text_hash !== "string" || typeof locale !== "string") {
    return c.json({ error: "invalid_body" }, 400);
  }
  if (!(PURPOSES as readonly string[]).includes(purpose)) return c.json({ error: "unknown_purpose" }, 400);
  if (!(LOCALES as readonly string[]).includes(locale)) return c.json({ error: "invalid_body" }, 400);
  const text = textsFor(locale)!.find((t) => t.purpose === purpose)!;
  if (policy_version !== CURRENT_POLICY_VERSION || text_hash !== (await textHash(CURRENT_POLICY_VERSION, text))) {
    return c.json({ error: "stale_consent_text" }, 409);
  }
  if (age_18 !== true) return c.json({ error: "age_declaration_required" }, 422);

  const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `consent:${consumer.accountId}`, limit: 30, windowSeconds: 3600 });
  if (!rl.ok) {
    c.header("Retry-After", String(Math.max(1, rl.resetAt - nowSeconds())));
    return c.json({ error: "rate_limited" }, 429);
  }

  const now = nowSeconds();
  const principal = await ensurePrincipal(db, consumer.accountId, now);
  const latest = await latestEventForAccount(db, consumer.accountId, purpose);
  const origin = siteOrigin(c.env);
  if (latest && latest.event_type === "given" && latest.text_hash === text_hash) {
    return c.json({ consent: view(latest, null), receipt: buildReceipt(latest, null, text, { siteOrigin: origin, issuedAt: now }) }, 200);
  }
  const ev: ConsentEventRow = {
    id: crypto.randomUUID(),
    principal_id: principal,
    purpose: purpose as Purpose,
    event_type: "given",
    policy_version,
    text_hash,
    locale,
    age_declared_18: 1,
    recipients_json: JSON.stringify(text.recipients),
    retention_json: JSON.stringify(text.retention),
    supersedes_id: null,
    created_at: now,
  };
  await insertEventStmt(db, ev).run();
  c.executionCtx.waitUntil(mailPendingReceipts(c.env, consumer.accountId).catch(() => 0));
  return c.json({ consent: view(ev, null), receipt: buildReceipt(ev, null, text, { siteOrigin: origin, issuedAt: now }) }, 201);
}

export async function listConsentsHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const db = c.env.CONSUMER_DB!;
  const out = [];
  for (const latest of await latestEventsForAccount(db, consumer.accountId)) {
    if (latest.event_type === "given") out.push(view(latest, null));
    else if (latest.supersedes_id) {
      const given = await getEvent(db, latest.supersedes_id);
      if (given) out.push(view(given, latest));
    }
  }
  out.sort((a, b) => PURPOSES.indexOf(a.purpose) - PURPOSES.indexOf(b.purpose));
  return c.json({ consents: out });
}

// Resolves :id to a given event owned by the caller, or null (→ 404).
async function ownedGiven(c: Ctx): Promise<ConsentEventRow | null> {
  const consumer = c.get("consumer")!;
  const db = c.env.CONSUMER_DB!;
  const id = c.req.param("id") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const principals = await principalsFor(db, consumer.accountId);
  let ev = await getEvent(db, id);
  if (!ev || !principals.includes(ev.principal_id)) return null;
  if (ev.event_type === "withdrawn") ev = ev.supersedes_id ? await getEvent(db, ev.supersedes_id) : null;
  return ev;
}

export async function consentReceiptHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const given = await ownedGiven(c);
  if (!given) return c.json({ error: "not_found" }, 404);
  const db = c.env.CONSUMER_DB!;
  const withdrawn = await withdrawalOf(db, given.id);
  const text = (textsFor(given.locale) ?? textsFor("en")!).find((t) => t.purpose === given.purpose)!;
  const receipt = buildReceipt(given, withdrawn, text, { siteOrigin: siteOrigin(c.env), issuedAt: nowSeconds() });
  if (c.req.query("format") === "text") {
    c.header("Content-Type", "text/plain; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="consent-receipt.txt"');
    return c.body(receiptText(receipt));
  }
  return c.json({ receipt });
}

export async function withdrawConsentHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const db = c.env.CONSUMER_DB!;
  const target = await ownedGiven(c);
  if (!target) return c.json({ error: "not_found" }, 404);
  // Withdraw the purpose's current consent (which may be a newer given
  // event than :id). Already withdrawn: same 200, nothing written.
  const latest = await latestEventForAccount(db, consumer.accountId, target.purpose);
  if (!latest || latest.event_type === "withdrawn") {
    const given = latest?.supersedes_id ? await getEvent(db, latest.supersedes_id) : target;
    return c.json({ consent: { id: given!.id, purpose: given!.purpose, state: "withdrawn", withdrawn_at: latest?.created_at ?? null }, effects: [] });
  }
  const now = nowSeconds();
  const ev: ConsentEventRow = {
    ...latest,
    id: crypto.randomUUID(),
    event_type: "withdrawn",
    supersedes_id: latest.id,
    created_at: now,
  };
  try {
    await insertEventStmt(db, ev).run();
  } catch (err) {
    // A concurrent withdrawal won the unique supersedes_id index.
    if (!/UNIQUE/i.test(String(err))) throw err;
    const w = await withdrawalOf(db, latest.id);
    return c.json({ consent: { id: latest.id, purpose: latest.purpose, state: "withdrawn", withdrawn_at: w?.created_at ?? now }, effects: [] });
  }
  const effects: string[] = [];
  for (const fx of WITHDRAW_EFFECTS[latest.purpose]) effects.push(...(await fx(c.env, consumer.accountId)));
  return c.json({ consent: { id: latest.id, purpose: latest.purpose, state: "withdrawn", withdrawn_at: now }, effects });
}
