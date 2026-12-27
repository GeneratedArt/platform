# Connect panel on /make/: module contract for the /make/ shell

REL-205 (#72). **Owner of this module:** wearables (S04). **Owner of the /make/ shell:** S03 (REL-106 #48).

The shell decides where the panel goes, when it is mounted and what the entry cards do. The panel owns everything inside the Connect panel. That covers consent, the invite-only notice, the leaving notice, the return from the provider, the data states and reading one window.

## Mount

```ts
import { mountConnectPanel } from "workers/api/client/connect/panel";

const panel = mountConnectPanel(document.getElementById("gk-panel-wear")!, {
  originId: "make-connect-card",            // saved in sessionStorage ga.connect.origin before leaving
  onSeries: (series, sourceLine) => { /* same callback shape as mountImportPanel: hand to the REL-206 picker */ },
  onImportInstead: () => { /* switch to the Import tab and focus its card */ },
  onBackToEntry: () => { /* focus the Connect card (Not now, Stay here, Try again, Choose another source) */ },
  ensureSession: async () => { /* optional: create the guest session if GET /v1/connect is 401 */ return true; },
  emit: (event, payload) => { /* REL-604a emitter: window_selected { source_class, coverage_band } */ },
  providerTimeoutMs: 30_000,                // optional, the default: longest wait for one provider list or read
});
// panel.state() → "consent" | "invite" | "leaving" | "windows" | … (PanelState in panel.ts); panel.destroy() ends any held grant.
```

- **When to mount:** when the Connect card is chosen, and also on page load when the URL has `?connect=…`. On a return the panel reads the outcome from `POST /v1/connect/:provider/token`, never from the query value, and then removes the parameter with `history.replaceState`.
- **Styles:** load `/assets/css/ga-connect.css` on `/make/`, next to `ga-ui.css` and `ga-window-picker.css`. It uses ga-ui tokens only. It gives one column at every width and controls at least 44 px high.
- **Focus:** every state change focuses the panel's state heading (`[data-connect-heading]` or `[data-picker-heading]`) and writes one line to the panel's own `role=status`. Leaving a state calls `onImportInstead` or `onBackToEntry`. The shell moves focus there.
- **Leaving and coming Back:** leaving the page with a live grant revokes it (keepalive, `after_import`). If the browser later restores the page from its back/forward cache, the panel shows "The connection has ended." with Reconnect, never the old window list.
- **A stalled provider** never leaves a screen without an action:
  - the window list and each window read are bounded by `providerTimeoutMs`;
  - past it the read is aborted, and the panel shows "The provider took too long to answer." with Try again (and Import instead on the list);
  - the list screen also has its own Cancel (`[data-list-cancel]`).
- **`onSeries`** gets a `Series` with `source_class: "connect"`, exactly what the import path gives. Pass it to the same picker step, which then shows coverage and trim.

## The leaving notice

`client/connect/leaving.ts` builds it for this panel and for Connect, Reconnect and Connect again on `/account/connections/`. Its reasons, "Not requested" line and steps describe the code: the scopes the server asks for, what the browser adapter reads, and that the list of nights and workouts is fetched on return, before a window is chosen. Google is named only for `google_health`. Change it with them.

## `GET /v1/connect`: `pieces`

Each provider entry has `pieces`: `{ count, earlier, deletes_later, latest }`, or `null` while there is no connection to end. `deletes_later` is true when the daily job finishes a delete that an order holds back (`RETENTION_ENABLED=1`, no dry run, no merged guest); the answer to a disconnect carries it too, and the page's words follow it. It is the kept pieces a `user_disconnect` acts on now, by the same selection. `latest` names up to six (`id`, `style_id`, `kept_at`, `preview_url`). After a disconnect it is what is left of that selection. `earlier` counts the kept pieces from before the previous disconnect, which this one leaves alone; when it is not 0, the page says so and does not call `count` the total. The kept number is never in it. A piece does not record its provider, so pages say "from a connected wearable".

## What the panel guarantees
- **The token** lives in the panel's closure only. It is dropped after the one window is read, on a 401, on `destroy()` and on `pagehide`, the last with a keepalive `DELETE /v1/connect/:provider {reason:"after_import"}`. After a read the grant is ended at the provider (REL-207 #73).
- **Storage:** nothing is stored except `sessionStorage["ga.connect.origin"]`, the control id, which is removed as soon as it is read.
- **The provider's zone name** (location) never reaches the picker. Times carry UTC offsets only.
- **Calls:**
  - `GET /v1/connect` and `GET /v1/consents`.
  - `GET /v1/consents/texts` and `POST /v1/consents` (`make_artwork`, 18+).
  - `POST /v1/connect/:provider/invite`.
  - A real navigation to `/v1/connect/:provider/start?return=make`.
  - `POST /v1/connect/:provider/token`.
  - `DELETE /v1/connect/:provider` (`after_import`, `provider_401`, or `user_disconnect` with `pieces: "keep"` from the Disconnect action on the window list).
- **Disconnect record (REL-207 #73, migration 0016).** Each `user_disconnect` writes exactly one row to `connection_events`. The row has `event_type` `connection_revoked` and holds the provider key, `choice` (`keep` or `delete`), `overridden` and `reason`; that is #73's `{provider, choice, overridden, reason}` detail.
  - It sits beside REL-302's `consent_events`, not inside it. `consent_events` constrains `purpose` and `event_type` with CHECKs and has no detail column, and SQLite cannot widen a CHECK without rebuilding that append-only table.
  - It uses the same principal (`consent_principals.id`) and the same no-update, no-delete triggers. A repeated disconnect writes no second row (`attempt_id` is unique).
  - `after_import` and `provider_401` end the grant without a row.
  - No token, measured value, window time, device name or piece id is stored.

## States (the issue's state table)

| State | Next action | Primary |
|---|---|---|
| not_open | Import a file instead | Import a file instead |
| consent | Agree and continue (18+ checkbox), Not now → Connect card | Agree and continue |
| invite | Use this code, Import a file instead | Use this code |
| leaving | Continue to the provider (real link), Stay here → Connect card, or back to the screen whose Connect again opened it | Continue |
| windows (granted) | the picker with the account's windows, plus Disconnect. When nights or workouts were not allowed, a notice names what is not listed and offers Connect again, which shows the leaving notice. This grant is kept until the visitor leaves the page (Continue included), and Stay here returns to the list | (picker) |
| partial | Continue with what was granted, Connect again | Continue with what was granted |
| denied | Import a file instead, Try again → Connect card | Import a file instead |
| error | Try again → Connect card, Import a file instead | Try again |
| expired (reload after grant, 401 on read) | Reconnect | Reconnect |
| abandoned (an attempt still `started`) | Import a file instead, Try again | Import a file instead |
| nodevice | Import a file instead, Reconnect | Import a file instead |
| empty | Choose another source → Connect card. When nights or workouts were not allowed: only the other kind is called empty, the missing one is named, and Connect again is added | Choose another source, or Connect again when something was not allowed |
| stale (newest data older than 36 h) | Refresh, Import a file instead. When nights or workouts were not allowed: as for empty | Refresh |
| timezone | picker, with a notice and both offsets per window | (picker) |
| disconnected (Disconnect on the window list) | none: focus goes to the Connect card through `onBackToEntry` | — |
| no_session (GET /v1/connect is 401 and no session could be made) | Import a file instead | Import a file instead |

Tests: `test/connect.panel.test.mjs` (node), `test/e2e/connect-make.e2e.mjs` and `test/e2e/slice-b.e2e.mjs` (Playwright against a harness shell, `test/browser/connect-harness.ts`).
