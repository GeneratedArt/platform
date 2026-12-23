export interface Env {
  // REL-508 (#86): issue certificates at first shipment; lookup is 404 when off.
  CERTIFICATES_ENABLED?: string;
  // REL-507 (#85) support intake. Owner values from the #56 policy; unset
  // means "not applicable" on the confirmation.
  SUPPORT_INTAKE_ENABLED?: string;
  SUPPORT_CLAIM_WINDOW_DAYS?: string;
  SUPPORT_RETURNS_ACCEPTED?: string;
  SUPPORT_REPLY_DAYS?: string;
  SUPPORT_PHOTO_RETENTION_DAYS?: string;
  // Turnstile vars are declared below with REL-102 (#42); support shares them.
  DB: D1Database;
  SESSIONS: KVNamespace;
  RATE_LIMIT: KVNamespace;
  CAPTURES?: R2Bucket;
  // REL-002 (#23): private EU-jurisdiction consumer bucket (recipes,
  // previews, print masters). Optional so routes fail closed when unbound.
  // The consumer database binding (CONSUMER_DB) is declared by REL-101 (#32).
  CONSUMER_BUCKET?: R2Bucket;
  // "dev" | "staging" | "production", from wrangler.toml vars. Reported by
  // GET /health; never used to relax a production guard.
  ENVIRONMENT?: string;
  // "1" in tests and CI only: an unlisted log field or message type throws (REL-510 #40).
  LOG_STRICT?: string;
  // REL-604a (#41): product events and alerts. The *_MOCK flags are for CI and
  // local only; check_prod_config.mjs (#112) rejects any *_MOCK in production.
  ANALYTICS?: AnalyticsEngineDataset;
  ANALYTICS_MOCK?: string;
  ALERT_MOCK?: string;
  ALERT_WEBHOOK_URL?: string;
  // REL-604b (#81): ops alert rules. Defaults in src/jobs/alertRules.ts; OPS confirms.
  ALERT_EMAIL_TO?: string;
  ALERT_RULES_DISABLED?: string;
  PRODUCTION_SLA_DAYS?: string;
  REFUND_PENDING_HOURS?: string;
  // REL-605 (#80) part 2: nightly consumer D1 export. All unset = backup off.
  BACKUP_ENABLED?: string;
  BACKUP_D1_DATABASE_ID?: string;
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN_D1_EXPORT?: string; // secret: a token limited to D1 export on the consumer database
  CONSUMER_BACKUPS?: R2Bucket; // EU, private, 30-day lifecycle, no lock
  BACKUP_WORKFLOW?: Workflow;
  // Cloudflare Workers Images binding. Used by the captures resize
  // handler to transform R2 originals to allowlisted widths. When
  // unbound the handler falls back to the original PNG (dev path).
  IMAGES?: {
    input(stream: ReadableStream | ArrayBuffer): {
      transform(opts: { width?: number; height?: number; fit?: string }): {
        output(opts: { format: string; quality?: number }): Promise<{
          response(): Response;
        }>;
      };
    };
  };
  // Public IPFS gateway used to resolve frozen_cid images for OG cards.
  // Defaults to w3s.link when unset.
  IPFS_GATEWAY?: string;
  JWT_SECRET: string;
  // REL-303 (#45): HMAC key for the kept number, ≥ 32 random characters,
  // per environment (wrangler secret put SIGNAL_SALT). Keep reads 503
  // derivation_unconfigured without it. OPS backs it up; losing it loses
  // the numbers, not the pictures.
  SIGNAL_SALT?: string;
  /** Previous signing secret, accepted for verification only during a
   *  rotation window (REL-606 #97). Unset outside a rotation. */
  JWT_SECRET_PREVIOUS?: string;
  /** Maker Origin check (REL-606 #97): unset or "enforce" blocks with 403
   *  bad_origin; "report" only logs (rollback switch). */
  MAKER_ORIGIN_CHECK?: string;
  COOKIE_DOMAIN: string;
  ALLOWED_ORIGINS: string;
  GITHUB_PAT: string;
  GITHUB_ORG: string;
  GITHUB_TEMPLATE_REPO: string;
  GITHUB_MOCK: string;
  CAPTURES_PUBLIC_BASE?: string;
  // Repo (owner/name) the platform commits author profile MDs into.
  // When unset in non-mock mode, PATCH /v1/me still updates D1 but
  // the GitHub mirror commit is skipped (best-effort) and the
  // response advertises that the static page won't update until a
  // human commits the file.
  GITHUB_SITE_REPO?: string;
  // --- Task #6: mint flow ---------------------------------------------------
  // Address of the deployed GAProjectFactory on the configured chain.
  // Worker only returns calldata; the user's wallet sends the tx.
  GA_FACTORY_ADDRESS?: string;
  // EIP-155 chain id; 84532 = Base Sepolia (hackathon), 8453 = Base mainnet.
  GA_CHAIN_ID?: string;
  // Public RPC URL surfaced to the client for read-only contract queries
  // (totalMinted, isCIDLocked) so we don't need a hosted indexer for
  // the hackathon demo.
  GA_RPC_URL?: string;
  // --- Task #15: Frozen artifact + provenance pipeline --------------------
  // web3.storage API token (legacy `Bearer` upload endpoint). Set via
  // `wrangler secret put W3S_TOKEN --env production`. When unset and
  // PINATA_JWT is also unset, POST /freeze returns 503
  // `pinning_unconfigured` rather than silently writing rows with a
  // CID nobody can resolve.
  W3S_TOKEN?: string;
  // Pinata API JWT. Same fail-closed semantics as W3S_TOKEN.
  PINATA_JWT?: string;
  // Mock pinning for dev / determinism tests. Opt-in only — never
  // set in production. When 1, pinBundle() reports both providers as
  // pinned without making any network calls.
  PINNING_MOCK?: string;
  // Observability — all optional, no-op when unset.
  SENTRY_DSN?: string;            // worker exceptions
  SENTRY_DSN_PUBLIC?: string;     // browser-forwarded errors (separate quota)
  SENTRY_ENVIRONMENT?: string;
  SLACK_WEBHOOK_URL?: string;     // uptime probe pages
  ADMIN_USER_IDS?: string;        // csv of users.id allowed on /v1/internal/* (#97)
  UPTIME_PUBLIC_BASE?: string;
  UPTIME_PROJECT_PROBE_URL?: string;
  // --- Render-token service ---------------------------------------------
  // Claude API key for the `anthropic` render-model provider (code
  // generation). Set via `wrangler secret put ANTHROPIC_API_KEY
  // --env production`. When unset, jobs against an `anthropic`-provider
  // model fail with 503 `provider_unconfigured` — no silent fallback.
  ANTHROPIC_API_KEY?: string;
  // Cloudflare Workers AI binding. Powers the `workers_ai` render-model
  // provider (image/texture generation). Hand-typed rather than pulled
  // from @cloudflare/workers-types because the pinned SDK version
  // predates the Ai binding type; the shape below is the subset this
  // Worker actually calls.
  AI?: {
    run(model: string, input: Record<string, unknown>): Promise<unknown>;
  };
  // fal.ai API key for the `fal_custom` render-model provider —
  // creator-trained custom art models (fine-tune / LoRA on a diffusion
  // base) that Workers AI can't host, since its LoRA fine-tuning only
  // covers text model_types. Set via `wrangler secret put FAL_KEY
  // --env production`. Unset: jobs against a `fal_custom` model fail
  // with 503 `provider_unconfigured`.
  FAL_KEY?: string;
  // Address that receives ETH for token-pack purchases. Non-secret (an
  // on-chain address is public by nature) so it lives in [vars]. Until
  // set, POST /v1/tokens/purchase/confirm returns 503
  // `purchase_unconfigured`. Reuses GA_CHAIN_ID / GA_RPC_URL — the same
  // chain the mint flow already reads receipts from.
  TOKEN_TREASURY_ADDRESS?: string;
  // OPT-IN ONLY, mirrors GITHUB_MOCK / PINNING_MOCK. When exactly "1",
  // runInference() returns deterministic canned output with no network
  // call — makes the render pipeline exercisable in `wrangler dev` and
  // in scripts/smoke_api.mjs without an API key or Workers AI binding.
  // Production must NEVER set RENDER_MOCK.
  RENDER_MOCK?: string;
  // --- Dataset Library / training jobs ------------------------------------
  // OPT-IN ONLY, same convention as RENDER_MOCK. When exactly "1", a
  // training job (POST /v1/datasets/:slug/train) completes synchronously
  // in-request with canned weights instead of submitting to fal.ai's
  // queue API — see ai/training.ts for why this differs from the
  // dispatch/poll cron path used in production. Production must NEVER
  // set TRAINING_MOCK.
  TRAINING_MOCK?: string;
  // --- Studio Copilot ------------------------------------------------------
  // OPT-IN ONLY, same convention as RENDER_MOCK/TRAINING_MOCK. When
  // exactly "1", the four /v1/projects/:id/ai/* routes (ai/copilot.ts)
  // return deterministic canned output with no network call. Separate
  // from RENDER_MOCK because the copilot is a distinct surface from the
  // render-model marketplace, even though both call Claude. Production
  // must NEVER set AI_MOCK.
  AI_MOCK?: string;
  // --- Consumer identity (REL-101 #32) -------------------------------------
  // EU-jurisdiction consumer database created by REL-002 (#23). Optional so
  // every consumer route fails closed with 503 `consumer_unconfigured` when
  // the binding is absent instead of throwing. Nothing in this database is
  // joined with `DB`.
  CONSUMER_DB?: D1Database;
  // REL-305 (#46): 32 random bytes, base64. A rotation adds PIECE_KEY_V2
  // and keeps V1 for reads. Keep is 503 storage_unconfigured without it.
  PIECE_KEY_V1?: string;
  PIECE_KEY_V2?: string;
  // REL-305 (#46): "1" enables POST /v1/pieces; anything else gives 503
  // keep_unavailable while list, read and delete keep working (rollback).
  CONSUMER_KEEP_ENABLED?: string;
  // REL-307 (#53): "1" selects the deterministic mock master renderer.
  // Ignored when ENVIRONMENT is "production"; without a renderer, master
  // requests get 503 renderer_unconfigured.
  MASTER_RENDER_MOCK?: string;
  /** Browser Run binding (#53). With SITE_ORIGIN and the piece key it is the print-master renderer. */
  BROWSER?: Fetcher;
  // REL-308 (#54): "1" opens proof creation and approval; anything else is
  // 503 proofs_closed (rollback switch). Reads keep working.
  PROOFS_ENABLED?: string;
  // Sliding session lifetimes in seconds (owner decision, REL-004b #26).
  // Default 30 days each when unset or not a positive integer.
  CONSUMER_SESSION_TTL_GUEST_S?: string;
  CONSUMER_SESSION_TTL_MEMBER_S?: string;
  // --- Transactional mail (REL-110 #33) ------------------------------------
  // Cloudflare Email Sending binding (beta; shape grade B, see
  // src/mail/transports/cloudflare.ts).
  EMAIL?: { send(message: Record<string, unknown>): Promise<unknown> };
  // mock | cloudflare | http. `mock` is refused in production by sendMail
  // and by scripts/check_prod_config.mjs.
  MAIL_TRANSPORT?: string;
  // http | none.
  MAIL_FALLBACK_TRANSPORT?: string;
  MAIL_FROM?: string;
  MAIL_REPLY_TO?: string;
  // Non-production only: comma-separated domains mail may be sent to, so
  // staging cannot mail a real person. Unset outside production = only
  // example.com / example.org / example.net.
  MAIL_ALLOWED_RECIPIENT_DOMAINS?: string;
  MAIL_HTTP_ENDPOINT?: string;
  // Secrets.
  MAIL_HMAC_KEY?: string;
  MAIL_HTTP_API_KEY?: string;
  MAIL_WEBHOOK_SECRET?: string;
  // --- Guest sessions and drafts (REL-102 #42) ------------------------------
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_SITE_KEY?: string;
  // OPT-IN ONLY, dev and CI. Refused in production by check_prod_config.
  TURNSTILE_MOCK?: string;
  // "0" turns POST /v1/session/guest off (503 guest_unavailable).
  CONSUMER_GUEST_ENABLED?: string;
  // --- Email code sign-in (REL-103 #43) -------------------------------------
  // Secret: at least 32 random bytes (any encoding, >= 32 characters).
  // Missing or short: start and verify fail closed with 503.
  EMAIL_CODE_KEY?: string;
  /** REL-105 (#78): "1" opens POST /v1/orders/lookup{,/verify}; unset → 404. */
  ORDER_LOOKUP_ENABLED?: string;
  /** REL-309 (#77): "1" opens DELETE /v1/account; unset → 404. */
  ACCOUNT_DELETE_ENABLED?: string;
  /** REL-104 (#88): "1" opens the passkey routes; unset → 404. */
  PASSKEYS_ENABLED?: string;
  /** REL-108 (#91): "1" opens the wallet link routes; unset → 404 (owner decides the purpose first). */
  WALLET_LINK_ENABLED?: string;
  /** REL-108: chain id the link message must name; default 1. */
  WALLET_LINK_CHAIN_ID?: string;
  /** Relying-party id, e.g. "generatedart.com" (owner decision; changing it invalidates every passkey). */
  WEBAUTHN_RP_ID?: string;
  /** Comma-separated site origins allowed in clientDataJSON. */
  WEBAUTHN_ORIGINS?: string;
  /** REL-309: "1" lets the daily job run; RETENTION_DRY_RUN=1 counts only. */
  RETENTION_ENABLED?: string;
  RETENTION_DRY_RUN?: string;
  /** REL-309: owner decision; unset → deferred phase deletes nothing and alerts. */
  REPRINT_WINDOW_DAYS?: string;
  /** REL-310 (#94): "1" turns the export routes on; otherwise 404. */
  EXPORT_ENABLED?: string;
  /** REL-310: days an export stays downloadable (owner decision, default 7). */
  EXPORT_TTL_DAYS?: string;
  // CONSUMER_BUCKET (declared above by REL-002 #23): the REL-309 deletion
  // ledger copy goes there.
  // "0" turns POST /v1/auth/email/start off (503 signin_unavailable).
  CONSUMER_EMAIL_SIGNIN?: string;
  // --- Wearable connection, one-shot (REL-203 #70) ---------------------------
  // Secret: 32 random bytes, one per environment. Seals __Host-ga_cx and keys the
  // invite-code HMAC and the mock signatures. Missing or short: 503 connect_unconfigured.
  CONNECT_STATE_KEY?: string;
  // OPT-IN ONLY, local and CI: exactly "1" lists the built-in mock provider. Refused in
  // production by check_prod_config and by a 503 connect_misconfigured on every route.
  CONNECT_MOCK?: string;
  // Site origin the callback returns to (/make/ or /account/connections/); also in ALLOWED_ORIGINS.
  CONNECT_RETURN_ORIGIN?: string;
  // API origin used to build the exact redirect_uri: {base}/v1/connect/{provider}/callback.
  CONNECT_CALLBACK_BASE?: string;
  // Google Health OAuth client (REL-204 #71 / REL-212 #31). Unset: google answers 503 connect_unconfigured.
  GOOGLE_HEALTH_CLIENT_ID?: string;
  GOOGLE_HEALTH_CLIENT_SECRET?: string;
  // "invite_only" (default) until REL-213 (#87); "open" lifts the invite gate for google_health.
  CONNECT_GOOGLE_HEALTH_MODE?: string;
  // REL-213 (#87): last day (YYYY-MM-DD) the security assessment is valid; drives the renewal alert.
  GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL?: string;
  // ENVIRONMENT (declared above by REL-002 #23): mail also treats
  // SENTRY_ENVIRONMENT=production as production.
  // --- Supplier (REL-502a #55) ---------------------------------------------
  // SUPPLIER is "mock" (refused in production) or the D7 adapter name.
  // SUPPLIER_API_KEY is a secret (`wrangler secret put SUPPLIER_API_KEY
  // --env <env>`). Any missing value makes getSupplierClient throw
  // supplier_unconfigured; nothing falls back.
  SUPPLIER?: string;
  SUPPLIER_API_BASE?: string;
  SUPPLIER_API_VERSION?: string;
  SUPPLIER_API_KEY?: string;
  // ENVIRONMENT (declared above): mock refusals also treat
  // SENTRY_ENVIRONMENT = "production" as production.
  // --- Quotes and checkout (REL-402 #57) ------------------------------------
  // CHECKOUT_ENABLED must be exactly "1" to issue quotes (else 503
  // checkout_closed). TERMS_VERSION is the published terms version a quote
  // records; unset keeps checkout closed. QUOTE_TTL_MIN: 5..120, default 30.
  CHECKOUT_ENABLED?: string;
  TERMS_VERSION?: string;
  QUOTE_TTL_MIN?: string;
  // --- Payments and orders (REL-403 #59) ------------------------------------
  // PAYMENT_PROVIDER is "fake" (refused in production) or "stripe" (D8).
  // STRIPE_SECRET_KEY is a secret per environment (a sandbox key in
  // staging). SITE_ORIGIN builds the return URL. CHECKOUT_SESSION_TTL_MIN:
  // 30..1440, default 30. ORDER_PAYABLE_HOURS: default 24 (owner, #26).
  PAYMENT_PROVIDER?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_API_VERSION?: string;
  PAYMENT_METHOD_CONFIG_ID?: string;
  SITE_ORIGIN?: string;
  CHECKOUT_SESSION_TTL_MIN?: string;
  ORDER_PAYABLE_HOURS?: string;
  // Webhook signing secrets (REL-404 #60), per environment; PREV only
  // during rotation. Secrets: wrangler secret put ... --env <env>.
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_WEBHOOK_SECRET_PREV?: string;
  // --- Supplier jobs (REL-502b #62) -----------------------------------------
  // CONSUMER_BUCKET (declared above) holds masters/ordered/{order}/.
  // SUPPLIER_TOKEN_KEY: secret, 32+ characters, derives the per-job asset and
  // callback tokens. PUBLIC_API_BASE builds those URLs. SUPPLIER_SUBMIT_ENABLED
  // is the kill switch ("0" stops every create). FAULT_INJECT is ignored in
  // production (src/lib/faults.ts).
  SUPPLIER_TOKEN_KEY?: string;
  PUBLIC_API_BASE?: string;
  SUPPLIER_SUBMIT_ENABLED?: string;
  FAULT_INJECT?: string;
  // REQUIRE_SAMPLE_APPROVAL (#83): "1" sells only prints whose physical sample
  // the owner approved. Required in production once CHECKOUT_ENABLED is "1".
  REQUIRE_SAMPLE_APPROVAL?: string;
  // --- Test hooks (REL-608a #69) ---------------------------------------------
  // Non-production only, refused by scripts/check_test_hooks_config.mjs and by
  // src/internal/testhooks.ts itself. TEST_HOOKS_KEY is a secret, 24+ chars.
  TEST_HOOKS?: string;
  TEST_HOOKS_KEY?: string;
  // --- Order workflow (REL-503 #63) -----------------------------------------
  // ORDER_WORKFLOW: the Workflow binding (added with the wrangler and
  // workers-types bump in REL-002 #23; typed loosely until then).
  // ORDER_HOLD_MINUTES: D16 hold, default 45. SUPPLIER_POLL_HOURS default 6.
  // DELIVERY_GRACE_DAYS default 3. ORDER_WORKFLOW_ENABLED "0" stops starts.
  // SUPPLIER_COST_ALERT_BP: cost change, in basis points, that warns; default 1000.
  ORDER_WORKFLOW?: unknown;
  ORDER_WORKFLOW_ENABLED?: string;
  ORDER_HOLD_MINUTES?: string;
  SUPPLIER_POLL_HOURS?: string;
  DELIVERY_GRACE_DAYS?: string;
  SUPPLIER_COST_ALERT_BP?: string;
  /** Multi-item cart (REL-409 #89): on only at exactly "1". */
  CART_ENABLED?: string;
  // --- Sweeper (REL-407a #64), every 5 minutes; defaults in sweeper.ts ------
  // SWEEP_BATCH rows per check (20); thresholds in seconds: UNCLAIMED 180,
  // UNSTARTED 600, SUBMITTING 600, REFUND_PENDING 3600; REFUND_STUCK_ALERT_H
  // 240 (owner decision, #26). SWEEP_ENABLED "0" stops the run.
  SWEEP_ENABLED?: string;
  SWEEP_BATCH?: string;
  SWEEP_UNCLAIMED_AFTER_S?: string;
  SWEEP_UNSTARTED_AFTER_S?: string;
  SWEEP_SUBMITTING_AFTER_S?: string;
  SWEEP_REFUND_PENDING_AFTER_S?: string;
  REFUND_STUCK_ALERT_H?: string;
  // --- Exceptions (REL-506a #67) --------------------------------------------
  // ATTENTION_AUTO_REFUND_HOURS: deadline before the automatic refund, default
  // 120 (owner decision, #26). OPS_ACTION_TOKEN (secret, >= 32 bytes) opens
  // /v1/internal/orders/*; unset, those routes answer 503.
  ATTENTION_AUTO_REFUND_HOURS?: string;
  OPS_ACTION_TOKEN?: string;
  // REL-509 (#76) operations workbench. ADMIN_WORKBENCH_ENABLED="1" opens
  // /v1/admin/*; unset, every admin route answers 404. Operators sign in
  // through Cloudflare Access: CF_ACCESS_TEAM_DOMAIN (e.g.
  // "team.cloudflareaccess.com") and CF_ACCESS_AUD (the application's
  // audience tag). No secret.
  ADMIN_WORKBENCH_ENABLED?: string;
  // REL-407b (#79): "1" runs the daily ledger match (read-only).
  LEDGER_MATCH_ENABLED?: string;
  // REL-505 (#84): order notices. NOTIFY_KINDS_DISABLED is a comma list of
  // notice kinds the drain marks suppressed; DELIVERY_CHECK_DELAY_DAYS
  // (default 3) is added to the latest delivery estimate.
  NOTIFY_KINDS_DISABLED?: string;
  DELIVERY_CHECK_DELAY_DAYS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  // --- Receipt and status links (REL-405 #65) -------------------------------
  // ORDER_LINK_TTL_DAYS: status link lifetime, default 120 (owner, #26).
  // SELLER_*: printed on the receipt; values from REL-004b (#26). Unset
  // prints "seller details pending". The spec's SITE_BASE is SITE_ORIGIN.
  ORDER_LINK_TTL_DAYS?: string;
  SELLER_LEGAL_NAME?: string;
  SELLER_ADDRESS?: string;
  SELLER_TAX_ID?: string;
  // --- Refunds and disputes (REL-410 #61) -----------------------------------
  // REFUNDS_ENABLED "0": refund and dispute events are stored `deferred` and
  // alerted, refund rows stay `created`, no provider refund call is made.
  REFUNDS_ENABLED?: string;
}


export interface ProjectMintState {
  contract_address: string | null;
  frozen_cid: string | null;
  deploy_tx_hash: string | null;
  chain_id: number | null;
}

export interface ProjectRow {
  id: number;
  owner_id: number;
  slug: string;
  title: string;
  description: string | null;
  engine: string;
  license: string;
  status: string;
  repo_url: string | null;
  repo_full: string | null;
  cover_url: string | null;
  last_capture_key: string | null;
  frozen_capture_key: string | null;
  contract_address: string | null;
  frozen_cid: string | null;
  deploy_tx_hash: string | null;
  chain_id: number | null;
  created_at: number;
  updated_at: number;
}

export interface UserRow {
  id: number;
  address: string;
  handle: string;
  bio: string | null;
  avatar_url: string | null;
  display_name: string | null;
  socials: string | null;     // JSON-encoded array of {label,url}
  cover_image: string | null;
  // Task #19: curator gate. 0 = regular user, 1 = verified curator
  // (can create galleries + upload gallery covers). Set manually for
  // v1; see scripts/grant_curator.sh for the helper.
  is_curator: number;
  created_at: number;
  updated_at: number;
}

export interface JwtPayload {
  sub: string;
  uid: number;
  jti: string;
  iat: number;
  exp: number;
}
