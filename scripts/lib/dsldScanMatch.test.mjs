// The DSLD (NIH) scan match shared by the app and scan-barcode "resolve".
// A mocked NIH API only; no network.
import assert from "node:assert/strict";
import test from "node:test";
import {
  DSLD_BASE_URL,
  DSLD_MAX_CANDIDATE_LABELS,
  dsldMatchForResponse,
  dsldMatchIngredientRowCount,
  dsldSearchQueries,
  lookupDsldScanMatch,
} from "../../supabase/functions/_shared/dsld-scan-match.js";
import { buildDsldSecondaryProduct } from "../../features/scanner/dsldScanProduct.js";
import { hasUsableScanIngredients } from "../../features/scanner/scanIngredients.js";

const BARCODE = "0012345678905";

function label(id, upcSku) {
  return {
    id,
    fullName: `Label ${id}`,
    brandName: "Brand",
    upcSku,
    offMarket: 0,
    servingSizes: [{ minQuantity: 1, unit: "Capsule(s)" }],
    ingredientRows: [
      { name: "Zinc", category: "mineral", quantity: [{ quantity: 15, unit: "mg" }] },
    ],
  };
}

// hits: query -> label ids. labels: id -> label. failures: urls that fail.
function nihApi({ hits = {}, labels = {}, fail = () => false, hang = () => false } = {}) {
  const requests = [];
  const fetchImpl = (url, init) => {
    requests.push(url);
    if (hang(url)) {
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    }
    if (fail(url)) return Promise.resolve({ ok: false, status: 503, json: async () => ({}) });
    if (url.includes("/label/")) {
      const id = url.split("/label/")[1];
      return Promise.resolve({ ok: true, json: async () => labels[id] });
    }
    const q = new URL(url).searchParams.get("q");
    return Promise.resolve({ ok: true, json: async () => ({ hits: (hits[q] ?? []).map((id) => ({ _id: id })) }) });
  };
  return { fetchImpl, requests };
}

test("sequential (app) and parallel (server) lookups send the same NIH requests and pick the same label", async () => {
  const queries = dsldSearchQueries(BARCODE, "ean13");
  const hits = { [queries[0]]: ["11", "22"], [queries[1]]: ["22", "33"] };
  const labels = { 11: label(11, "999"), 22: label(22, "0 12345 67890 5"), 33: label(33, "") };
  const app = nihApi({ hits, labels });
  const server = nihApi({ hits, labels });
  const sequential = await lookupDsldScanMatch({ barcode: BARCODE, barcodeType: "ean13", fetchImpl: app.fetchImpl });
  const parallel = await lookupDsldScanMatch({ barcode: BARCODE, barcodeType: "ean13", fetchImpl: server.fetchImpl, parallel: true, timeoutMs: 4000 });
  assert.equal(sequential.dsldMatch?.dsld_id, parallel.dsldMatch?.dsld_id);
  assert.deepEqual(sequential.dsldMatch, parallel.dsldMatch);
  assert.deepEqual([...app.requests].sort(), [...server.requests].sort());
  assert.equal(parallel.requests, server.requests.length);
  assert.equal(parallel.label, labels[parallel.dsldMatch.dsld_id], "the label is held for the save");
});

test("no high-confidence label is a definitive miss; any failed NIH request is unavailable", async () => {
  const miss = await lookupDsldScanMatch({ barcode: BARCODE, barcodeType: "ean13", fetchImpl: nihApi().fetchImpl, parallel: true });
  assert.equal(miss.checked, true);
  assert.equal(miss.dsldMatch, null);
  assert.equal(miss.lookupError, false);

  const queries = dsldSearchQueries(BARCODE, "ean13");
  const broken = nihApi({ hits: { [queries[0]]: ["11"] }, labels: { 11: label(11, BARCODE) }, fail: (url) => url.includes("/label/") });
  const failed = await lookupDsldScanMatch({ barcode: BARCODE, barcodeType: "ean13", fetchImpl: broken.fetchImpl, parallel: true });
  assert.equal(failed.lookupError, true);
  assert.equal(failed.dsldMatch, null);
});

test("a slow NIH API is cut off by the server's timeout and reported unavailable", async () => {
  const slow = nihApi({ hang: () => true });
  const started = Date.now();
  // AbortSignal.timeout's timer doesn't hold Node's event loop open.
  const keepAlive = setTimeout(() => {}, 2000);
  const result = await lookupDsldScanMatch({ barcode: BARCODE, barcodeType: "ean13", fetchImpl: slow.fetchImpl, parallel: true, timeoutMs: 50 });
  clearTimeout(keepAlive);
  assert.equal(result.lookupError, true);
  assert.ok(Date.now() - started < 1000);
});

test("a cache hit sends no NIH request and keeps the id for one label read at save time", async () => {
  const api = nihApi();
  const cached = { source: "dsld", dsld_id: 77, confidence: "high", active_ingredients_with_disclosed_dose: [{ ingredient_name: "Zinc" }] };
  const result = await lookupDsldScanMatch({ barcode: BARCODE, barcodeType: "ean13", fetchImpl: api.fetchImpl, readCache: async () => cached });
  assert.equal(result.cacheHit, true);
  assert.equal(result.cacheDsldId, 77);
  assert.equal(result.label, null);
  assert.equal(api.requests.length, 0);
});

test("a cache read failure is unavailable, not a miss", async () => {
  const result = await lookupDsldScanMatch({
    barcode: BARCODE, barcodeType: "ean13", fetchImpl: nihApi().fetchImpl,
    readCache: async () => { throw new Error("db"); },
  });
  assert.equal(result.lookupError, true);
});

test("label requests are capped and responses never carry NIH's raw label", async () => {
  const queries = dsldSearchQueries(BARCODE, "ean13");
  const ids = Array.from({ length: 10 }, (_, i) => String(100 + i));
  const labels = Object.fromEntries(ids.map((id) => [id, label(Number(id), id === "105" ? BARCODE : "")]));
  const api = nihApi({ hits: { [queries[0]]: ids }, labels });
  const result = await lookupDsldScanMatch({ barcode: BARCODE, barcodeType: "ean13", fetchImpl: api.fetchImpl, parallel: true });
  assert.equal(api.requests.filter((u) => u.startsWith(`${DSLD_BASE_URL}/label/`)).length, DSLD_MAX_CANDIDATE_LABELS);
  assert.equal(result.dsldMatch?.dsld_id, 105);
  const forResponse = dsldMatchForResponse(result.dsldMatch);
  assert.equal("raw_label" in forResponse, false);
  assert.equal(dsldMatchIngredientRowCount(forResponse), 1);
});

test("server and app build the same scan product from the match, so the charge matches the screen", () => {
  const match = {
    source: "dsld", dsld_id: 1, product_name: "Zinc", brand_name: "Brand",
    active_ingredients_with_disclosed_dose: [{ ingredient_name: "Zinc", amount_per_serving: 15, amount_unit: "mg" }],
  };
  const onServer = buildDsldSecondaryProduct({ barcode: BARCODE, product: null, dsldMatch: match, sourceDecision: null });
  const inApp = buildDsldSecondaryProduct({ barcode: BARCODE, product: null, dsldMatch: dsldMatchForResponse(match), sourceDecision: { any: "debug" } });
  assert.equal(hasUsableScanIngredients(onServer), hasUsableScanIngredients(inApp));
  assert.deepEqual(onServer.sourceIngredients, inApp.sourceIngredients);
  assert.equal(hasUsableScanIngredients(buildDsldSecondaryProduct({ barcode: BARCODE, product: null, dsldMatch: { source: "dsld" }, sourceDecision: null })), false);
});
