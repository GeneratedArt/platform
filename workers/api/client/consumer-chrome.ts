/**
 * ga-consumer-chrome.js — site chrome for consumer pages (`surface:
 * consumer`: /make/, /orders/, /account/, /pieces/, /checkout/).
 *
 * REL-607a (#39): these pages hold provider tokens and status-link tokens,
 * so they load no wallet code (no ga-auth.js, no viem), make no /v1/me or
 * /v1/notifications call, and install the scrubbing error reporter. The
 * header's "Sign in" link stays a plain link; the consumer account state
 * arrives with REL-107 (#49).
 */
import { menu, searchShortcut } from "./lib/chromeCommon";
import { installClientErrorReporter } from "./lib/clientErrors";
import { resolveApiBase } from "./lib/apiBase";

menu();
searchShortcut();
const api = resolveApiBase();
if (api) installClientErrorReporter({ apiBase: api, page: location.pathname.split("/")[1] || "home" });
