// PUT / GET / DELETE /v1/drafts/current (REL-102 #42).
//
// The server keeps entry path, style and step only. Any other key —
// samples, window times, labels, recipe points — is 400 unknown_field and
// nothing is stored. Body limit 1 KB, checked before parsing.
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { deleteDraft, getDraft, upsertDraft, type DraftRow } from "../db/consumerDrafts";
import { readStrictJson, strictError } from "./body";
import { nowSeconds } from "./session";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const DRAFT_TTL_S = 30 * 24 * 60 * 60; // D12: browser draft 30 days.
export const ENTRY_PATHS = ["connect", "import", "sample"] as const;
// Server allow-list of engine styles. Until REL-304 (#35) fixes the list,
// these are DATA_STYLES in client/make.ts.
export const STYLE_IDS = ["flow", "pigment", "diffuse", "light", "geo", "type"] as const;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function view(d: DraftRow) {
  return {
    draft_id: d.draft_id,
    entry_path: d.entry_path,
    style_id: d.style_id,
    step: d.step,
    updated_at: d.updated_at,
    expires_at: d.expires_at,
  };
}

export async function putDraftHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const body = await readStrictJson(c, ["draft_id", "entry_path", "style_id", "step"]);
  if (!body.ok) return strictError(c, body);
  const { draft_id, entry_path, style_id, step } = body.data;
  if (typeof draft_id !== "string" || !UUID_V4.test(draft_id)) return c.json({ error: "invalid_body" }, 400);
  if (typeof entry_path !== "string" || !(ENTRY_PATHS as readonly string[]).includes(entry_path)) return c.json({ error: "invalid_body" }, 400);
  if (typeof step !== "number" || !Number.isInteger(step) || step < 1 || step > 5) return c.json({ error: "invalid_body" }, 400);
  if (typeof style_id !== "string") return c.json({ error: "invalid_body" }, 400);
  if (!(STYLE_IDS as readonly string[]).includes(style_id)) return c.json({ error: "unknown_style" }, 400);
  const now = nowSeconds();
  const row = await upsertDraft(c.env.CONSUMER_DB!, {
    accountId: consumer.accountId,
    draftId: draft_id,
    entryPath: entry_path,
    styleId: style_id,
    step,
    now,
    expiresAt: now + DRAFT_TTL_S,
  });
  return c.json({ draft: view(row) });
}

export async function getDraftHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const row = await getDraft(c.env.CONSUMER_DB!, consumer.accountId);
  // Expired rows are ignored on read; REL-309 (#77) deletes them.
  if (!row || row.expires_at <= nowSeconds()) return c.json({ error: "no_draft" }, 404);
  return c.json({ draft: view(row) });
}

export async function deleteDraftHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  await deleteDraft(c.env.CONSUMER_DB!, consumer.accountId);
  c.header("Cache-Control", "no-store");
  return c.body(null, 204);
}
