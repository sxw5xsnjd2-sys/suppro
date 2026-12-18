// Reproducible local CPU and allocation timing. All dependencies that would
// access services are mocked. Pass the directory of a git archive of the parent.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { renderAggregateMeasurementReport } from "../lib/aggregateMeasurementReport.mjs";
import { createScanBarcodeHandler } from "../../supabase/functions/_shared/scan-barcode-handler.js";
import { createMeasurementWriter } from "../../supabase/functions/_shared/aggregate-measurement.js";
import * as providers from "../../supabase/functions/_shared/barcode-providers.js";
import { createAiUsageMeter } from "../../supabase/functions/_shared/ai-usage.js";

const baseline = process.argv[2];
if (!baseline) throw new Error("Pass a parent archive directory (see docs/measurement.md)");
const loadParent = (file) => import(pathToFileURL(path.resolve(baseline, "supabase/functions/_shared", file)));
const parentHandler = (await loadParent("scan-barcode-handler.js")).createScanBarcodeHandler;
const parentProviders = await loadParent("barcode-providers.js");

const code = "2000000000017";
const scan = { action: "lookup", operationId: "5ca70000-0000-4000-8000-000000000001", barcode: code, barcodeType: "ean13" };
const logger = { log() {}, warn() {}, error() {} };
const providerFetch = async (url) => url.includes("openfoodfacts")
  ? new Response('{"status":0}')
  : new Response(null, { status: 404 });
const resolve = (mod) => (args = {}) => mod.resolveBarcodeFromProviders({
  barcode: code, barcodeType: "ean13", ...args, logger, fetchImpl: providerFetch,
  config: mod.readBarcodeProviderConfig((name) => ({ GO_UPC_API_KEY: "mock", EAN_SEARCH_TOKEN: "mock" })[name]),
});
function makeHandler(createHandler, providerModule) {
  return createHandler({
    authenticate: async () => ({ ok: true, user: { id: "a0000000-0000-4000-8000-000000000001" } }),
    enforceQuota: async () => ({ ok: true }),
    resolveTier: async () => ({ ok: true, tier: "free" }),
    admit: async () => ({ status: "reserved" }),
    grantRecovery: async () => ({ status: "recovery" }),
    lookupProviders: resolve(providerModule),
    recordProviderCalls: async () => {},
    measurement: createMeasurementWriter({
      enabled: "true",
      admin: {
        from() {
          const query = { select: () => query, eq: () => query, abortSignal: () => query,
            maybeSingle: async () => ({ data: { enabled: true } }) };
          return query;
        },
        rpc: () => ({ abortSignal: async () => ({}) }),
      },
    }),
    logger,
  });
}
const oldHandler = makeHandler(parentHandler, parentProviders);
const newHandler = makeHandler(createScanBarcodeHandler, providers);
const runHandler = (handler, body) => async () => {
  const response = await handler(new Request("https://example.test", {
    method: "POST", body: JSON.stringify(body),
  }));
  return response.json();
};
const parentScan = runHandler(oldHandler, scan);
const measuredScan = runHandler(newHandler, scan);
assert.deepEqual(await measuredScan(), await parentScan());

const aiBody = JSON.stringify({ model: "mock", choices: [{ message: { content: "X".repeat(4096) } }],
  usage: { prompt_tokens: 6000, completion_tokens: 350, prompt_tokens_details: { cached_tokens: 2000 } } });
const aiFetch = async () => new Response(aiBody);
let pending = [];
const meter = createAiUsageMeter({ fetchImpl: aiFetch, record: async () => {}, waitUntil: (p) => pending.push(p), logger });
const rawAi = async () => (await aiFetch()).json();
const measuredAi = async () => {
  const payload = await (await meter.fetch("https://example.test", {}, { feature: "ai_chat" })).json();
  await Promise.all(pending);
  pending = [];
  return payload;
};

const fixture = JSON.parse(readFileSync(new URL("../../docs/measurement-sample.json", import.meta.url), "utf8"));
const snapshot = JSON.stringify(fixture);
const report = () => renderAggregateMeasurementReport(fixture, { testDataLabel: "SYNTHETIC DATA ONLY" });
const results = [];
const summarize = (row, samples) => {
  samples.sort((a, b) => a - b);
  const at = (q) => samples[Math.ceil(samples.length * q) - 1];
  results.push({ path: row, samples: samples.length, p50_ms: +at(0.5).toFixed(4), p95_ms: +at(0.95).toFixed(4) });
};
async function measure(leftName, left, rightName, right) {
  const leftSamples = [], rightSamples = [];
  const timed = async (work, samples) => {
    const start = performance.now();
    await work();
    samples.push(performance.now() - start);
  };
  for (let i = 0; i < 300; i++) {
    await left();
    await right();
  }
  for (let i = 0; i < 2000; i++) {
    if (i % 2) {
      await timed(left, leftSamples);
      await timed(right, rightSamples);
    } else {
      await timed(right, rightSamples);
      await timed(left, leftSamples);
    }
  }
  summarize(leftName, leftSamples);
  summarize(rightName, rightSamples);
}
await measure("Parent scan handler + providers", parentScan, "Stage A scan handler + providers", measuredScan);
await measure("Parent provider cascade", resolve(parentProviders), "Stage A provider cascade", resolve(providers));
await measure("Unmetered AI fetch + parse", rawAi, "Metered AI incl. background parse/write", measuredAi);
await measure("JSON snapshot parsing", () => JSON.parse(snapshot), "Text report formatting", report);
console.log(`${process.version} on ${os.cpus()[0].model} (${os.arch()})`);
console.table(results);
