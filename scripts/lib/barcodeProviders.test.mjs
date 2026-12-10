import assert from "node:assert/strict";
import test from "node:test";
import {
  BARCODE_PROVIDERS,
  lookupHealthcareApi,
  mapHealthcareApiProduct,
  readBarcodeProviderConfig,
  resolveBarcodeFromProviders,
} from "../../supabase/functions/_shared/barcode-providers.js";

const BARCODE = "5012345678900";
const SECRET = "test-healthcare-key";
const silentLogger = { log() {}, error() {} };

// Shaped like Healthcare API's ProductDetail (OpenAPI 0.2.1).
const HB_PRODUCT = {
  source_url: "https://www.hollandandbarrett.com/shop/product/example-magnesium-60018123",
  sku: "60018123",
  name: "Example Magnesium Glycinate 120 Capsules",
  brand: "Example Brand",
  size: "120 Capsules",
  barcode_value: BARCODE,
  barcode_type: "EAN13",
  current_price: "12.99",
  list_price: "12.99",
  sale_price: null,
  currency: "GBP",
  directions: "Take 2 capsules daily with food.",
  nutritionals: "Per 2 capsules: Magnesium (as glycinate) 200mg (53% NRV)",
  ingredients: "Magnesium Bisglycinate, Capsule Shell (Hydroxypropyl Methylcellulose)",
  description: "Supports reduction of tiredness and fatigue.",
  image_urls: ["http://insecure.example/image.jpg", "https://images.example/magnesium.jpg"],
};

function jsonResponse(status, body) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers ?? {} });
    for (const [pattern, handler] of routes) {
      if (String(url).includes(pattern)) {
        return typeof handler === "function" ? handler(String(url)) : handler();
      }
    }
    return jsonResponse(404, { error: { code: "not_found", message: "Not found" } });
  };
  return { calls, fetchImpl };
}

function config(overrides = {}) {
  const env = {
    HEALTHCARE_API_KEY: SECRET,
    GO_UPC_API_KEY: "go-upc-key",
    EAN_SEARCH_TOKEN: "ean-token",
    ...overrides,
  };
  return readBarcodeProviderConfig((name) => env[name]);
}

test("Healthcare API is called per documented contract: retailer route, barcode query, X-API-Key header", async () => {
  const { calls, fetchImpl } = fakeFetch([["/v1/hb/products/search", () => jsonResponse(200, HB_PRODUCT)]]);
  const result = await lookupHealthcareApi({
    barcode: BARCODE,
    config: config().healthcareApi,
    fetchImpl,
  });

  assert.equal(result.status, "found");
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, "https://api.healthcare-api.com");
  assert.equal(url.pathname, "/v1/hb/products/search");
  assert.equal(url.searchParams.get("query"), BARCODE);
  assert.equal(url.searchParams.get("query_type"), "barcode");
  assert.equal(calls[0].headers["X-API-Key"], SECRET);
  // The key travels only in the header, never in the URL.
  assert.doesNotMatch(calls[0].url, new RegExp(SECRET));
});

test("Healthcare API products map only verified fields into the allowlisted DTO", () => {
  const product = mapHealthcareApiProduct(HB_PRODUCT, {
    barcode: BARCODE,
    retailer: "hb",
    retrievedAt: "2026-11-28T10:00:00.000Z",
  });

  assert.equal(product.productName, "Example Magnesium Glycinate 120 Capsules");
  assert.equal(product.brand, "Example Brand");
  assert.equal(product.barcode, BARCODE);
  assert.equal(product.imageUrl, "https://images.example/magnesium.jpg", "only https images");
  assert.equal(product.retailer, "Holland & Barrett");
  assert.equal(product.packSizeText, "120 Capsules");
  assert.equal(product.servingSizeText, null, "pack size is not a serving size");
  assert.match(product.ingredientsText, /Magnesium \(as glycinate\) 200mg/);
  assert.match(product.ingredientsText, /Magnesium Bisglycinate/);
  assert.equal(product.scanDataSource, "healthcare_api");
  assert.equal(product.verificationStatus, "healthcare_api_unverified");
  assert.equal(product.hasIncompleteDetails, true);
  assert.deepEqual(product.sourceIngredients, [], "no doses are invented");
  // Marketing copy, prices and raw payload fields never leave the server.
  const serialized = JSON.stringify(product);
  for (const forbidden of ["tiredness", "12.99", "current_price", "directions", "sku"]) {
    assert.doesNotMatch(serialized, new RegExp(forbidden), forbidden);
  }
});

test("Healthcare API payloads that fail validation or name another barcode are not matches", () => {
  const opts = { barcode: BARCODE, retailer: "hb", retrievedAt: "2026-11-28T10:00:00.000Z" };
  assert.equal(mapHealthcareApiProduct(null, opts), null);
  assert.equal(mapHealthcareApiProduct({ ...HB_PRODUCT, name: "" }, opts), null);
  assert.equal(mapHealthcareApiProduct({ ...HB_PRODUCT, sku: undefined }, opts), null);
  assert.equal(mapHealthcareApiProduct({ ...HB_PRODUCT, barcode_value: "5099999999999" }, opts), null);
  // Leading zeros are not a different barcode.
  assert.ok(mapHealthcareApiProduct({ ...HB_PRODUCT, barcode_value: "0" + BARCODE }, opts));
  // Missing label text stays empty rather than becoming "0 mg".
  const bare = mapHealthcareApiProduct({ ...HB_PRODUCT, nutritionals: null, ingredients: null }, opts);
  assert.equal(bare.ingredientsText, "");
});

test("Healthcare API stops at the first retailer that stocks the product", async () => {
  const { calls, fetchImpl } = fakeFetch([
    ["/v1/hb/", () => jsonResponse(404, { error: { code: "not_found", message: "Not found" } })],
    ["/v1/sd/", () => jsonResponse(200, { ...HB_PRODUCT, source_url: "https://www.superdrug.com/p/1" })],
  ]);
  const result = await lookupHealthcareApi({ barcode: BARCODE, config: config().healthcareApi, fetchImpl });
  assert.equal(result.status, "found");
  assert.equal(result.product.retailer, "Superdrug");
  assert.deepEqual(
    calls.map((call) => new URL(call.url).pathname),
    ["/v1/hb/products/search", "/v1/sd/products/search"]
  );
});

test("an invalid or exhausted Healthcare API key is an outage, not a missing product, and skips other retailers", async () => {
  for (const status of [401, 403, 402, 429]) {
    const { calls, fetchImpl } = fakeFetch([["/v1/", () => jsonResponse(status, { detail: "nope" })]]);
    const result = await lookupHealthcareApi({ barcode: BARCODE, config: config().healthcareApi, fetchImpl });
    assert.equal(result.status, "unavailable", String(status));
    assert.equal(calls.length, 1, `${status} is not retried across retailers`);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
  }
});

test("Healthcare API can be switched off without a rebuild, and is skipped without a key", async () => {
  assert.equal(config({ HEALTHCARE_API_ENABLED: "false" }).healthcareApi.enabled, false);
  assert.equal(config({ HEALTHCARE_API_KEY: "" }).healthcareApi.enabled, false);
  assert.equal(config().healthcareApi.enabled, true);
  assert.deepEqual(config({ HEALTHCARE_API_RETAILERS: "tesco, bogus ,hb" }).healthcareApi.retailers, [
    "tesco",
    "hb",
  ]);

  const { calls, fetchImpl } = fakeFetch([]);
  const skipped = await lookupHealthcareApi({
    barcode: BARCODE,
    config: config({ HEALTHCARE_API_ENABLED: "off" }).healthcareApi,
    fetchImpl,
  });
  assert.equal(skipped.status, "skipped");
  assert.equal(calls.length, 0);
});

test("the cascade tries Healthcare API first and falls back to the existing providers", async () => {
  const { calls, fetchImpl } = fakeFetch([
    ["api.healthcare-api.com", () => jsonResponse(429, {})],
    [
      "go-upc.com",
      () =>
        jsonResponse(200, {
          code: BARCODE,
          product: { name: "Go Magnesium", brand: "Go", imageUrl: "https://go.example/i.jpg", ingredients: { text: "Magnesium 200mg" } },
        }),
    ],
  ]);
  const result = await resolveBarcodeFromProviders({
    barcode: BARCODE,
    barcodeType: "ean13",
    config: config(),
    fetchImpl,
    logger: silentLogger,
  });
  assert.equal(result.status, "found");
  assert.equal(result.provider, BARCODE_PROVIDERS.GO_UPC);
  assert.equal(result.product.ingredientsText, "Magnesium 200mg");
  assert.deepEqual(
    result.attempts.map((attempt) => [attempt.provider, attempt.status]),
    [
      ["healthcare_api", "unavailable"],
      ["go_upc", "found"],
    ]
  );
  assert.ok(calls.every((call) => !call.url.includes("ean-search")), "stops at the first product");
});

test("a miss is definitive only when every provider answered; outages stay retryable", async () => {
  const allMiss = fakeFetch([
    ["ean-search.org", () => jsonResponse(200, [{ error: "Barcode not found" }])],
    ["openfoodfacts.org", () => jsonResponse(200, { status: 0 })],
  ]);
  const miss = await resolveBarcodeFromProviders({
    barcode: BARCODE,
    barcodeType: "ean13",
    config: config(),
    fetchImpl: allMiss.fetchImpl,
    logger: silentLogger,
  });
  assert.equal(miss.status, "not_found");

  const outage = fakeFetch([
    ["openfoodfacts.org", () => jsonResponse(503, {})],
  ]);
  const partial = await resolveBarcodeFromProviders({
    barcode: BARCODE,
    barcodeType: "ean13",
    config: config(),
    fetchImpl: outage.fetchImpl,
    logger: silentLogger,
  });
  assert.equal(partial.status, "unavailable");
  // 503 is retried once.
  assert.equal(outage.calls.filter((call) => call.url.includes("openfoodfacts")).length, 2);
});

test("network failures and timeouts are retried once, then reported as unavailable", async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    throw new TypeError("fetch failed");
  };
  const result = await lookupHealthcareApi({
    barcode: BARCODE,
    config: { ...config().healthcareApi, retailers: ["hb"] },
    fetchImpl,
  });
  assert.equal(result.status, "unavailable");
  assert.equal(attempts, 2);
});

test("Open Food Facts is only asked about retail barcodes, and the EAN-Search token never leaks", async () => {
  const { calls, fetchImpl } = fakeFetch([]);
  const result = await resolveBarcodeFromProviders({
    barcode: "X00131RGZ5",
    barcodeType: "code128",
    config: config(),
    fetchImpl,
    logger: silentLogger,
  });
  assert.equal(result.status, "not_found");
  assert.ok(calls.every((call) => !call.url.includes("openfoodfacts")));
  assert.doesNotMatch(JSON.stringify(result), /ean-token|go-upc-key/);
});

test("image lookups only use providers that supply pictures", async () => {
  const { calls, fetchImpl } = fakeFetch([]);
  await resolveBarcodeFromProviders({
    barcode: BARCODE,
    barcodeType: "ean13",
    config: config(),
    fetchImpl,
    purpose: "image",
    logger: silentLogger,
  });
  assert.ok(calls.length > 0);
  assert.ok(calls.every((call) => /go-upc\.com|healthcare-api\.com/.test(call.url)));
});
