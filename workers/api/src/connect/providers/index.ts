// REL-203 (#70): provider registry and the server-side adapter interface.
//
// An adapter knows how to build the authorise URL, exchange a code (with the PKCE
// verifier and, for confidential clients, the client secret) and revoke a grant. It
// never stores anything. `mock` is listed only when CONNECT_MOCK is exactly "1".
import type { Env } from "../../types";
import { googleHealth } from "./googleHealth";
import { mockProvider } from "./mock";

export interface ScopeInfo {
  key: string;
  label: string;
}

export interface ExchangeResult {
  access_token: string;
  token_type: string;
  expires_in: number;
  /** Scope keys (ours, not provider URLs) the provider says it granted. */
  scopes_granted: string[];
  /** True when the provider sent a refresh_token: D3 forbids keeping one. */
  refresh_token_present: boolean;
}

export interface ExchangeContext {
  env: Env;
  attemptId: string;
  redirectUri: string;
  fetch: typeof fetch;
}

export interface ProviderAdapter {
  key: string;
  scopes: ScopeInfo[];
  access: "invite_only" | "open";
  deleteOnRevoke: "provider_keeps" | "provider_deletes" | "unknown";
  /**
   * REL-207 (#73), the issue's deleteOnRevoke: true when the provider's terms require us to
   * delete pieces made from its data when the visitor disconnects. The keep-or-delete choice is
   * then not offered and delete is applied. (`deleteOnRevoke` above is what the provider does
   * with its own copy, from REL-203.)
   */
  deletePiecesOnDisconnect: boolean;
  /** Base URL the browser reads windows from with the one-shot token. */
  apiBase(env: Env): string;
  isConfigured(env: Env): boolean;
  authorizeUrl(env: Env, p: { redirectUri: string; state: string; codeChallenge: string; scopes: string[] }): string;
  exchangeCode(code: string, verifier: string, ctx: ExchangeContext): Promise<ExchangeResult>;
  revoke(token: string, ctx: { env: Env; fetch: typeof fetch }): Promise<boolean>;
}

export class ProviderError extends Error {
  constructor(public code: "provider_exchange_failed" | "provider_misconfigured", public upstreamStatus?: number) {
    super(code);
  }
}

export type ProviderResolver = (env: Env) => ProviderAdapter[];

export function mockEnabled(env: Env): boolean {
  return env.CONNECT_MOCK === "1";
}

export function isProductionEnv(env: Env): boolean {
  return env.ENVIRONMENT === "production" || env.SENTRY_ENVIRONMENT === "production";
}

/** Access mode for a provider in this environment: the adapter default unless the env overrides it. */
export function accessFor(env: Env, p: ProviderAdapter): "invite_only" | "open" {
  if (p.key === "google_health" && env.CONNECT_GOOGLE_HEALTH_MODE === "open") return "open";
  return p.access;
}

export const defaultProviders: ProviderResolver = (env) => (mockEnabled(env) ? [googleHealth, mockProvider] : [googleHealth]);
