import assert from "node:assert/strict";
import { test } from "node:test";
import { presignUrl } from "../src/presign.mjs";

// AWS documentation example "Authenticating Requests: Using Query Parameters"
// (GET /test.txt on examplebucket, us-east-1, 86400 s, 2013-05-24).
test("matches the published SigV4 query-string example", async () => {
  const url = await presignUrl({
    method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1", expires: 86400, date: new Date("2013-05-24T00:00:00Z"),
  });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test("R2 EU URL shape: S3 endpoint, region auto, encoded key", async () => {
  const url = new URL(await presignUrl({ host: "acct.eu.r2.cloudflarestorage.com", path: "/ga-consumer-staging/spike/rel-005/run-1/1.png", accessKeyId: "a", secretAccessKey: "b", date: new Date("2026-12-09T00:00:00Z") }));
  assert.equal(url.searchParams.get("X-Amz-Credential"), "a/20261209/auto/s3/aws4_request");
  assert.equal(url.pathname, "/ga-consumer-staging/spike/rel-005/run-1/1.png");
});
