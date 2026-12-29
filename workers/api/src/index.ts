import { routePath } from "hono/route";
import { healthBody } from "./lib/health";
import { healthOpsHandler } from "./lib/healthOps";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./types";
import { requireAuth, type AuthVariables } from "./auth/middleware";
import { makerBodyLimit, makerOriginGuard } from "./auth/makerGuard";
import { routeRateLimit } from "./lib/routeRateLimit";
import { nonceHandler, verifyHandler } from "./auth/siwe";
import { meHandler, logoutHandler, logoutAllHandler, patchMeHandler } from "./auth/me";
import {
  createProject,
  getProject,
  patchProject,
  archiveProject,
  listMyProjects,
  listProjectsForHandle,
} from "./projects/handlers";
import {
  prepareMint,
  confirmDeploy,
  confirmMint,
  mintConfigHandler,
  mintStateHandler,
} from "./projects/mint";
import {
  freezeProject,
  listFrozen,
  activateFrozen,
  retryPinFrozen,
} from "./projects/freeze";
import {
  getProjectFileHandler,
  commitProjectFileHandler,
  uploadCaptureHandler,
  getCaptureHandler,
} from "./projects/studio";
import {
  aiGenerateHandler,
  aiEditHandler,
  aiExplainHandler,
  aiParamsHandler,
} from "./projects/ai";
import {
  getUserByHandleHandler,
  followHandler,
  unfollowHandler,
  listFollowersHandler,
  listFollowingHandler,
} from "./users/handlers";
import {
  listBriefsHandler,
  getBriefHandler,
  createBriefHandler,
} from "./briefs/handlers";
import { searchHandler } from "./search/handlers";
import { exploreHandler } from "./explore/handlers";
import { projectOgHandler, projectOgDataHandler } from "./og/handlers";
import {
  feedHandler,
  notificationsHandler,
  markNotificationsReadHandler,
} from "./feed/handlers";
import {
  projectTraitsHandler,
  projectMintsHandler,
  tokenDetailHandler,
} from "./projects/traits";
import {
  listGalleriesHandler,
  getGalleryHandler,
  createGalleryHandler,
  patchGalleryHandler,
  galleryProjectsHandler,
  uploadGalleryCoverHandler,
  projectGalleriesHandler,
} from "./galleries/handlers";
import {
  tokenAccountHandler,
  tokenLedgerHandler,
  listPacksHandler,
  confirmPurchaseHandler,
} from "./tokens/handlers";
import {
  createModelHandler,
  patchModelHandler,
  listModelsHandler,
  myModelsHandler,
  getModelHandler,
  publishVersionHandler,
  renderHandler,
  myJobsHandler,
  getJobHandler,
  jobOutputHandler,
} from "./render/handlers";
import { accessMiddleware } from "./middleware/access";
import { logError, routeTemplate } from "./lib/log";
import { captureException, withoutText } from "./lib/sentry";
import { isConsumerRoute } from "./consumer/routes";
import { runScheduled } from "./cron";
import { eventsHandler } from "./analytics/handlers";
import { requireAdmin } from "./auth/admin";
import { listAuditHandler, setCuratorHandler, setModelVisibilityHandler } from "./internal/audit";
import {
  statsHandler,
  throwHandler,
  clientErrorHandler,
  cspReportHandler,
} from "./internal/stats";
import { consumerHeaders } from "./lib/surface";
import {
  createDatasetHandler,
  myDatasetsHandler,
  getDatasetHandler,
  patchDatasetHandler,
  uploadDatasetItemHandler,
  importDatasetItemsHandler,
  listDatasetItemsHandler,
  deleteDatasetItemHandler,
  getDatasetItemFileHandler,
  trainHandler,
  myTrainingJobsHandler,
  datasetTrainingJobsHandler,
  getTrainingJobHandler,
} from "./datasets/handlers";
import { requireConsumer, requireAllowedOrigin, requireMember } from "./consumer/middleware";
import { getSessionHandler, deleteSessionHandler } from "./consumer/handlers";
import { mailWebhookHandler } from "./mail/events";
import { handleMailQueue } from "./mail/queue";
import { createGuestSessionHandler } from "./consumer/guest";
import {
  registerOptionsHandler,
  registerVerifyHandler,
  loginOptionsHandler,
  loginVerifyHandler,
  listPasskeysHandler,
  deletePasskeyHandler,
} from "./auth/passkey";
import { deletionPreviewHandler, deleteAccountHandler } from "./account/handlers";
import { walletNonceHandler, walletLinkHandler, walletUnlinkHandler } from "./auth/walletLink";
import { exportGate, requestExportHandler, listExportsHandler, exportManifestHandler, exportFileHandler } from "./account/export";
import { orderLookupStartHandler, orderLookupVerifyHandler } from "./orders/lookup";
import { registerOrderDirectory, registerOrderGrantIssuer } from "./orders/seams";
import { orderDirectory, orderGrantIssuer } from "./orders/lookupAdapters";
import { registerDeletionParticipant } from "./account/deletion";
import { registerExportSection } from "./account/export";
import { closePieceCheckouts, ordersDeletionParticipant, ordersExportSection } from "./account/orderParticipant";
import { registerOrderHold } from "./connect/disconnect";
import { registerMergeRule } from "./consumer/merge";
import { supportDeletionParticipant } from "./support/deletion";
import { registerOrderMailer } from "./orders/mailer";
import { orderMailAdapter } from "./mail/orderMail";
import { emailStartHandler, emailVerifyHandler, consumerLogoutHandler } from "./consumer/emailAuth";
import {
  consentTextsHandler,
  createConsentHandler,
  listConsentsHandler,
  consentReceiptHandler,
  withdrawConsentHandler,
} from "./consent/handlers";
import { putDraftHandler, getDraftHandler, deleteDraftHandler } from "./consumer/drafts";
import { requireConsent } from "./consent/gate";
import {
  createPieceHandler,
  listPiecesHandler,
  getPieceHandler,
  getPiecePreviewHandler,
  deletePieceHandler,
} from "./consumer/pieces/handlers";
import { createProofHandler, listProofsHandler, getProofHandler, getProofPreviewHandler, approveProofHandler } from "./proofs/handlers";
import { piecesDeletionParticipant, piecesExportSection, proofsExportSection } from "./account/pieceParticipant";
import { requestMasterHandler, getMasterHandler, getMasterPreviewHandler } from "./masters/handlers";
import { connectRoutes } from "./connect/handlers";
import { mailMockReadHandler } from "./mail/handlers";
import { cancelOrderHandler } from "./orders/cancel";
import { fixAddressHandler } from "./orders/address";
import { requireOpsToken, opsAttentionListHandler, opsActionHandler } from "./orders/ops";
import { listOrdersHandler } from "./orders/list";
import { reportIssueHandler, listIssuesHandler } from "./orders/issues";
import { requireOperator } from "./admin/access";
import { adminMeHandler, adminRolesHandler } from "./admin/handlers";
import { adminQueueHandler, adminOrderHandler, adminActionHandler, adminAuditHandler } from "./admin/orders";
import { reconciliationListHandler, reconciliationResolveHandler, reconciliationRunHandler } from "./admin/reconciliation";
import { createQuoteHandler, getQuoteHandler } from "./quotes/handlers";
import { deleteCartItemHandler, getCartHandler, putCartItemHandler, requireCart } from "./cart/handlers";
import { createOrderHandler, resumeCheckoutHandler, getOrderHandler } from "./orders/handlers";
import { exchangeLinkHandler, endLinkSessionHandler } from "./orders/links";
import { requireOrderAccess } from "./orders/access";
import { lookupHandler as certLookupHandler, statusHandler as certStatusHandler, ownerReadHandler as certOwnerReadHandler, titleHandler as certTitleHandler, adminRevokeHandler as certAdminRevokeHandler } from "./certificates/handlers";
import { uploadPhotoHandler, createRequestHandler, getRequestHandler } from "./support/handlers";
import { adminSupportListHandler, adminSupportDetailHandler, adminSupportPhotoHandler, adminSupportStateHandler } from "./admin/support";
import { receiptHandler } from "./orders/receipt";
import { testHooks } from "./internal/testhooks";
import { paymentsWebhookHandler } from "./orders/webhook";
import { supplierAssetHandler, supplierCallbackHandler } from "./suppliers/routes";
import { catalogHandler } from "./catalog/handlers";

// REL-105 (#78): order lookup reads REL-400 orders and issues REL-405 grants.
registerOrderDirectory(orderDirectory);
registerOrderGrantIssuer(orderGrantIssuer);
// REL-309 (#77) / REL-310 (#94): orders in account deletion and export.
registerDeletionParticipant(ordersDeletionParticipant);
registerDeletionParticipant(supportDeletionParticipant); // #85
registerExportSection(ordersExportSection);
// S07 order mail (receipt, shipped) through the REL-110 (#33) adapter.
registerOrderMailer(orderMailAdapter);

// REL-309 (#77) / REL-310 (#94): pieces in account deletion and export.
registerDeletionParticipant(piecesDeletionParticipant);
// A guest's support requests follow it into the member account.
registerMergeRule({ table: "support_requests", column: "account_id", mode: "repoint" });
// REL-207 (#73) disconnect with "delete": a piece whose payment went through meanwhile waits.
registerOrderHold(async (env, pieceId) => (await closePieceCheckouts(env, pieceId)) === "payment_in_progress");
registerExportSection(piecesExportSection);
registerExportSection(proofsExportSection);

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

// access log + request_id must run first so even preflight / 4xx
// carry x-request-id and a single access log line per request.
app.use("*", accessMiddleware);
// REL-607a: no-referrer / nosniff / no-store on consumer API responses.
app.use("*", consumerHeaders);

app.use("*", async (c, next) => {
  const allowed = c.env.ALLOWED_ORIGINS.split(",").map((s) => s.trim());
  return cors({
    origin: (origin) => (allowed.includes(origin) ? origin : null),
    credentials: true,
    // Idempotency-Key: POST /v1/pieces (REL-305 #46). Authorization only where
    // the browser reads the mock provider with its one-shot token (REL-203 #70).
    allowHeaders: c.req.path.startsWith("/v1/connect/mock/provider/")
      ? ["Content-Type", "Idempotency-Key", "Authorization"]
      : c.req.path === "/v1/support/uploads"
        ? ["Content-Type", "X-Order-Ref"] // the order a photo belongs to (REL-507 #85)
        : c.req.path === "/v1/admin/audit" || c.req.path === "/v1/admin/orders"
          ? ["Content-Type", "X-Order-Ref"] // the order an operator looks for (#76)
          : ["Content-Type", "Idempotency-Key"],
    // PUT: /v1/drafts/current (REL-102 #42).
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  })(c, next);
});

// REL-002 (#23): `env` and binding presence only; never an id or a name.
app.get("/health", (c) => c.json(healthBody(c.env, Date.now())));
// REL-604b (#81): sweeper + alert-evaluator heartbeats, for an outside prober.
app.get("/health/ops", healthOpsHandler());

const v1 = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
// REL-606 (#97): body cap before any handler, then the maker Origin check.
v1.use("*", makerBodyLimit);
v1.use("*", makerOriginGuard);
v1.post("/auth/siwe/nonce", nonceHandler);
v1.post("/auth/siwe/verify", verifyHandler);
v1.post("/auth/logout", logoutHandler);
v1.post("/auth/logout-all", requireAuth, logoutAllHandler);
v1.get("/me", requireAuth, meHandler);

// Consumer identity (REL-101 #32). Separate cookie (`__Host-ga_c`),
// separate database (CONSUMER_DB); maker routes above and below keep
// `requireAuth` and never accept a consumer session.
v1.get("/session", requireConsumer, getSessionHandler);
v1.delete("/session", requireAllowedOrigin, requireConsumer, deleteSessionHandler);

// Guest session and server draft pointer (REL-102 #42).
v1.post("/session/guest", requireAllowedOrigin, createGuestSessionHandler);
v1.put("/drafts/current", requireAllowedOrigin, requireConsumer, putDraftHandler);
v1.get("/drafts/current", requireConsumer, getDraftHandler);
v1.delete("/drafts/current", requireAllowedOrigin, requireConsumer, deleteDraftHandler);

// Email code sign-in and guest upgrade (REL-103 #43).
v1.post("/auth/email/start", requireAllowedOrigin, emailStartHandler);
v1.post("/auth/email/verify", requireAllowedOrigin, emailVerifyHandler);

// Passkeys (REL-104 #88). Off unless PASSKEYS_ENABLED=1.
v1.post("/auth/passkey/register/options", requireAllowedOrigin, requireConsumer, registerOptionsHandler);
v1.post("/auth/passkey/register/verify", requireAllowedOrigin, requireConsumer, registerVerifyHandler);
v1.post("/auth/passkey/login/options", requireAllowedOrigin, loginOptionsHandler);
v1.post("/auth/passkey/login/verify", requireAllowedOrigin, loginVerifyHandler);
v1.get("/auth/passkeys", requireConsumer, listPasskeysHandler);
v1.delete("/auth/passkeys/:id", requireAllowedOrigin, requireConsumer, deletePasskeyHandler);

// Account deletion (REL-309 #77). Preview for any consumer; DELETE only
// with ACCOUNT_DELETE_ENABLED=1 and, for members, a code verified in the
// last 10 minutes.
v1.get("/account/deletion-preview", requireConsumer, deletionPreviewHandler);
v1.delete("/account", requireAllowedOrigin, requireConsumer, deleteAccountHandler);

// Wallet link, association only (REL-108 #91). Off unless WALLET_LINK_ENABLED=1.
v1.post("/account/wallet/nonce", requireAllowedOrigin, requireConsumer, walletNonceHandler);
v1.post("/account/wallet/link", requireAllowedOrigin, requireConsumer, walletLinkHandler);
v1.delete("/account/wallet", requireAllowedOrigin, requireConsumer, walletUnlinkHandler);

// Self-serve export (REL-310 #94). Off unless EXPORT_ENABLED=1.
v1.post("/account/exports", requireAllowedOrigin, exportGate, requireConsumer, requireMember, requestExportHandler);
v1.get("/account/exports", exportGate, requireConsumer, requireMember, listExportsHandler);
v1.get("/account/exports/:id/manifest", exportGate, requireConsumer, requireMember, exportManifestHandler);
v1.get("/account/exports/:id/files/:n{[0-9]+}", exportGate, requireConsumer, requireMember, exportFileHandler);

// Order lookup without an account (REL-105 #78). Off unless
// ORDER_LOOKUP_ENABLED=1 and the order seams are registered.
v1.post("/orders/lookup", requireAllowedOrigin, orderLookupStartHandler);
v1.post("/orders/lookup/verify", requireAllowedOrigin, orderLookupVerifyHandler);
v1.post("/session/logout", requireAllowedOrigin, consumerLogoutHandler);

// Consent events (REL-302 #44). Gate for other routes: consent/gate.ts.
v1.get("/consents/texts", consentTextsHandler);
v1.post("/consents", requireAllowedOrigin, requireConsumer, createConsentHandler);
v1.get("/consents", requireConsumer, listConsentsHandler);
v1.get("/consents/:id/receipt", requireConsumer, consentReceiptHandler);
v1.post("/consents/:id/withdraw", requireAllowedOrigin, requireConsumer, withdrawConsentHandler);

// Kept pieces (REL-305 #46). Keep needs a member with both consents
// (contract: docs/contracts/consumer-identity-consent.md section 2).
v1.post("/pieces", requireAllowedOrigin, requireConsumer, requireMember, requireConsent("make_artwork", "keep_recipe"), createPieceHandler);
v1.get("/pieces", requireConsumer, listPiecesHandler);
v1.get("/pieces/:id", requireConsumer, getPieceHandler);
v1.get("/pieces/:id/preview", requireConsumer, getPiecePreviewHandler);
v1.delete("/pieces/:id", requireAllowedOrigin, requireConsumer, deletePieceHandler);
// Print masters (REL-307 #53): own-data kept pieces of a member only.
v1.post("/pieces/:id/masters", requireAllowedOrigin, requireConsumer, requireMember, requestMasterHandler);
v1.get("/pieces/:id/masters/:mid", requireConsumer, getMasterHandler);
v1.get("/pieces/:id/masters/:mid/preview", requireConsumer, getMasterPreviewHandler);
// Proofs (REL-308 #54): numbered per piece and variant, immutable once approved.
v1.post("/pieces/:id/proofs", requireAllowedOrigin, requireConsumer, requireMember, requireConsent("make_artwork", "keep_recipe"), createProofHandler);
v1.get("/pieces/:id/proofs", requireConsumer, listProofsHandler);
v1.get("/pieces/:id/proofs/:pid", requireConsumer, getProofHandler);
v1.get("/pieces/:id/proofs/:pid/preview", requireConsumer, getProofPreviewHandler);
v1.post("/pieces/:id/proofs/:pid/approve", requireAllowedOrigin, requireConsumer, requireMember, approveProofHandler);

// Wearable connection, one-shot (REL-203 #70). Guards are per route inside connectRoutes.
v1.route("/connect", connectRoutes());

// Transactional mail (REL-110 #33). The webhook is authenticated by an
// HMAC over the raw body (no cookie, no Origin check). The mock outbox
// reader answers 404 unless MAIL_TRANSPORT=mock outside production.
v1.post("/webhooks/mail/:transport", mailWebhookHandler);
v1.get("/internal/mail-mock", mailMockReadHandler);
// REL-402 (#57): single-use quotes over an approved proof.
v1.post("/quotes", requireAllowedOrigin, requireConsumer, createQuoteHandler);
v1.get("/quotes/:id", requireConsumer, getQuoteHandler);
// REL-409 (#89): the cart. 404 unless CART_ENABLED is "1".
v1.get("/cart", requireCart, requireConsumer, getCartHandler);
v1.put("/cart/items/:proof_id", requireCart, requireAllowedOrigin, requireConsumer, putCartItemHandler);
v1.delete("/cart/items/:proof_id", requireCart, requireAllowedOrigin, requireConsumer, deleteCartItemHandler);
// REL-403 (#59): orders and hosted checkout.
v1.post("/orders", requireAllowedOrigin, requireConsumer, createOrderHandler);
v1.get("/orders", requireConsumer, requireMember, listOrdersHandler); // REL-504 #68
v1.post("/orders/:id/checkout", requireAllowedOrigin, requireConsumer, resumeCheckoutHandler);
v1.post("/orders/:id/cancel", requireAllowedOrigin, requireConsumer, requireMember, cancelOrderHandler); // REL-406 #66
v1.post("/orders/:id/address", requireAllowedOrigin, requireConsumer, requireMember, fixAddressHandler); // REL-506a #67
v1.get("/internal/orders/attention", requireOpsToken, opsAttentionListHandler); // REL-506a #67
v1.post("/internal/orders/:id/actions", requireOpsToken, opsActionHandler);
// REL-509 (#76): operations workbench, Cloudflare Access + D1 roles; 404
// for anyone without an active role or while ADMIN_WORKBENCH_ENABLED is unset.
v1.get("/admin/me", requireOperator(), adminMeHandler);
v1.post("/admin/roles", requireAllowedOrigin, requireOperator(), adminRolesHandler);
v1.get("/admin/orders", requireOperator("view_queue"), adminQueueHandler);
v1.get("/admin/orders/:id", requireOperator("view_order"), adminOrderHandler);
v1.post("/admin/orders/:id/actions", requireAllowedOrigin, requireOperator(), adminActionHandler);
v1.get("/admin/audit", requireOperator("view_audit"), adminAuditHandler);
v1.get("/admin/reconciliation", requireOperator("view_reconciliation"), reconciliationListHandler); // #79
v1.post("/admin/reconciliation/run", requireAllowedOrigin, requireOperator(), reconciliationRunHandler);
v1.post("/admin/reconciliation/:id/resolve", requireAllowedOrigin, requireOperator(), reconciliationResolveHandler);
// REL-405 (#65): status links, receipt; order reads accept the owner, an
// order grant or the one-order `__Host-ga_o` cookie.
v1.post("/orders/link/exchange", requireAllowedOrigin, exchangeLinkHandler);
v1.delete("/orders/link/session", requireAllowedOrigin, endLinkSessionHandler);
v1.get("/orders/:id/receipt", requireOrderAccess("401"), receiptHandler);
v1.post("/orders/:id/issues", requireAllowedOrigin, requireOrderAccess("401"), reportIssueHandler); // REL-504 #68
v1.get("/orders/:id/issues", requireOrderAccess("401"), listIssuesHandler);
// REL-507 (#85): support intake; 404 unless SUPPORT_INTAKE_ENABLED=1.
v1.post("/support/uploads", requireAllowedOrigin, requireConsumer, uploadPhotoHandler);
v1.post("/support/requests", requireAllowedOrigin, createRequestHandler);
v1.get("/support/requests/:ref", getRequestHandler);
v1.get("/admin/support", requireOperator("view_support"), adminSupportListHandler);
v1.get("/admin/support/:ref", requireOperator("view_support"), adminSupportDetailHandler);
v1.get("/admin/support/:ref/photos/:n", requireOperator("view_support"), adminSupportPhotoHandler);
v1.post("/admin/support/:ref/state", requireAllowedOrigin, requireOperator(), adminSupportStateHandler);
// REL-508 (#86): certificate registry.
v1.post("/certificates/lookup", requireAllowedOrigin, certLookupHandler);
v1.get("/certificates/status", certStatusHandler);
// Read: owner session, an unexpired order grant, or the status-link cookie
// (#65), each scoped to this one order (#86 "owner session or order grant").
// Title writes stay owner-only below.
v1.get("/orders/:id/certificate", requireOrderAccess("404"), certOwnerReadHandler);
v1.patch("/orders/:id/certificate", requireAllowedOrigin, requireConsumer, requireMember, certTitleHandler);
v1.post("/admin/certificates/:order/revoke", requireAllowedOrigin, requireOperator(), certAdminRevokeHandler);
v1.get("/orders/:id", requireOrderAccess("404"), getOrderHandler);
// REL-404 (#60): payment webhook; signature only, no cookie or Origin.
v1.post("/webhooks/payments", paymentsWebhookHandler);
// REL-502b (#62): supplier-facing token routes; no cookie, no Origin.
v1.on(["GET", "HEAD"], "/supplier/assets/:token", supplierAssetHandler);
v1.post("/webhooks/supplier/:token", supplierCallbackHandler);
v1.patch("/me", requireAuth, patchMeHandler);

v1.post("/projects", requireAuth, createProject);
v1.get("/projects/mine", requireAuth, listMyProjects);
v1.get("/projects/:id{[0-9]+}", getProject);
v1.patch("/projects/:id{[0-9]+}", requireAuth, patchProject);
v1.post("/projects/:id{[0-9]+}/archive", requireAuth, archiveProject);
v1.get("/projects/:id{[0-9]+}/file", requireAuth, getProjectFileHandler);
v1.post("/projects/:id{[0-9]+}/commit", requireAuth, commitProjectFileHandler);
v1.post("/projects/:id{[0-9]+}/captures", requireAuth, uploadCaptureHandler);
v1.get("/captures/:rest{.+}", routeRateLimit("capture"), getCaptureHandler);

// Studio Copilot (owner-only — distinct from the render-model
// marketplace's public /v1/models/:slug/render). Each debits the
// render-token ledger; see projects/ai.ts.
v1.post("/projects/:id{[0-9]+}/ai/generate", requireAuth, aiGenerateHandler);
v1.post("/projects/:id{[0-9]+}/ai/edit", requireAuth, aiEditHandler);
v1.post("/projects/:id{[0-9]+}/ai/explain", requireAuth, aiExplainHandler);
v1.post("/projects/:id{[0-9]+}/ai/params", requireAuth, aiParamsHandler);

// Mint flow (Task #6). `prepare` is public for the `mint` phase
// (collectors don't need a SIWE session) and gates owner-only phases
// (deploy / lock_cid) inside the handler. confirm-deploy is owner-only;
// confirm-mint is public + verified against an on-chain receipt.
v1.get("/mint/config", mintConfigHandler);
v1.get("/projects/:id{[0-9]+}/mint/state", mintStateHandler);
v1.post("/projects/:id{[0-9]+}/mint/prepare", routeRateLimit("mint_prepare"), prepareMint);
v1.post("/projects/:id{[0-9]+}/mint/confirm-deploy", requireAuth, routeRateLimit("mint_confirm"), confirmDeploy);
v1.post("/projects/:id{[0-9]+}/mint/confirm-mint", routeRateLimit("mint_confirm"), confirmMint);

// Task #18: traits + per-token detail. All public; the mint row + its
// trait fan-out are written by `confirmMint`.
v1.get("/projects/:id{[0-9]+}/traits", projectTraitsHandler);
v1.get("/projects/:id{[0-9]+}/mints", projectMintsHandler);
v1.get("/projects/:id{[0-9]+}/mints/:tokenId{[0-9]+}", tokenDetailHandler);
// Task #19: galleries reverse lookup powering the "Curated by"
// badge on /p/?id=N.
v1.get("/projects/:id{[0-9]+}/galleries", projectGalleriesHandler);

// Task #19: galleries & curator surface. Slugs match the Jekyll
// route shape `/galleries/{slug}/`. Cover upload is its own
// endpoint (separate from project captures) so we can independently
// rate-limit + gate on `users.is_curator`. The cover-upload route
// must precede the `:slug` route so Hono doesn't try to match the
// literal "cover" as a slug.
v1.get("/galleries", listGalleriesHandler);
v1.post("/galleries", requireAuth, createGalleryHandler);
v1.post("/galleries/cover", requireAuth, uploadGalleryCoverHandler);
v1.get("/galleries/:slug{[a-z0-9-]+}", getGalleryHandler);
v1.patch("/galleries/:slug{[a-z0-9-]+}", requireAuth, patchGalleryHandler);
v1.post(
  "/galleries/:slug{[a-z0-9-]+}/projects",
  requireAuth,
  galleryProjectsHandler,
);

// Task #15: frozen artifact + provenance pipeline. POST /freeze and
// activate are owner-only; GET /frozen is public (the bundle CID and
// hash will be on-chain anyway).
v1.post("/projects/:id{[0-9]+}/freeze", requireAuth, routeRateLimit("freeze"), freezeProject);
v1.get("/projects/:id{[0-9]+}/frozen", listFrozen);
v1.post(
  "/projects/:id{[0-9]+}/frozen/:fid{[0-9]+}/activate",
  requireAuth,
  activateFrozen,
);
v1.post(
  "/projects/:id{[0-9]+}/frozen/:fid{[0-9]+}/retry-pin",
  requireAuth,
  routeRateLimit("retry_pin"),
  retryPinFrozen,
);

// User profile + social graph
v1.get("/users/:handle", getUserByHandleHandler);
v1.get("/users/:handle/projects", listProjectsForHandle);
v1.get("/users/:handle/followers", listFollowersHandler);
v1.get("/users/:handle/following", listFollowingHandler);
v1.post("/users/:handle/follow", requireAuth, followHandler);
v1.delete("/users/:handle/follow", requireAuth, unfollowHandler);

// Briefs board (Task #7). Listing + detail are public; posting requires auth
// and is rate-limited to 5/address/day inside the handler.
v1.get("/briefs", listBriefsHandler);
v1.get("/briefs/:id{[0-9]+}", getBriefHandler);
v1.post("/briefs", requireAuth, createBriefHandler);

// Discovery & search surfaces. All public; no auth.
v1.get("/explore", routeRateLimit("explore"), exploreHandler);
v1.get("/search", routeRateLimit("search"), searchHandler);
// Server-rendered OG landing — used by social crawlers when sharing
// /v1/og/projects/:id; humans get an instant meta-refresh to /p/?id=N.
v1.get("/og/projects/:id{[0-9]+}", routeRateLimit("og"), projectOgHandler);
// JSON variant consumed by the /p/ Pages Function so the static
// project page itself carries project-specific OG meta.
v1.get("/og/projects/:id{[0-9]+}/data", routeRateLimit("og"), projectOgDataHandler);

// Activity feed + in-app notifications. All three are personal — the
// handlers set Cache-Control: private,no-store so the edge cache
// never mixes one viewer's feed with another's.
v1.get("/feed", requireAuth, routeRateLimit("feed"), feedHandler);
v1.get("/notifications", requireAuth, notificationsHandler);
v1.post("/notifications/read", requireAuth, markNotificationsReadHandler);

// Render-token service. Balances/ledger/purchases are all personal or
// public catalogue reads — no admin surface needed yet. Route order
// matters: the literal "mine" and "packs"/"purchase" segments must
// precede the `:slug`/`:id` patterns below so Hono doesn't swallow them
// as a slug/id (same reasoning as the galleries "cover" route above).
v1.get("/tokens/account", requireAuth, tokenAccountHandler);
v1.get("/tokens/ledger", requireAuth, tokenLedgerHandler);
v1.get("/tokens/packs", listPacksHandler);
// Server catalogue (REL-401 #36): public, no cookie read, the one price source.
v1.get("/catalog", catalogHandler);
v1.post("/tokens/purchase/confirm", requireAuth, confirmPurchaseHandler);

v1.get("/models", listModelsHandler);
v1.get("/models/mine", requireAuth, myModelsHandler);
v1.post("/models", requireAuth, createModelHandler);
v1.get("/models/:slug{[a-z0-9-]+}", getModelHandler);
v1.patch("/models/:slug{[a-z0-9-]+}", requireAuth, patchModelHandler);
v1.post("/models/:slug{[a-z0-9-]+}/versions", requireAuth, publishVersionHandler);
v1.post("/models/:slug{[a-z0-9-]+}/render", requireAuth, renderHandler);

v1.get("/jobs", requireAuth, myJobsHandler);
v1.get("/jobs/:id{[0-9]+}", requireAuth, getJobHandler);
v1.get("/jobs/:id{[0-9]+}/output", requireAuth, jobOutputHandler);

// Dataset Library. Everything here is owner-scoped for now (see
// datasets/handlers.ts — datasets are private by default and there's
// no cross-owner slug lookup yet). Literal segments ("mine") precede
// the `:slug` pattern for the same Hono route-ordering reason as the
// galleries/tokens routes above.
v1.post("/datasets", requireAuth, createDatasetHandler);
v1.get("/datasets/mine", requireAuth, myDatasetsHandler);
v1.get("/datasets/:slug{[a-z0-9-]+}", requireAuth, getDatasetHandler);
v1.patch("/datasets/:slug{[a-z0-9-]+}", requireAuth, patchDatasetHandler);
v1.post("/datasets/:slug{[a-z0-9-]+}/items", requireAuth, uploadDatasetItemHandler);
v1.post(
  "/datasets/:slug{[a-z0-9-]+}/items/import-urls",
  requireAuth,
  importDatasetItemsHandler,
);
v1.get("/datasets/:slug{[a-z0-9-]+}/items", requireAuth, listDatasetItemsHandler);
v1.delete(
  "/datasets/:slug{[a-z0-9-]+}/items/:itemId{[0-9]+}",
  requireAuth,
  deleteDatasetItemHandler,
);
v1.get(
  "/datasets/:slug{[a-z0-9-]+}/items/:itemId{[0-9]+}/file",
  requireAuth,
  getDatasetItemFileHandler,
);
v1.post("/datasets/:slug{[a-z0-9-]+}/train", requireAuth, trainHandler);
v1.get(
  "/datasets/:slug{[a-z0-9-]+}/training",
  requireAuth,
  datasetTrainingJobsHandler,
);
v1.get("/training", requireAuth, myTrainingJobsHandler);
v1.get("/training/:id{[0-9]+}", requireAuth, getTrainingJobHandler);

// Admin-only observability surface. requireAuth runs first so
// requireAdmin can read the session. _throw is a forced 500 used
// to verify the request_id round-trips end to end.
v1.get("/internal/stats", requireAuth, requireAdmin, statsHandler);
v1.get("/internal/_throw", requireAuth, requireAdmin, throwHandler);
v1.get("/internal/audit", requireAuth, requireAdmin, listAuditHandler);
v1.post("/internal/users/:id{[0-9]+}/curator", requireAuth, requireAdmin, setCuratorHandler);
v1.post("/internal/models/:slug{[a-z0-9-]+}/visibility", requireAuth, requireAdmin, setModelVisibilityHandler);
v1.post("/internal/client-error", clientErrorHandler);
v1.post("/internal/csp-report", cspReportHandler);
// REL-604a (#41): browser-side product events. No auth, no cookies read or set.
v1.post("/events", requireAllowedOrigin, eventsHandler);
// REL-608a (#69): test-only routes; 404 in production and unless TEST_HOOKS=1.
v1.route("/internal/test", testHooks(async (req, env, ctx) => app.fetch(req, env, ctx)));

app.route("/v1", v1);

app.notFound((c) =>
  c.json({ error: "not_found", request_id: c.get("requestId") }, 404),
);
app.onError((err, c) => {
  const requestId = c.get("requestId");
  const route = routeTemplate(routePath(c));
  // Consumer routes: name and frames only, in the log and in the tracker;
  // the message can quote what the request carried (REL-510a #40).
  const consumer = isConsumerRoute(c.req.path);
  logError(requestId, "unhandled_exception", err, { route }, { text: !consumer });
  // Tie the Sentry beacon to the request lifecycle via waitUntil so
  // the runtime keeps the worker alive until the POST completes —
  // a plain `void` would let CF cancel the in-flight fetch as soon
  // as the 500 response is sent.
  const sentryPromise = captureException(c.env, consumer ? withoutText(err) : err, {
    request_id: requestId,
    route,
    status: 500,
    user_id: consumer ? null : (c.get("user")?.uid ?? null),
  });
  try {
    c.executionCtx.waitUntil(sentryPromise);
  } catch {
    // executionCtx may not exist in some test contexts; fall back
    // to a fire-and-forget which is at least no worse than before.
    void sentryPromise;
  }
  return c.json({ error: "internal_error", request_id: requestId }, 500);
});

// Task #15: Cloudflare scheduled handler. The cron trigger in
// wrangler.toml fires this nightly to re-check pin health and mark
// drifted versions for re-pin in a follow-up job. Defined alongside
// `fetch` so wrangler can route both into the same Worker.
export default {
  fetch: app.fetch,
  async scheduled(
    event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    // "* * * * *" -> uptime probe + training dispatch/poll;
    // "0 4 * * *" -> frozen-pin audit + prunes. Each job is isolated and a
    // failure raises an alert (REL-604a #41); see src/cron.ts.
    await runScheduled(event.cron, env, ctx);
  },
  // The only queue this Worker consumes: mail events (#33, docs/release/mail-dns.md).
  queue: handleMailQueue,
};
