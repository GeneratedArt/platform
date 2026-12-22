/**
 * ga-consumer-chrome.js — site chrome for consumer pages (`surface:
 * consumer`: /make/, /orders/, /account/, /pieces/, /checkout/).
 *
 * REL-607a (#39): these pages hold provider tokens and status-link tokens,
 * so they load no wallet code (no ga-auth.js, no viem), make no /v1/me or
 * /v1/notifications call, and install the scrubbing error reporter. The
 * header reads only the consumer session (GET /v1/session, REL-107 #49).
 */
import { menu, searchShortcut } from "./lib/chromeCommon";
import { installClientErrorReporter } from "./lib/clientErrors";
import { consumerReport } from "./lib/consumerReport";
import { resolveApiBase } from "./lib/apiBase";
import { headerAccount } from "./lib/headerAccount";

menu();
searchShortcut();
void headerAccount({ consumer: true, maker: false });
const api = resolveApiBase();
if (api) installClientErrorReporter({ apiBase: api, page: location.pathname, body: consumerReport });
