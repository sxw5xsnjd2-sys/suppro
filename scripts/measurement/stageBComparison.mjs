// Stage A (app-orchestrated lookups) vs Stage B (scan-barcode "resolve")
// with identical mocked workloads. Offline and deterministic: no network, no
// database, no paid API. Both flows run the real scanner store
// (features/scanner/store.js) against the real scan-barcode handler; only the
// network, database, NIH and provider calls are replaced by timed mocks.
//
//   node scripts/measurement/stageBComparison.mjs [--runs 25] [--json]
//
// Latencies are a model (MODEL_MS below), not measurements of production.
// Treat the timing columns as the effect of request structure (round trips,
// sequential vs parallel work); the operation counts are exact for the code.
import { readFileSync } from "node:fs";
import { createScanBarcodeHandler } from "../../supabase/functions/_shared/scan-barcode-handler.js";
import { createMeasurementWriter } from "../../supabase/functions/_shared/aggregate-measurement.js";
import {
  canonicalizeBarcodeType,
  isRetailBarcodeType,
  isValidBarcode,
  normalizeBarcode,
} from "../../supabase/functions/_shared/barcode-providers.js";
import {
  createDsldCacheReader,
  dsldSearchQueries,
  lookupDsldScanMatch,
} from "../../supabase/functions/_shared/dsld-scan-match.js";
import { buildMasterScanProduct, selectMasterRowByCandidates } from "../../features/scanner/masterScanProduct.js";
import * as dsldScanProduct from "../../features/scanner/dsldScanProduct.js";
import * as scanIngredients from "../../features/scanner/scanIngredients.js";
import * as ingredientMatching from "../../features/scanner/ingredientMatching.js";
import * as scannerFailure from "../../src/lib/scannerFailure.js";
import { buildBarcodeLookupCandidates } from "../../supabase/functions/_shared/barcode-providers.js";
import { createDsldGuard, readDsldGuardConfig } from "../../supabase/functions/_shared/dsld-guard.js";
import { createFakeGuardDatabase } from "./fakeGuardDatabase.mjs";

const args = process.argv.slice(2);
const RUNS = Number(args[args.indexOf("--runs") + 1]) > 0 && args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 25;
const JSON_OUTPUT = args.includes("--json");

// Modelled one-way service times in milliseconds.
const MODEL_MS = {
  deviceRoundTrip: 120, // phone <-> Supabase (Edge Function or PostgREST), per request
  edgeAuth: 20, // auth.getUser inside each Edge Function request
  dbQuery: 12, // one PostgREST/RPC query from an Edge Function
  nihFromDevice: 320,
  nihFromServer: 260,
  providerHttp: 350, // each external provider HTTP request
  internalPersist: 90, // scan-barcode -> persist-go-upc-product (same region)
  photoPipeline: 4500, // OCR + extraction + save; identical in both stages
};
const TIME_SCALE = 0.04; // real ms per model ms
const JITTER = 0.2;

let seed = 20261214;
function random() {
  seed = (seed * 1664525 + 1013904223) % 2 ** 32;
  return seed / 2 ** 32;
}
function sleep(modelMs) {
  const jittered = modelMs * (1 - JITTER + 2 * JITTER * random());
  return new Promise((resolve) => setTimeout(resolve, jittered * TIME_SCALE));
}

/* ---------- Workloads ---------- */
const BARCODE = "0012345678905";
const MASTER_ROW = {
  product_id: "prod-1", barcode: BARCODE, display_name: "Catalogue Magnesium",
  active_ingredients_json: [{ name: "Magnesium", dosageValue: "200", dosageUnit: "mg" }],
  serving_size_text: "1 capsule", verification_status: "verified", photo_improvement_revision: 0, ingredient_count: 1,
};
const LABEL = {
  id: 4242, fullName: "NIH Zinc", brandName: "Brand", upcSku: "0 12345 67890 5", offMarket: 0,
  servingSizes: [{ minQuantity: 1, unit: "Capsule(s)" }],
  ingredientRows: [{ name: "Zinc", category: "mineral", quantity: [{ quantity: 15, unit: "mg" }] }],
};
const PROVIDER_PRODUCT = { productName: "Provider Vitamin D", brand: "Brand", ingredientsText: "Vitamin D3 25 mcg" };

const WORKLOADS = {
  catalogue_hit: { catalog: true },
  dsld_hit: { dsldLabel: true },
  dsld_cache_hit: { dsldCache: true },
  provider_hit: { provider: { healthcare_api: "not_found", go_upc: "found" } },
  complete_miss: { provider: { healthcare_api: "not_found", go_upc: "not_found", ean_search: "not_found", open_food_facts: "not_found" } },
  provider_outage: { provider: { healthcare_api: "not_found", go_upc: "unavailable", ean_search: "not_found", open_food_facts: "not_found" } },
};

/* ---------- Counters ---------- */
function createCounts() {
  return {
    roundTrips: 0, // requests from the phone to SUPPRO's backend
    nihFromPhone: 0, // requests from the phone to NIH
    dbResponsePath: 0, // database queries before the user sees a result
    dbDeferred: 0, // measurement and other work after the response
    nihFromServer: 0,
    providerHttp: 0,
    internalCalls: 0,
  };
}

/* ---------- Mocked server ---------- */
// measurement: "disabled" (production default: no writer at all) or
// "opted_in" (enabled globally and this member participates).
function createServer(workload, counts, { stageB, measurement }) {
  const participating = measurement === "opted_in";
  const operations = new Map();
  const deferredTasks = [];
  let deferredPhase = false;
  const db = async () => {
    if (deferredPhase) counts.dbDeferred += 1; else counts.dbResponsePath += 1;
    await sleep(MODEL_MS.dbQuery);
  };
  const nih = async (fromDevice) => {
    if (fromDevice) counts.nihFromPhone += 1; else counts.nihFromServer += 1;
    await sleep(fromDevice ? MODEL_MS.nihFromDevice : MODEL_MS.nihFromServer);
  };
  // A minimal NIH API for the workload.
  const nihFetch = (fromDevice) => async (url) => {
    await nih(fromDevice);
    if (url.includes("/label/")) return new Response(JSON.stringify(LABEL));
    const q = new URL(url).searchParams.get("q");
    const hit = workload.dsldLabel && q === dsldSearchQueries(BARCODE, "ean13")[0];
    return new Response(JSON.stringify({ hits: hit ? [{ _id: String(LABEL.id) }] : [] }));
  };
  // DSLD cache over the mocked database.
  const cacheClient = (fromDevice) => ({
    from(table) {
      const rows = table === "dsld_products_cache"
        ? (workload.dsldCache ? [{ dsld_id: LABEL.id, barcode_normalized: BARCODE, product_name: "NIH Zinc", brand_name: "Brand" }] : [])
        : table === "dsld_product_ingredients" ? [{ ingredient_name: "Zinc", amount_per_serving: 15, amount_unit: "mg", ingredient_category: "mineral", row_order: 1 }] : [];
      const q = new Proxy({}, {
        get(_, name) {
          if (name === "then") {
            return async (resolve) => {
              if (fromDevice) { counts.roundTrips += 1; await sleep(MODEL_MS.deviceRoundTrip); }
              await db();
              resolve({ data: rows, error: null });
            };
          }
          return () => q;
        },
      });
      return q;
    },
  });
  const providerCascade = async ({ purpose }) => {
    const plan = purpose === "image" ? { go_upc: workload.dsldLabel || workload.dsldCache ? "not_found" : "not_found" } : (workload.provider ?? {});
    const attempts = [];
    for (const provider of ["healthcare_api", "go_upc", "ean_search", "open_food_facts"]) {
      const outcome = plan[provider];
      if (!outcome) continue;
      counts.providerHttp += 1;
      await sleep(MODEL_MS.providerHttp);
      attempts.push({ provider, status: outcome, durationMs: MODEL_MS.providerHttp, requests: 1 });
      if (outcome === "found") {
        return { status: "found", provider, product: { ...PROVIDER_PRODUCT, scanDataSource: provider }, attempts };
      }
    }
    const unavailable = attempts.some((a) => a.status === "unavailable");
    return { status: unavailable ? "unavailable" : "not_found", attempts };
  };
  const measurementAdmin = {
    from() {
      const q = { select: () => q, eq: () => q, in: () => q, limit: () => q, abortSignal: () => q,
        maybeSingle: async () => { counts.dbDeferred += 1; return { data: { enabled: participating }, error: null }; } };
      return q;
    },
    rpc: () => ({ abortSignal: async () => { counts.dbDeferred += 1; return {}; } }),
  };
  // Stage B's NIH safeguards and paid-provider budget, each check a database
  // round trip (none refuses in these single scans: see
  // nihSafeguardsComparison.mjs for bursts, throttling and outages).
  const guardDb = createFakeGuardDatabase();
  const guard = createDsldGuard({
    rpc: async (name, args) => { await db(); return guardDb.rpc(name, args); },
    enforceAccountBudget: async () => { await db(); return { ok: true }; },
    config: readDsldGuardConfig(),
    logger: { warn() {}, error() {} },
  });
  const handler = createScanBarcodeHandler({
    authenticate: async () => { await sleep(MODEL_MS.edgeAuth); return { ok: true, user: { id: "a0000000-0000-4000-8000-000000000001" } }; },
    enforceQuota: async () => { await db(); return { ok: true }; },
    resolveTier: async () => { await db(); return { ok: true, tier: "free" }; },
    admit: async ({ operationId }) => {
      await db();
      const op = operations.get(operationId);
      if (op?.status === "succeeded") return { status: "already_succeeded", result: op.result };
      if (op?.status === "recovery") return { status: "recovery" };
      operations.set(operationId, { status: "reserved" });
      return { status: "reserved", usage: { used: 0, reserved: 1 } };
    },
    finalize: async ({ operationId, result }) => {
      await db();
      const op = operations.get(operationId);
      if (op?.status === "succeeded") return { status: "already_succeeded" };
      operations.set(operationId, { status: "succeeded", result });
      return { status: "succeeded" };
    },
    release: async () => { await db(); return { status: "released" }; },
    grantRecovery: async ({ operationId }) => {
      await db();
      operations.set(operationId, { status: "recovery" });
      return { status: "recovery", recoveries: { limit: 10, used: 1, remaining: 9 } };
    },
    findCatalogProduct: async () => {
      await db();
      return workload.catalog ? { found: true, hasIngredients: true } : { found: false, hasIngredients: false };
    },
    lookupProviders: providerCascade,
    persistProviderProduct: async () => { counts.internalCalls += 1; await sleep(MODEL_MS.internalPersist); await db(); return { productId: "prod-provider" }; },
    ...(stageB ? {
      findCatalogRows: async () => { await db(); return workload.catalog ? [MASTER_ROW] : []; },
      lookupDsld: async ({ barcode, barcodeType, userId }) => {
        const result = await lookupDsldScanMatch({
          barcode, barcodeType, readCache: createDsldCacheReader(cacheClient(false)), fetchImpl: nihFetch(false), parallel: true, timeoutMs: 4000,
          admitRequests: guard.admitter(userId),
        });
        await guard.report(result.network);
        return result;
      },
      admitProviderLookup: async () => { await db(); return { ok: true }; },
      fetchDsldLabel: async () => { await nih(false); return LABEL; },
      persistDsldLabel: async () => { counts.internalCalls += 1; await sleep(MODEL_MS.internalPersist); await db(); return { productId: "prod-dsld", verificationStatus: "dsld_verified" }; },
      // Runs after the response, for participants only (3 ranking-worker reads).
      loadProductQuality: async () => {
        for (let i = 0; i < 3; i += 1) { counts.dbDeferred += 1; await sleep(MODEL_MS.dbQuery); }
        return { ingredients: "matched", doses: "all", score: "ready" };
      },
    } : {}),
    measurement: createMeasurementWriter({ admin: measurementAdmin, enabled: measurement === "disabled" ? "false" : "true", waitUntil: (p) => deferredTasks.push(p) }),
    logger: { log() {}, warn() {}, error() {} },
  });
  const call = async (body) => {
    counts.roundTrips += 1;
    await sleep(MODEL_MS.deviceRoundTrip);
    const response = await handler(new Request("https://example.test/functions/v1/scan-barcode", { method: "POST", body: JSON.stringify(body) }));
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data?.error ?? "failed");
      error.status = response.status;
      error.code = data?.code ?? null;
      throw error;
    }
    return data;
  };
  const settleDeferred = async () => {
    deferredPhase = true;
    for (let i = 0; i < 5; i += 1) await Promise.all(deferredTasks.splice(0));
    deferredPhase = false;
  };
  return { call, nihFetch, cacheClient, db, settleDeferred };
}

/* ---------- The real scanner store with mocked I/O ---------- */
const storeSource = readFileSync(new URL("../../features/scanner/store.js", import.meta.url), "utf8");
const importedNames = Array.from(storeSource.matchAll(/import\s+(?:\{([\s\S]*?)\}|(\w+))\s+from\s+"[^"]+";/g))
  .flatMap(([, named, single]) => (named ? named.split(",").map((n) => n.trim().split(/\s+as\s+/).pop()) : [single]))
  .filter(Boolean);
const storeBody = storeSource.replace(/import\s+[\s\S]*?from\s+"[^"]+";\n/g, "")
  .replace("export const useScannerStore =", "const useScannerStore =");

function createStore(set) {
  let state;
  const setState = (updater) => { state = { ...state, ...(typeof updater === "function" ? updater(state) : updater) }; };
  state = set(setState, () => state);
  return { getState: () => state, setState };
}

function loadStore(deps) {
  const values = importedNames.map((name) => (name in deps ? deps[name] : () => {}));
  return new Function(...importedNames, `${storeBody}\nreturn useScannerStore;`)(...values);
}

function clientFor(server, workload, counts, { stageB }) {
  let operation = 0;
  const lookupResult = (data, purpose) => (data?.status === "found" && data.product ? {
    product: data.product, provider: data.provider ?? null,
    persisted: data.persisted?.productId ? data.persisted : null,
    finalized: purpose === "product" && Boolean(data.product.ingredientsText?.trim()),
  } : null);
  const recoveries = new Map();
  return {
    create: createStore,
    canonicalizeBarcodeType, isRetailBarcodeType, isValidBarcode, normalizeBarcode,
    supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
    // Device -> PostgREST catalogue read (Stage A only).
    fetchSupplementProductsMasterScanProduct: async (barcode, barcodeType) => {
      await sleep(MODEL_MS.deviceRoundTrip);
      counts.roundTrips += 1;
      await server.db();
      const rows = workload.catalog ? [MASTER_ROW] : [];
      return buildMasterScanProduct(selectMasterRowByCandidates(rows, buildBarcodeLookupCandidates(barcode, barcodeType)), barcode);
    },
    buildScanDebugMetadata: (meta) => meta,
    // Device DSLD lookup (Stage A only): sequential, no timeout, as before.
    maybeFetchDsldScanMatch: async ({ barcode, barcodeType }) => {
      const result = await lookupDsldScanMatch({
        barcode, barcodeType, readCache: createDsldCacheReader(server.cacheClient(true)),
        fetchImpl: server.nihFetch(true),
      });
      return { checked: result.checked, cacheHit: result.cacheHit, confidence: result.confidence, dsldMatch: result.dsldMatch };
    },
    // Device -> persist-go-upc-product, which re-reads NIH's label.
    persistDsldProduct: async () => {
      counts.roundTrips += 1;
      await sleep(MODEL_MS.deviceRoundTrip + MODEL_MS.edgeAuth);
      await server.db();
      await sleep(MODEL_MS.nihFromServer);
      counts.nihFromServer += 1;
      await server.db();
      return { productId: "prod-dsld", verificationStatus: "dsld_verified" };
    },
    beginBarcodeScan: (a) => server.call({ action: "begin", ...a }),
    // Mirrors src/data/scanBarcodeApi.js, including noteScanRecovery.
    lookupBarcodeProviders: async ({ purpose = "product", ...a }) => {
      const data = await server.call({ action: "lookup", purpose, ...a });
      if (data?.recovery) recoveries.set(a.operationId, { status: data.recovery, recoveries: data.recoveries ?? null });
      return lookupResult(data, purpose);
    },
    completeBarcodeScan: (a) => server.call({ action: "complete", ...a }),
    releaseBarcodeScan: async () => null,
    requestScanRecovery: async (a) => {
      if (recoveries.has(a.operationId)) return recoveries.get(a.operationId);
      const data = await server.call({ action: "recover", ...a });
      return { status: data?.status, recoveries: data?.recoveries ?? null };
    },
    resolveBarcodeScan: async (a) => {
      if (!stageB) return { unsupported: true };
      const data = await server.call({ action: "resolve", ...a });
      if (data?.recovery) recoveries.set(a.operationId, { status: data.recovery, recoveries: data.recoveries ?? null });
      return data;
    },
    createScanOperationId: () => `5ca70000-0000-4000-8000-${String(++operation).padStart(12, "0")}`,
    isScanQuotaExceededFailure: (e) => e?.code === "scan_quota_exceeded",
    fetchIngredientMatchCatalog: async () => [],
    queueMissingActiveIngredients: async () => {},
    enrichProductImageIfNeeded: async () => null,
    createLatencyTrace: () => ({ traceId: "t", start: () => () => {}, measure: async (_s, fn) => fn(), record: () => {} }),
    createLatencyTraceId: () => "t",
    createScanRequestId: (id) => `scan-${id}`,
    logScanTiming: () => {},
    logBuildAwareDiagnostic: () => {},
    logDevelopmentDiagnostic: () => {},
    buildScanResultHydrationKey: () => "k",
    invalidateScanResultHydration: () => {},
    ...scannerFailure,
    ...ingredientMatching,
    ...dsldScanProduct,
    ...scanIngredients,
    buildMasterScanProduct,
  };
}

/* ---------- Runs ---------- */
async function runScan(workloadName, stageB, measurement) {
  const workload = WORKLOADS[workloadName];
  const counts = createCounts();
  const server = createServer(workload, counts, { stageB, measurement });
  const useScannerStore = loadStore(clientFor(server, workload, counts, { stageB }));
  const started = performance.now();
  await useScannerStore.getState().processBarcode(BARCODE, "ean13");
  const state = useScannerStore.getState();
  // A miss or a product without ingredients waits for the recovery answer
  // before photos can be sent; include it in the time to a usable screen.
  if (state.status === "not_found" || state.status === "no_ingredients") {
    await new Promise((resolve) => setImmediate(resolve));
    await useScannerStore.getState().recovery;
  }
  const elapsed = (performance.now() - started) / TIME_SCALE;
  await server.settleDeferred();
  return { elapsed, counts, status: state.status };
}

// A retried request after a dropped response, same operation id.
async function runRetry(stageB, measurement) {
  const workload = WORKLOADS.provider_hit;
  const counts = createCounts();
  const server = createServer(workload, counts, { stageB, measurement });
  const body = { operationId: "5ca70000-0000-4000-8000-0000000000aa", barcode: BARCODE, barcodeType: "ean13" };
  if (stageB) await server.call({ action: "resolve", ...body });
  else {
    await server.call({ action: "begin", ...body });
    await server.call({ action: "lookup", purpose: "product", ...body });
  }
  await server.settleDeferred();
  const before = { ...counts };
  const started = performance.now();
  await server.call({ action: stageB ? "resolve" : "lookup", purpose: "product", ...body });
  const elapsed = (performance.now() - started) / TIME_SCALE;
  await server.settleDeferred();
  const delta = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v - before[k]]));
  return { elapsed, counts: delta, status: "retry" };
}

// Photo recovery after a genuine miss: the miss, then one photo request. The
// photo pipeline itself is identical; Stage B adds one participant-only
// catalogue-context read (parallel to OCR) and deferred quality reads.
async function runPhotoRecovery(stageB, measurement) {
  const miss = await runScan("complete_miss", stageB, measurement);
  const counts = { ...miss.counts };
  counts.roundTrips += 1;
  const started = performance.now();
  await sleep(MODEL_MS.deviceRoundTrip + MODEL_MS.photoPipeline);
  const elapsed = miss.elapsed + (performance.now() - started) / TIME_SCALE;
  if (measurement === "opted_in") {
    counts.dbDeferred += 2; // preference read + counter write (both stages)
    if (stageB) counts.dbDeferred += 1 + 3; // context read + product quality reads
  }
  return { elapsed, counts, status: "photo" };
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function measure(name, run) {
  await run(); // warm-up (JIT), not recorded
  const samples = [];
  let counts = null;
  let status = null;
  for (let i = 0; i < RUNS; i += 1) {
    const result = await run();
    samples.push(result.elapsed);
    counts = result.counts;
    status = result.status;
  }
  return { name, status, median: Math.round(percentile(samples, 50)), p95: Math.round(percentile(samples, 95)), counts };
}

const rows = [];
for (const measurement of ["disabled", "opted_in"]) {
  for (const workload of Object.keys(WORKLOADS)) {
    for (const stageB of [false, true]) {
      rows.push({ workload, measurement, stage: stageB ? "B" : "A", ...(await measure(workload, () => runScan(workload, stageB, measurement))) });
    }
  }
  for (const stageB of [false, true]) {
    rows.push({ workload: "retry_after_success", measurement, stage: stageB ? "B" : "A", ...(await measure("retry", () => runRetry(stageB, measurement))) });
  }
  for (const stageB of [false, true]) {
    rows.push({ workload: "photo_recovery_after_miss", measurement, stage: stageB ? "B" : "A", ...(await measure("photo", () => runPhotoRecovery(stageB, measurement))) });
  }
}

if (JSON_OUTPUT) {
  console.log(JSON.stringify({ model: MODEL_MS, runs: RUNS, rows }, null, 2));
} else {
  console.log(`Stage A vs Stage B · ${RUNS} runs per cell · modelled latencies (ms): ${JSON.stringify(MODEL_MS)}`);
  console.log("measurement: disabled = production default (no measurement work); opted_in = enabled and the member participates.");
  console.log("Times run from tap to a usable screen (for a miss: until the free photo recovery is confirmed).\n");
  const header = ["workload", "measurement", "stage", "result", "median ms", "p95 ms", "phone->SUPPRO", "phone->NIH",
    "DB before result", "DB after result", "server->NIH", "provider HTTP", "internal calls"];
  const table = rows.map((r) => [r.workload, r.measurement, r.stage, r.status, r.median, r.p95,
    r.counts.roundTrips, r.counts.nihFromPhone, r.counts.dbResponsePath, r.counts.dbDeferred, r.counts.nihFromServer,
    r.counts.providerHttp, r.counts.internalCalls]);
  const widths = header.map((h, i) => Math.max(String(h).length, ...table.map((row) => String(row[i]).length)));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join("  ");
  console.log(line(header));
  for (const row of table) console.log(line(row));
}
