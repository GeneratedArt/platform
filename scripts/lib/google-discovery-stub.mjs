// REL-201 (#28): a hand-made minimal discovery document carrying every fact the drift check reads.
// It is not a copy of Google's document. Run it to print the document for an offline check:
//   node scripts/lib/google-discovery-stub.mjs > /tmp/discovery.json
//   node scripts/check_google_discovery.mjs /tmp/discovery.json
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { D1_SCOPES, LOCATION_SCOPE } from "./provider-matrix.mjs";

const method = (m) => ({ id: `health.users.dataTypes.dataPoints.${m}`, description: "stub" });

export const discoveryStub = () => ({
  revision: "20261207",
  auth: { oauth2: { scopes: Object.fromEntries([...D1_SCOPES, LOCATION_SCOPE].map((s) => [s, { description: "stub" }])) } },
  resources: { users: { resources: { dataTypes: { resources: { dataPoints: { methods: {
    list: { ...method("list"), parameters: { pageSize: { description: "Optional. If unspecified, at most 1440 data points will be returned. The maximum page size is 10000; values above that will be truncated." } } },
    reconcile: method("reconcile"), dailyRollUp: method("dailyRollUp"),
    rollUp: method("rollUp"),
  } } } } } } },
  schemas: { Range: { description: "The maximum range for `heart-rate` and `total-calories` is 14 days. The maximum range for all other data types is 90 days." } },
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify({ kind: "discovery#restDescription", ...discoveryStub() }, null, 1) + "\n");
}
