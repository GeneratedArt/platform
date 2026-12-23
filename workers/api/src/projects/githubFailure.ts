import type { Context } from "hono";
import type { GitHubError } from "../lib/github";
import { logError } from "../lib/log";

/**
 * Answers a failed GitHub call without its text (REL-606 #97). GitHub's reply
 * can name our organisation, token scopes or setup steps, so it goes to the
 * log only. The maker gets a fixed code. GitHub's own 401 and 403 concern our
 * token, not the maker's session, so they answer 502.
 */
export function githubFailure(c: Context, event: string, err: GitHubError) {
  const detail = typeof err.detail === "string" ? err.detail : JSON.stringify(err.detail ?? "");
  logError(c.get("requestId"), event, new Error(`${err.message} ${detail.slice(0, 200)}`));
  const status = err.status === 404 || err.status === 409 || err.status === 503 ? err.status : 502;
  return c.json({ error: err.message.replace(/:.*$/s, "") }, status);
}
