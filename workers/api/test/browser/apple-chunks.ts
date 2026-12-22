// REL-209b (#75): page entry for apple-chunks.browser.test.mjs. Runs the shared chunk-boundary
// checks against the real parser modules in the browser under test.
import { indexExport, extractHeartRate, tagScanner } from "../../client/import/apple/parse";
import { AppleError } from "../../client/import/apple/zip";
// @ts-ignore: plain ESM test fixture
import { runChunkChecks } from "../fixtures/apple-chunks.mjs";

const blob = async (p: string) => (await fetch(p)).blob();
(window as unknown as { runChunks: () => Promise<unknown> }).runChunks = async () =>
  runChunkChecks({ indexExport, extractHeartRate, tagScanner, AppleError }, { stored: await blob("/stored.zip"), deflated: await blob("/deflated.zip") });
