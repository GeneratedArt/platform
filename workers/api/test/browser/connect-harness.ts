// REL-205 (#72) harness: a stand-in for the /make/ shell (S03 owns the real one). It mounts the
// connect panel the way docs/contracts/connect-make.md describes. Not shipped.
import { mountConnectPanel } from "../../client/connect/panel";

const w = window as unknown as { GA_MOCK_DATA?: string; GA_PROVIDER?: string; GA_PROVIDER_TIMEOUT_MS?: number; __panel?: unknown; __series?: { n: number; line: string; source_class: string } };
const root = document.getElementById("gk-panel-wear")!;
const out = document.getElementById("series-out")!;
w.__panel = mountConnectPanel(root, {
  provider: w.GA_PROVIDER ?? "mock",
  mockData: w.GA_MOCK_DATA,
  originId: "make-connect-card",
  providerTimeoutMs: w.GA_PROVIDER_TIMEOUT_MS,
  onSeries: (s, line) => {
    w.__series = { n: s.t.length, line, source_class: s.source_class };
    out.textContent = `${s.t.length} readings · ${line}`;
  },
  onImportInstead: () => document.getElementById("make-import-card")!.focus(),
  onBackToEntry: () => document.getElementById("make-connect-card")!.focus(),
});
