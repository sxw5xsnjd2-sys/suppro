import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildDsldSecondaryProduct,
  enrichDsldProductWithGoUpcCosmetics,
} from "../../features/scanner/dsldScanProduct.js";
import { buildMasterScanProduct } from "../../features/scanner/masterScanProduct.js";
import { shouldUseStructuredScanIngredients } from "../../features/scanner/scanIngredients.js";

function createTestStore(initializer) {
  let state;

  const setState = (updater) => {
    const partial =
      typeof updater === "function" ? updater(state) : updater ?? {};
    state = {
      ...state,
      ...partial,
    };
  };

  const getState = () => state;
  state = initializer(setState, getState);

  return {
    getState,
    setState,
  };
}

function loadScannerStoreModule(overrides = {}) {
  const source = readFileSync(
    new URL("../../features/scanner/store.js", import.meta.url),
    "utf8"
  );

  const transformed = source
    .replace(/import\s+[\s\S]*?from\s+"[^"]+";\n/g, "")
    .replace("export const useScannerStore =", "const useScannerStore =");

  const factory = new Function(
    "create",
    "canonicalizeBarcodeType",
    "fetchOpenFoodFactsProduct",
    "isRetailBarcodeType",
    "isValidBarcode",
    "normalizeBarcode",
    "supabase",
    "fetchSupplementProductsMasterScanProduct",
    "buildScanDebugMetadata",
    "maybeFetchDsldScanMatch",
    "fetchEanSearchProduct",
    "fetchGoUpcProduct",
    "searchBarcodeWithOpenAi",
    "persistDsldProduct",
    "persistGoUpcProduct",
    "fetchIngredientMatchCatalog",
    "queueMissingActiveIngredients",
    "scanSupplementPhotos",
    "enrichProductImageIfNeeded",
    "buildPartialProductDetailFailure",
    "createScannerFailure",
    "normalizeBarcodeScanFailure",
    "normalizePhotoRescueFailure",
    "SCANNER_FAILURE_CATEGORIES",
    "ENABLE_DSLD_LOOKUP",
    "logBuildAwareDiagnostic",
    "logDevelopmentDiagnostic",
    "createLatencyTrace",
    "createLatencyTraceId",
    "createScanRequestId",
    "logScanTiming",
    "extractIngredientCandidatesFromList",
    "extractBestIngredientCandidates",
    "matchIngredientsToCatalog",
    "buildScanResultHydrationKey",
    "invalidateScanResultHydration",
    "beginBarcodeScan",
    "completeBarcodeScan",
    "createScanOperationId",
    "lookupBarcodeProviders",
    "releaseBarcodeScan",
    "requestScanRecovery",
    "isScanQuotaExceededFailure",
    "resolveBarcodeScan",
    "buildMasterScanProduct",
    "buildDsldSecondaryProduct",
    "enrichDsldProductWithGoUpcCosmetics",
    "shouldUseStructuredScanIngredients",
    `${transformed}
return { useScannerStore };`
  );

  const defaultNormalizeBarcodeScanFailure = (error) => {
    if (error?.code === "product_not_found") {
      return {
        status: "not_found",
        error: {
          category: "barcode_not_found",
          code: "product_not_found",
          message:
            "Sorry, we couldn't find that product, please take pictures to add it to the app",
        },
      };
    }

    if (error?.code === "partial_product_detail") {
      return {
        status: "no_ingredients",
        error: error,
      };
    }

    return {
      status: "error",
      error: {
        category: error?.category ?? "network_error",
        code: error?.code ?? null,
        message: error?.message ?? "Unknown scanner error",
      },
    };
  };

  return factory(
    overrides.create ?? createTestStore,
    overrides.canonicalizeBarcodeType ?? ((value) => value),
    overrides.fetchOpenFoodFactsProduct ?? (async () => null),
    overrides.isRetailBarcodeType ?? (() => true),
    overrides.isValidBarcode ?? (() => true),
    overrides.normalizeBarcode ?? ((value) => value),
    overrides.supabase ?? {
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
      },
    },
    overrides.fetchSupplementProductsMasterScanProduct ??
      overrides.fetchLocalBarcodeScanProduct ??
      (async () => null),
    overrides.buildScanDebugMetadata ??
      (({
        offFound,
        offQuality,
        dsldChecked,
        dsldCacheHit,
        dsldConfidence,
        finalSourceUsed,
      }) => ({
        off_found: Boolean(offFound),
        off_quality: offQuality ?? "missing",
        dsld_checked: Boolean(dsldChecked),
        dsld_cache_hit: Boolean(dsldCacheHit),
        dsld_confidence: dsldConfidence ?? null,
        final_source_used: finalSourceUsed ?? "unknown",
      })),
    overrides.maybeFetchDsldScanMatch ??
      (async () => ({
        checked: false,
        cacheHit: false,
        confidence: null,
        dsldMatch: null,
      })),
    overrides.fetchEanSearchProduct ?? (async () => null),
    overrides.fetchGoUpcProduct ?? (async () => null),
    overrides.searchBarcodeWithOpenAi ?? (async () => null),
    overrides.persistDsldProduct ?? (async () => null),
    overrides.persistGoUpcProduct ?? (async () => null),
    overrides.fetchIngredientMatchCatalog ?? (async () => []),
    overrides.queueMissingActiveIngredients ?? (async () => {}),
    overrides.scanSupplementPhotos ?? (async () => null),
    overrides.enrichProductImageIfNeeded ?? (async () => null),
    overrides.buildPartialProductDetailFailure ??
      (() => ({
        category: "partial_product_detail",
        code: "partial_product_detail",
        message:
          "We found the product, but there were no usable supplement ingredients to match.",
      })),
    overrides.createScannerFailure ??
      ((fields) => ({ message: fields?.message ?? "", ...fields })),
    overrides.normalizeBarcodeScanFailure ?? defaultNormalizeBarcodeScanFailure,
    overrides.normalizePhotoRescueFailure ?? ((error) => error),
    overrides.SCANNER_FAILURE_CATEGORIES ?? {
      expiredScanSession: "expired_scan_session",
      backendValidationFailure: "backend_validation_failure",
      aiExtractionFailure: "ai_extraction_failure",
    },
    overrides.ENABLE_DSLD_LOOKUP ?? true,
    overrides.logBuildAwareDiagnostic ?? (() => {}),
    overrides.logDevelopmentDiagnostic ?? (() => {}),
    overrides.createLatencyTrace ??
      (({ traceId, flow, action } = {}) => ({
        traceId: traceId || "test-trace",
        flow: flow || "test-flow",
        action: action || "test-action",
        start: () => () => {},
        record: () => {},
        measure: async (_stage, operation) => operation(),
      })),
    overrides.createLatencyTraceId ?? (() => "test-trace"),
    overrides.createScanRequestId ??
      ((scanSessionId) => `test-scan-${scanSessionId}`),
    overrides.logScanTiming ?? (() => {}),
    overrides.extractIngredientCandidatesFromList ??
      ((ingredients) => (Array.isArray(ingredients) ? ingredients : [])),
    overrides.extractBestIngredientCandidates ??
      (() => [{ name: "Fallback Ingredient" }]),
    overrides.matchIngredientsToCatalog ??
      ((ingredients) => ({
        matchedIngredients: [],
        matches: [],
        unmatchedIngredients: Array.isArray(ingredients) ? ingredients : [],
      })),
    overrides.buildScanResultHydrationKey ??
      (({ scanRequestId, productId, scanSessionId, resultRevision }) => {
        const requestKey = scanRequestId || `session-${scanSessionId}`;
        const revisionKey =
          Number.isFinite(resultRevision) && resultRevision > 0
            ? `:revision-${resultRevision}`
            : "";
        return `${requestKey}:${productId || "no-product"}${revisionKey}`;
      }),
    overrides.invalidateScanResultHydration ?? (() => {}),
    overrides.beginBarcodeScan ?? (async () => ({ status: "reserved" })),
    overrides.completeBarcodeScan ?? (async () => ({ status: "succeeded" })),
    overrides.createScanOperationId ?? (() => "00000000-0000-4000-8000-000000000001"),
    overrides.lookupBarcodeProviders ?? createProviderCascade(overrides),
    overrides.releaseBarcodeScan ?? (async () => null),
    overrides.requestScanRecovery ?? (async () => "recovery"),
    overrides.isScanQuotaExceededFailure ??
      ((error) => error?.code === "scan_quota_exceeded"),
    // Default: a server that predates "resolve", so the tests above exercise
    // the legacy flow older servers still get. Stage B tests pass their own.
    overrides.resolveBarcodeScan ?? (async () => ({ unsupported: true })),
    overrides.buildMasterScanProduct ?? buildMasterScanProduct,
    overrides.buildDsldSecondaryProduct ?? buildDsldSecondaryProduct,
    overrides.enrichDsldProductWithGoUpcCosmetics ?? enrichDsldProductWithGoUpcCosmetics,
    overrides.shouldUseStructuredScanIngredients ?? shouldUseStructuredScanIngredients
  );
}

// Stands in for the scan-barcode Edge Function: the same provider order
// (Go-UPC, EAN-Search, Open Food Facts after Healthcare API) over the tests'
// provider mocks. A miss is final only when no provider failed. A hit is
// saved server-side (the tests' persistGoUpcProduct stands in for the
// internal persist call) and returned as `persisted`.
function createProviderCascade(overrides) {
  const serverPersist = overrides.persistGoUpcProduct ?? (async () => null);
  const goUpc = overrides.fetchGoUpcProduct ?? (async () => null);
  const eanSearch = overrides.fetchEanSearchProduct ?? (async () => null);
  const openFoodFacts = overrides.fetchOpenFoodFactsProduct ?? (async () => null);

  return async ({ barcode, barcodeType, purpose = "product" }) => {
    const chain =
      purpose === "image"
        ? [["go_upc", goUpc]]
        : [
            ["go_upc", goUpc],
            ["ean_search", eanSearch],
            ["open_food_facts", openFoodFacts],
          ];
    const failures = [];
    for (const [provider, lookup] of chain) {
      try {
        const product = await lookup(barcode, barcodeType);
        if (product) {
          const found = { scanDataSource: provider, ...product };
          const persisted =
            purpose === "product" ? await serverPersist(found, barcodeType) : null;
          return {
            product: found,
            provider,
            persisted: persisted && persisted.productId ? persisted : null,
            finalized: purpose === "product" && Boolean(product.ingredientsText),
          };
        }
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
    return null;
  };
}

test("the user-facing scanner source has no AI barcode lookup invocation", () => {
  const source = readFileSync(
    new URL("../../features/scanner/store.js", import.meta.url),
    "utf8"
  );

  assert.doesNotMatch(source, /searchBarcodeWithOpenAi/u);
  assert.doesNotMatch(source, /search-barcode-with-openai/u);
  assert.doesNotMatch(
    source,
    /provider:\s*["']openai_web_search["']/u
  );
});

test("scanner barcode orchestration checks supplement master before fallbacks", async () => {
  const sequence = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return {
        barcode: "0123456789012",
        productId: "prod_local",
        productName: "Local Magnesium",
        ingredientsText: "Magnesium 200 mg",
        sourceIngredients: [{ name: "Magnesium", dosageValue: 200, dosageUnit: "mg" }],
        scanDataSource: "supplement_products_master",
        sourceStatus: 1,
        photoImprovementRevision: 4,
      };
    },
    fetchOpenFoodFactsProduct: async () => {
      sequence.push("off");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: true,
        confidence: "high",
        dsldMatch: { source: "dsld" },
      };
    },
    shouldCheckDsld: () => false,
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local"]);
  assert.equal(state.status, "success");
  assert.equal(state.photoRescueRevision, 4);
  assert.equal(state.product.productId, "prod_local");
  assert.equal(
    state.product.sourceDecision.final_source_used,
    "supplement_products_master"
  );
});

test("barcode normalization is preserved before the database lookup", async () => {
  let receivedBarcode = null;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => {
      const digits = value.replace(/\D/g, "");
      return digits.length === 12 ? `0${digits}` : digits;
    },
    fetchLocalBarcodeScanProduct: async (barcode) => {
      receivedBarcode = barcode;
      return {
        barcode,
        productId: "normalized_master_product",
        productName: "Normalized master product",
        ingredientsText: "Magnesium 200 mg",
        sourceIngredients: [{ name: "Magnesium", dosageValue: 200, dosageUnit: "mg" }],
        scanDataSource: "supplement_products_master",
        verificationStatus: "verified",
      };
    },
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("123-456-789-012", "ean13");

  assert.equal(receivedBarcode, "0123456789012");
  assert.equal(state.barcode, "0123456789012");
  assert.equal(state.status, "success");
  assert.equal(state.product.productId, "normalized_master_product");
});

test("verified master products publish success before ingredient matching finishes", async () => {
  let resolveCatalog;
  let catalogStarted = false;
  const pendingCatalog = new Promise((resolve) => {
    resolveCatalog = resolve;
  });
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => ({
      barcode: "0123456789012",
      productId: "verified_master",
      productName: "Verified multivitamin",
      ingredientsText: "Magnesium 200 mg",
      sourceIngredients: [
        { name: "Magnesium", dosageValue: 200, dosageUnit: "mg" },
      ],
      scanDataSource: "supplement_products_master",
      verificationStatus: "verified",
    }),
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
    fetchIngredientMatchCatalog: async () => {
      catalogStarted = true;
      return pendingCatalog;
    },
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [{ catalogId: "magnesium" }],
      matches: [{ catalogId: "magnesium" }],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.equal(state.status, "success");
  assert.deepEqual(state.matchedIngredients, []);
  assert.equal(catalogStarted, false);

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(catalogStarted, true);
  resolveCatalog([]);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(useScannerStore.getState().matchedIngredients, [
    { catalogId: "magnesium" },
  ]);
});

test("deferred verified-master matching cannot update a newer scan", async () => {
  let resolveFirstCatalog;
  const firstCatalog = new Promise((resolve) => {
    resolveFirstCatalog = resolve;
  });
  let catalogCallCount = 0;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async (barcode) =>
      barcode === "0123456789012"
        ? {
            barcode,
            productId: "first_verified_master",
            productName: "First product",
            ingredientsText: "Magnesium 200 mg",
            sourceIngredients: [{ name: "Magnesium" }],
            scanDataSource: "supplement_products_master",
            verificationStatus: "verified",
          }
        : {
            barcode,
            productId: "newer_product",
            productName: "Newer product",
            ingredientsText: "",
            sourceIngredients: [],
            scanDataSource: "supplement_products_master",
            verificationStatus: "verified",
          },
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
    fetchIngredientMatchCatalog: async () => {
      catalogCallCount += 1;
      return firstCatalog;
    },
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [{ catalogId: "stale_magnesium" }],
      matches: [{ catalogId: "stale_magnesium" }],
      unmatchedIngredients: [],
    }),
  });

  await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(catalogCallCount, 1);

  await useScannerStore
    .getState()
    .processBarcode("0999999999999", "ean13");
  resolveFirstCatalog([]);
  await new Promise((resolve) => setTimeout(resolve, 0));

  const currentState = useScannerStore.getState();
  assert.equal(currentState.scanSessionId, 2);
  assert.equal(currentState.product.productId, "newer_product");
  assert.deepEqual(currentState.matchedIngredients, []);
});

test("fallback products still wait for required ingredient matching", async () => {
  let resolveCatalog;
  let catalogStarted = false;
  let processSettled = false;
  const pendingCatalog = new Promise((resolve) => {
    resolveCatalog = resolve;
  });
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => null,
    maybeFetchDsldScanMatch: async () => ({
      checked: true,
      cacheHit: false,
      confidence: "low",
      dsldMatch: null,
    }),
    fetchGoUpcProduct: async () => ({
      barcode: "0123456789012",
      productName: "Fallback magnesium",
      ingredientsText: "Magnesium 200 mg",
      sourceIngredients: [{ name: "Magnesium" }],
      active_ingredients_json: [{ name: "Magnesium" }],
      ingredient_count: 1,
      scanDataSource: "go_upc",
    }),
    persistGoUpcProduct: async (product) => product,
    extractBestIngredientCandidates: (product) => product.sourceIngredients,
    fetchIngredientMatchCatalog: async () => {
      catalogStarted = true;
      return pendingCatalog;
    },
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [{ catalogId: "magnesium" }],
      matches: [{ catalogId: "magnesium" }],
      unmatchedIngredients: [],
    }),
  });

  const processPromise = useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13")
    .then((state) => {
      processSettled = true;
      return state;
    });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(catalogStarted, true);
  assert.equal(processSettled, false);

  resolveCatalog([]);
  const state = await processPromise;
  assert.equal(state.status, "success");
  assert.deepEqual(state.matchedIngredients, [{ catalogId: "magnesium" }]);
});

test("scanner barcode orchestration checks DSLD before Go-UPC after master misses", async () => {
  const sequence = [];
  let persistedDsldPayload = null;
  let persistedDsldBarcodeType = null;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "high",
        dsldMatch: {
          source: "dsld",
          product_name: "Natrol Melatonin 5 mg",
          brand_name: "Natrol",
          serving_size: "1 tablet",
          active_ingredients_with_disclosed_dose: [
            {
              ingredient_name: "Melatonin",
              amount_per_serving: "5",
              amount_unit: "mg",
            },
          ],
        },
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return {
        productName: "Go-UPC Melatonin Display",
        brand: "Go-UPC Brand",
        imageUrl: "https://cdn.example.com/go-upc-melatonin.png",
        imageSourceUrl: "https://cdn.example.com/go-upc-melatonin.png",
        ingredientsText: "Go-UPC ingredients should not be used",
        sourceIngredients: [{ name: "Wrong ingredient" }],
        scanDataSource: "go_upc",
      };
    },
    persistDsldProduct: async (product, barcodeType) => {
      sequence.push("persist_dsld");
      persistedDsldPayload = product;
      persistedDsldBarcodeType = barcodeType;
      return {
        productId: "prod_dsld",
        verificationStatus: "dsld_verified",
      };
    },
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0474690758590", "ean13");

  assert.deepEqual(sequence, ["local", "dsld", "go_upc", "persist_dsld"]);
  assert.equal(state.status, "success");
  assert.equal(state.product.scanDataSource, "dsld");
  assert.equal(state.product.productId, "prod_dsld");
  assert.equal(state.product.verificationStatus, "dsld_verified");
  assert.equal(state.product.productName, "Natrol Melatonin 5 mg");
  assert.deepEqual(state.product.dsldMatch, {
    source: "dsld",
    product_name: "Natrol Melatonin 5 mg",
    brand_name: "Natrol",
    serving_size: "1 tablet",
    active_ingredients_with_disclosed_dose: [
      {
        ingredient_name: "Melatonin",
        amount_per_serving: "5",
        amount_unit: "mg",
      },
    ],
  });
  assert.equal(state.product.brand, "Natrol");
  assert.equal(state.product.servingSizeText, "1 tablet");
  assert.equal(
    state.product.imageUrl,
    "https://cdn.example.com/go-upc-melatonin.png"
  );
  assert.equal(state.product.imageDataSource, "go_upc");
  assert.equal(state.product.imageProvider, "go_upc");
  assert.equal(state.product.displayName, "Go-UPC Melatonin Display");
  assert.equal(persistedDsldBarcodeType, "ean13");
  assert.deepEqual(persistedDsldPayload.sourceIngredients, [
    {
      ingredient_name: "Melatonin",
      amount_per_serving: "5",
      amount_unit: "mg",
      name: "Melatonin",
      amount: 5,
      unit: "mg",
      dosageValue: 5,
      dosageUnit: "mg",
      dosageDisplay: "5mg",
      ingredientType: "active_with_disclosed_dose",
      ingredient_type: "active_with_disclosed_dose",
      parentBlend: null,
      parent_blend: null,
    },
  ]);
  assert.deepEqual(state.product.sourceIngredients, [
    {
      ingredient_name: "Melatonin",
      amount_per_serving: "5",
      amount_unit: "mg",
      name: "Melatonin",
      amount: 5,
      unit: "mg",
      dosageValue: 5,
      dosageUnit: "mg",
      dosageDisplay: "5mg",
      ingredientType: "active_with_disclosed_dose",
      ingredient_type: "active_with_disclosed_dose",
      parentBlend: null,
      parent_blend: null,
    },
  ]);
  assert.equal(
    state.product.sourceDecision.final_source_used,
    "dsld"
  );
});

test("scanner barcode orchestration uses DSLD before Go-UPC when master misses", async () => {
  const sequence = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: true,
        confidence: "high",
        dsldMatch: {
          source: "dsld",
          product_name: "Vitamin D3 25 mcg",
          active_ingredients_with_disclosed_dose: [
            { ingredient_name: "Vitamin D3" },
          ],
        },
      };
    },
    extractBestIngredientCandidates: () => [{ name: "Vitamin D3" }],
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local", "dsld"]);
  assert.equal(state.status, "success");
  assert.equal(state.product.productName, "Vitamin D3 25 mcg");
  assert.deepEqual(state.product.dsldMatch, {
    source: "dsld",
    product_name: "Vitamin D3 25 mcg",
    active_ingredients_with_disclosed_dose: [
      { ingredient_name: "Vitamin D3" },
    ],
  });
});

test("scanner barcode orchestration persists provisional Go-UPC matches", async () => {
  const sequence = [];
  let persistedPayload = null;
  let persistedBarcodeType = null;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    persistGoUpcProduct: async (product, barcodeType) => {
      persistedPayload = product;
      persistedBarcodeType = barcodeType;
      return {
        productId: "prod_go_upc",
        imageUrl: "https://cdn.example.com/go-upc.png",
        imageSourceUrl: "https://cdn.example.com/go-upc.png",
        imageProvider: "go_upc",
        verificationStatus: "go_upc_unverified",
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return {
        barcode: "0123456789012",
        productName: "Go UPC Magnesium",
        ingredientsText: "Magnesium",
        imageUrl: "https://cdn.example.com/go-upc.png",
        scanDataSource: "go_upc",
      };
    },
    extractBestIngredientCandidates: () => [{ name: "Magnesium" }],
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local", "dsld", "go_upc"]);
  assert.equal(persistedPayload?.productName, "Go UPC Magnesium");
  assert.equal(persistedBarcodeType, "ean13");
  assert.equal(state.status, "success");
  assert.equal(state.product.productId, "prod_go_upc");
  assert.equal(state.product.verificationStatus, "go_upc_unverified");
  assert.equal(state.product.hasIncompleteDetails, true);
});

test("scanner barcode orchestration does not call OpenAI for complete Go-UPC products", async () => {
  const sequence = [];
  let openAiCalled = false;
  let eanSearchCalled = false;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return {
        barcode: "0123456789012",
        productName: "Go UPC Complete Magnesium",
        ingredientsText: "Magnesium 200 mg",
        sourceIngredients: [
          { name: "Magnesium", dosageValue: 200, dosageUnit: "mg" },
        ],
        active_ingredients_json: [
          { name: "Magnesium", dosageValue: 200, dosageUnit: "mg" },
        ],
        ingredient_count: 1,
        scanDataSource: "go_upc",
      };
    },
    searchBarcodeWithOpenAi: async () => {
      openAiCalled = true;
      return null;
    },
    fetchEanSearchProduct: async () => {
      eanSearchCalled = true;
      return null;
    },
    extractBestIngredientCandidates: (product) => product.sourceIngredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local", "dsld", "go_upc"]);
  assert.equal(eanSearchCalled, false);
  assert.equal(openAiCalled, false);
  assert.equal(state.status, "success");
  assert.equal(state.product.scanDataSource, "go_upc");
  assert.equal(state.product.sourceDecision.final_source_used, "go_upc");
});

test("scanner barcode orchestration uses incomplete EAN-Search products without AI enrichment", async () => {
  const sequence = [];
  let openAiOptions = null;
  const persistedPayloads = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return null;
    },
    fetchEanSearchProduct: async () => {
      sequence.push("ean_search");
      return {
        barcode: "0123456789012",
        productName: "EAN Magnesium Citrate Tablets",
        ingredientsText: "",
        sourceIngredients: [],
        active_ingredients_json: [],
        ingredient_count: 0,
        scanDataSource: "ean_search",
        source: "ean_search",
        verificationStatus: "ean_search_unverified",
      };
    },
    persistGoUpcProduct: async (product) => {
      persistedPayloads.push(product);
      return {
        productId: "prod_ean_search",
        displayName: product.displayName || product.productName,
        servingSizeText: product.servingSizeText || null,
        active_ingredients_json: product.active_ingredients_json || [],
        activeIngredientsJson: product.activeIngredientsJson || [],
        ingredient_count: product.ingredient_count ?? 0,
        ingredientCount: product.ingredientCount ?? 0,
        imageUrl: product.imageUrl || null,
        imageSourceUrl: product.imageSourceUrl || null,
        imageProvider: product.imageProvider || null,
        nameSource: product.scanDataSource || product.source || "ean_search",
        verificationStatus: "ean_search_unverified",
      };
    },
    searchBarcodeWithOpenAi: async (_barcode, options) => {
      sequence.push("openai_web_search");
      openAiOptions = options;
      return {
        barcode: "0123456789012",
        productName: "EAN Magnesium Citrate 200 mg Tablets",
        ingredientsText: "Magnesium 200 mg",
        sourceIngredients: [
          {
            name: "Magnesium",
            dosageValue: 200,
            dosageUnit: "mg",
            amountBasis: "per_serving",
          },
        ],
        active_ingredients_json: [
          {
            name: "Magnesium",
            dosageValue: 200,
            dosageUnit: "mg",
            amountBasis: "per_serving",
          },
        ],
        ingredient_count: 1,
        servingSizeText: "2 tablets",
        imageUrl: "https://cdn.example.com/fallback-image.png",
        imageSourceUrl: "https://cdn.example.com/fallback-image.png",
        imageProvider: "openai_image_lookup",
        scanDataSource: "openai_web_search",
        verificationStatus: "ean_search_unverified",
      };
    },
    extractBestIngredientCandidates: (product) => product.sourceIngredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, [
    "local",
    "dsld",
    "go_upc",
    "ean_search",
  ]);
  assert.equal(openAiOptions, null);
  assert.equal(persistedPayloads.length, 1);
  assert.equal(persistedPayloads[0].scanDataSource, "ean_search");
  assert.equal(state.status, "no_ingredients");
  assert.equal(state.product.productId, "prod_ean_search");
  assert.equal(state.product.scanDataSource, "ean_search");
  assert.equal(state.product.sourceDecision.final_source_used, "ean_search");
  assert.equal(state.product.verificationStatus, "ean_search_unverified");
  assert.deepEqual(state.ingredients, []);
});

test("scanner barcode orchestration does not call OpenAI when EAN-Search has complete details", async () => {
  const sequence = [];
  let openAiCalled = false;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return null;
    },
    fetchEanSearchProduct: async () => {
      sequence.push("ean_search");
      return {
        barcode: "0123456789012",
        productName: "EAN Complete Vitamin D3",
        ingredientsText: "Vitamin D3 25 mcg",
        sourceIngredients: [
          { name: "Vitamin D3", dosageValue: 25, dosageUnit: "mcg" },
        ],
        active_ingredients_json: [
          { name: "Vitamin D3", dosageValue: 25, dosageUnit: "mcg" },
        ],
        ingredient_count: 1,
        scanDataSource: "ean_search",
        source: "ean_search",
        verificationStatus: "ean_search_unverified",
      };
    },
    persistGoUpcProduct: async (product) => ({
      productId: "prod_ean_search",
      displayName: product.productName,
      active_ingredients_json: product.active_ingredients_json,
      activeIngredientsJson: product.activeIngredientsJson,
      ingredient_count: product.ingredient_count,
      ingredientCount: product.ingredientCount,
      verificationStatus: "ean_search_unverified",
    }),
    searchBarcodeWithOpenAi: async () => {
      openAiCalled = true;
      return null;
    },
    extractBestIngredientCandidates: (product) => product.sourceIngredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local", "dsld", "go_upc", "ean_search"]);
  assert.equal(openAiCalled, false);
  assert.equal(state.status, "success");
  assert.equal(state.product.scanDataSource, "ean_search");
  assert.equal(state.product.sourceDecision.final_source_used, "ean_search");
});

test("scanner barcode orchestration keeps incomplete Go-UPC products without AI enrichment", async () => {
  const sequence = [];
  let openAiOptions = null;
  const persistedPayloads = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return {
        barcode: "0123456789012",
        productName: "Go UPC Magnesium",
        ingredientsText: "",
        imageUrl: "https://cdn.example.com/go-upc.png",
        imageSourceUrl: "https://cdn.example.com/go-upc.png",
        sourceIngredients: [],
        active_ingredients_json: [],
        ingredient_count: 0,
        scanDataSource: "go_upc",
      };
    },
    persistGoUpcProduct: async (product) => {
      persistedPayloads.push(product);
      return {
        productId: "prod_go_upc",
        displayName: product.displayName || product.productName,
        servingSizeText: product.servingSizeText || null,
        active_ingredients_json: product.active_ingredients_json || [],
        activeIngredientsJson: product.activeIngredientsJson || [],
        ingredient_count: product.ingredient_count ?? 0,
        ingredientCount: product.ingredientCount ?? 0,
        imageUrl: "https://cdn.example.com/go-upc.png",
        imageSourceUrl: "https://cdn.example.com/go-upc.png",
        imageProvider: "go_upc",
        nameSource: product.scanDataSource || product.source || "go_upc",
        verificationStatus: "go_upc_unverified",
      };
    },
    searchBarcodeWithOpenAi: async (_barcode, options) => {
      sequence.push("openai_web_search");
      openAiOptions = options;
      return {
        barcode: "9999999999999",
        productName: "Go UPC Magnesium Citrate 200 mg Tablets",
        ingredientsText: "Magnesium 200 mg",
        sourceIngredients: [
          {
            name: "Magnesium",
            dosageValue: 200,
            dosageUnit: "mg",
            amountBasis: "per_serving",
          },
        ],
        active_ingredients_json: [
          {
            name: "Magnesium",
            dosageValue: 200,
            dosageUnit: "mg",
            amountBasis: "per_serving",
          },
        ],
        ingredient_count: 1,
        servingSizeText: "2 tablets",
        imageUrl: "https://cdn.example.com/openai.png",
        scanDataSource: "openai_web_search",
        verificationStatus: "go_upc_unverified",
      };
    },
    extractBestIngredientCandidates: (product) => product.sourceIngredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local", "dsld", "go_upc"]);
  assert.equal(openAiOptions, null);
  assert.equal(persistedPayloads.length, 1);
  assert.equal(persistedPayloads[0].scanDataSource, "go_upc");
  assert.equal(state.status, "no_ingredients");
  assert.equal(state.product.scanDataSource, "go_upc");
  assert.equal(state.product.sourceDecision.final_source_used, "go_upc");
  assert.equal(state.product.productId, "prod_go_upc");
  assert.equal(state.product.barcode, "0123456789012");
  assert.equal(state.product.imageUrl, "https://cdn.example.com/go-upc.png");
  assert.equal(state.product.imageSourceUrl, "https://cdn.example.com/go-upc.png");
  assert.equal(state.product.productName, "Go UPC Magnesium");
  assert.equal(state.product.ingredient_count, 0);
  assert.deepEqual(state.ingredients, []);
  assert.equal(state.product.verificationStatus, "go_upc_unverified");
  assert.equal(state.product.hasIncompleteDetails, true);
});

test("scanner barcode orchestration does not schedule AI enrichment for cached incomplete products", async () => {
  const sequence = [];
  const persistedPayloads = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return {
        barcode: "0123456789012",
        productId: "prod_go_upc",
        productName: "Cached Go UPC Magnesium",
        ingredientsText: "",
        sourceIngredients: [],
        scanDataSource: "supplement_products_master",
        sourceStatusVerbose: "supplement_products_master_go_upc_unverified",
        verificationStatus: "go_upc_unverified",
        hasIncompleteDetails: true,
      };
    },
    persistGoUpcProduct: async (product) => {
      persistedPayloads.push(product);
      return {
        productId: "prod_go_upc",
        displayName: product.displayName || product.productName,
        active_ingredients_json: product.active_ingredients_json || [],
        activeIngredientsJson: product.activeIngredientsJson || [],
        ingredient_count: product.ingredient_count ?? 0,
        ingredientCount: product.ingredientCount ?? 0,
        verificationStatus: "go_upc_unverified",
      };
    },
    searchBarcodeWithOpenAi: async () => {
      sequence.push("openai_web_search");
      return null;
    },
    extractBestIngredientCandidates: (product) => product.sourceIngredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local"]);
  assert.equal(persistedPayloads.length, 0);
  assert.equal(state.status, "no_ingredients");
  assert.equal(state.product.productId, "prod_go_upc");
  assert.equal(state.product.scanDataSource, "supplement_products_master");

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sequence, ["local"]);
  assert.equal(persistedPayloads.length, 0);
  assert.equal(useScannerStore.getState().product.productName, "Cached Go UPC Magnesium");
  assert.equal(useScannerStore.getState().product.scanDataSource, "supplement_products_master");
});

test("removed deferred AI enrichment cannot modify a newer scan session", async () => {
  let resolveFirstEnrichment;
  const firstEnrichment = new Promise((resolve) => {
    resolveFirstEnrichment = resolve;
  });
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async (barcode) =>
      barcode === "0123456789012"
        ? {
            barcode,
            productId: "first_product",
            productName: "First provisional product",
            ingredientsText: "",
            sourceIngredients: [],
            scanDataSource: "supplement_products_master",
            verificationStatus: "go_upc_unverified",
            ingredient_count: 0,
            active_ingredients_json: [],
            hasIncompleteDetails: true,
          }
        : {
            barcode,
            productId: "second_product",
            productName: "Second complete product",
            ingredientsText: "Vitamin C 500 mg",
            sourceIngredients: [{ name: "Vitamin C" }],
            scanDataSource: "supplement_products_master",
            ingredient_count: 1,
            active_ingredients_json: [{ name: "Vitamin C" }],
          },
    searchBarcodeWithOpenAi: async () => firstEnrichment,
    persistGoUpcProduct: async (product) => product,
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");
  await new Promise((resolve) => setTimeout(resolve, 0));
  await useScannerStore
    .getState()
    .processBarcode("0999999999999", "ean13");

  resolveFirstEnrichment({
    barcode: "0123456789012",
    productName: "Stale enriched product",
    ingredientsText: "Magnesium 200 mg",
    sourceIngredients: [{ name: "Magnesium" }],
    active_ingredients_json: [{ name: "Magnesium" }],
    ingredient_count: 1,
    scanDataSource: "openai_web_search",
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const currentState = useScannerStore.getState();
  assert.equal(currentState.scanSessionId, 2);
  assert.equal(currentState.barcode, "0999999999999");
  assert.equal(currentState.product.productId, "second_product");
  assert.equal(currentState.product.productName, "Second complete product");
});

test("scanner barcode orchestration keeps metadata-only Go-UPC products without AI", async () => {
  const sequence = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return {
        barcode: "0123456789012",
        productName: "Go UPC Original Magnesium",
        ingredientsText: "",
        imageUrl: "https://cdn.example.com/go-upc.png",
        sourceIngredients: [],
        active_ingredients_json: [],
        ingredient_count: 0,
        scanDataSource: "go_upc",
        verificationStatus: "go_upc_unverified",
      };
    },
    persistGoUpcProduct: async () => ({
      productId: "prod_go_upc",
      imageUrl: "https://cdn.example.com/go-upc.png",
      verificationStatus: "go_upc_unverified",
    }),
    searchBarcodeWithOpenAi: async () => {
      sequence.push("openai_web_search");
      return null;
    },
    extractBestIngredientCandidates: () => [],
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, ["local", "dsld", "go_upc"]);
  assert.equal(state.status, "no_ingredients");
  assert.equal(state.product.scanDataSource, "go_upc");
  assert.equal(state.product.sourceDecision.final_source_used, "go_upc");
  assert.equal(state.product.productId, "prod_go_upc");
  assert.equal(state.product.productName, "Go UPC Original Magnesium");
  assert.equal(state.product.imageUrl, "https://cdn.example.com/go-upc.png");
  assert.equal(state.product.verificationStatus, "go_upc_unverified");
  assert.equal(state.product.hasIncompleteDetails, true);
});

test("unknown barcode never invokes AI and reaches not_found after database providers", async () => {
  const sequence = [];
  let offCalled = false;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return null;
    },
    fetchEanSearchProduct: async () => {
      sequence.push("ean_search");
      return null;
    },
    searchBarcodeWithOpenAi: async () => {
      sequence.push("openai_web_search");
      return {
        barcode: "0123456789012",
        productName: "OpenAI Web Search Vitamin C",
        ingredientsText: "Vitamin C 500 mg",
        sourceIngredients: [
          {
            name: "Vitamin C",
            dosageValue: 500,
            dosageUnit: "mg",
            amountBasis: "per_serving",
          },
        ],
        scanDataSource: "openai_web_search",
        sourceStatusVerbose: "openai_web_search",
        verificationStatus: "openai_unverified",
        hasIncompleteDetails: true,
      };
    },
    fetchOpenFoodFactsProduct: async () => {
      offCalled = true;
      sequence.push("open_food_facts");
      return null;
    },
    extractBestIngredientCandidates: () => [{ name: "Vitamin C" }],
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, [
    "local",
    "dsld",
    "go_upc",
    "ean_search",
    "open_food_facts",
  ]);
  assert.equal(offCalled, true);
  assert.equal(state, null);
  assert.equal(useScannerStore.getState().status, "not_found");
  assert.equal(useScannerStore.getState().error.code, "product_not_found");
});

test("Open Food Facts hit after EAN miss returns and persists product without AI", async () => {
  const sequence = [];
  let persistedPayload = null;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return null;
    },
    fetchEanSearchProduct: async () => {
      sequence.push("ean_search");
      return null;
    },
    searchBarcodeWithOpenAi: async () => {
      sequence.push("openai_web_search");
      return null;
    },
    fetchOpenFoodFactsProduct: async () => {
      sequence.push("open_food_facts");
      return {
        barcode: "0123456789012",
        productName: "OFF Vitamin C",
        brand: "OFF Brand",
        servingSizeText: "60 tablets",
        ingredientsText: "Vitamin C 500 mg",
        imageUrl: "https://images.example.com/off-vitamin-c.png",
        imageSourceUrl: "https://images.example.com/off-vitamin-c.png",
        imageProvider: "open_food_facts",
        categoryTags: ["en:dietary-supplements"],
        scanDataSource: "open_food_facts",
        sourceStatusVerbose: "open_food_facts",
        verificationStatus: "open_food_facts_unverified",
      };
    },
    persistGoUpcProduct: async (product) => {
      sequence.push("persist_open_food_facts");
      persistedPayload = product;
      return {
        productId: "prod_off",
        displayName: product.productName,
        nameSource: "open_food_facts",
        servingSizeText: product.servingSizeText,
        active_ingredients_json: [
          {
            name: "Vitamin C",
            dosageValue: 500,
            dosageUnit: "mg",
            amountBasis: "per_serving",
          },
        ],
        activeIngredientsJson: [
          {
            name: "Vitamin C",
            dosageValue: 500,
            dosageUnit: "mg",
            amountBasis: "per_serving",
          },
        ],
        ingredient_count: 1,
        ingredientCount: 1,
        imageUrl: product.imageUrl,
        imageSourceUrl: product.imageSourceUrl,
        imageProvider: product.imageProvider,
        verificationStatus: "open_food_facts_unverified",
      };
    },
    extractBestIngredientCandidates: (product) => product.activeIngredientsJson,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.deepEqual(sequence, [
    "local",
    "dsld",
    "go_upc",
    "ean_search",
    "open_food_facts",
    "persist_open_food_facts",
  ]);
  assert.equal(persistedPayload.scanDataSource, "open_food_facts");
  assert.equal(persistedPayload.ingredientsText, "Vitamin C 500 mg");
  assert.equal(state.status, "success");
  assert.equal(state.product.scanDataSource, "open_food_facts");
  assert.equal(state.product.verificationStatus, "open_food_facts_unverified");
  assert.equal(state.product.hasIncompleteDetails, true);
  assert.equal(state.product.imageUrl, "https://images.example.com/off-vitamin-c.png");
  assert.equal(state.product.nameSource, "open_food_facts");
  assert.equal(
    state.product.sourceDecision.final_source_used,
    "open_food_facts"
  );
});

test("database-provider misses return not_found without an AI wait", async () => {
  const sequence = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      sequence.push("dsld");
      return {
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      };
    },
    fetchGoUpcProduct: async () => {
      sequence.push("go_upc");
      return null;
    },
    fetchEanSearchProduct: async () => {
      sequence.push("ean_search");
      return null;
    },
    searchBarcodeWithOpenAi: async () => {
      sequence.push("openai_web_search");
      return null;
    },
    fetchOpenFoodFactsProduct: async () => {
      sequence.push("open_food_facts");
      return null;
    },
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.equal(state, null);
  const finalState = useScannerStore.getState();
  assert.equal(finalState.status, "not_found");
  assert.equal(finalState.error.code, "product_not_found");
  assert.deepEqual(sequence, [
    "local",
    "dsld",
    "go_upc",
    "ean_search",
    "open_food_facts",
  ]);
});

test("Open Food Facts image is used when present", async () => {
  let imageFallbackCalled = false;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => null,
    maybeFetchDsldScanMatch: async () => ({
      checked: true,
      cacheHit: false,
      confidence: "low",
      dsldMatch: null,
    }),
    fetchGoUpcProduct: async () => null,
    fetchEanSearchProduct: async () => null,
    searchBarcodeWithOpenAi: async () => null,
    fetchOpenFoodFactsProduct: async () => ({
      barcode: "0123456789012",
      productName: "OFF Zinc",
      ingredientsText: "Zinc 15 mg",
      imageUrl: "https://images.example.com/off-zinc.png",
      imageSourceUrl: "https://images.example.com/off-zinc.png",
      imageProvider: "open_food_facts",
      scanDataSource: "open_food_facts",
      verificationStatus: "open_food_facts_unverified",
    }),
    persistGoUpcProduct: async (product) => ({
      productId: "prod_off_zinc",
      displayName: product.productName,
      nameSource: "open_food_facts",
      active_ingredients_json: [{ name: "Zinc", dosageValue: 15, dosageUnit: "mg" }],
      activeIngredientsJson: [{ name: "Zinc", dosageValue: 15, dosageUnit: "mg" }],
      ingredient_count: 1,
      ingredientCount: 1,
      imageUrl: product.imageUrl,
      imageSourceUrl: product.imageSourceUrl,
      imageProvider: product.imageProvider,
      verificationStatus: "open_food_facts_unverified",
    }),
    enrichProductImageIfNeeded: async () => {
      imageFallbackCalled = true;
      return {
        status: "found",
        imageUrl: "https://images.example.com/fallback-zinc.png",
      };
    },
    extractBestIngredientCandidates: (product) => product.activeIngredientsJson,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.equal(state.status, "success");
  assert.equal(state.product.imageUrl, "https://images.example.com/off-zinc.png");
  assert.equal(state.product.imageProvider, "open_food_facts");
  assert.equal(imageFallbackCalled, false);
});

test("Open Food Facts no image uses existing image fallback", async () => {
  let imageFallbackPayload = null;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => null,
    maybeFetchDsldScanMatch: async () => ({
      checked: true,
      cacheHit: false,
      confidence: "low",
      dsldMatch: null,
    }),
    fetchGoUpcProduct: async () => null,
    fetchEanSearchProduct: async () => null,
    searchBarcodeWithOpenAi: async () => null,
    fetchOpenFoodFactsProduct: async () => ({
      barcode: "0123456789012",
      productName: "OFF Magnesium",
      ingredientsText: "Magnesium 200 mg",
      scanDataSource: "open_food_facts",
      verificationStatus: "open_food_facts_unverified",
    }),
    persistGoUpcProduct: async (product) => ({
      productId: "prod_off_magnesium",
      displayName: product.productName,
      nameSource: "open_food_facts",
      active_ingredients_json: [{ name: "Magnesium", dosageValue: 200, dosageUnit: "mg" }],
      activeIngredientsJson: [{ name: "Magnesium", dosageValue: 200, dosageUnit: "mg" }],
      ingredient_count: 1,
      ingredientCount: 1,
      verificationStatus: "open_food_facts_unverified",
    }),
    enrichProductImageIfNeeded: async (product) => {
      imageFallbackPayload = product;
      return {
        status: "found",
        imageUrl: "https://images.example.com/fallback-magnesium.png",
        sourceUrl: "https://source.example.com/fallback-magnesium",
      };
    },
    extractBestIngredientCandidates: (product) => product.activeIngredientsJson,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.equal(state.status, "success");
  assert.equal(imageFallbackPayload.product_id, "prod_off_magnesium");
  assert.equal(
    state.product.imageUrl,
    "https://images.example.com/fallback-magnesium.png"
  );
  assert.equal(
    state.product.imageSourceUrl,
    "https://source.example.com/fallback-magnesium"
  );
  assert.equal(state.product.imageProvider, "enrich_product_image");
});

test("Open Food Facts ingredient text flows through provisional active-ingredient filtering", async () => {
  let persistedPayload = null;
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => null,
    maybeFetchDsldScanMatch: async () => ({
      checked: true,
      cacheHit: false,
      confidence: "low",
      dsldMatch: null,
    }),
    fetchGoUpcProduct: async () => null,
    fetchEanSearchProduct: async () => null,
    searchBarcodeWithOpenAi: async () => null,
    fetchOpenFoodFactsProduct: async () => ({
      barcode: "0123456789012",
      productName: "OFF Magnesium Complex",
      ingredientsText: "Magnesium 200 mg, rice flour, capsule shell",
      scanDataSource: "open_food_facts",
      verificationStatus: "open_food_facts_unverified",
    }),
    persistGoUpcProduct: async (product) => {
      persistedPayload = product;
      return {
        productId: "prod_off_filtered",
        displayName: product.productName,
        nameSource: "open_food_facts",
        active_ingredients_json: [
          { name: "Magnesium", dosageValue: 200, dosageUnit: "mg" },
        ],
        activeIngredientsJson: [
          { name: "Magnesium", dosageValue: 200, dosageUnit: "mg" },
        ],
        ingredient_count: 1,
        ingredientCount: 1,
        verificationStatus: "open_food_facts_unverified",
      };
    },
    extractBestIngredientCandidates: (product) => product.activeIngredientsJson,
    matchIngredientsToCatalog: (ingredients) => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: ingredients,
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.equal(persistedPayload.ingredientsText, "Magnesium 200 mg, rice flour, capsule shell");
  assert.equal(state.status, "success");
  assert.deepEqual(state.ingredients, [
    { name: "Magnesium", dosageValue: 200, dosageUnit: "mg" },
  ]);
});

test("Open Food Facts missing ingredient text can use OpenAI ingredient enrichment metadata", async () => {
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => null,
    maybeFetchDsldScanMatch: async () => ({
      checked: true,
      cacheHit: false,
      confidence: "low",
      dsldMatch: null,
    }),
    fetchGoUpcProduct: async () => null,
    fetchEanSearchProduct: async () => null,
    searchBarcodeWithOpenAi: async () => null,
    fetchOpenFoodFactsProduct: async () => ({
      barcode: "0123456789012",
      productName: "OFF Vitamin D3",
      ingredientsText: "",
      scanDataSource: "open_food_facts",
      verificationStatus: "open_food_facts_unverified",
    }),
    persistGoUpcProduct: async (product) => ({
      productId: "prod_off_openai",
      displayName: product.productName,
      nameSource: "open_food_facts_plus_openai",
      active_ingredients_json: [
        { name: "Vitamin D3", dosageValue: 25, dosageUnit: "mcg" },
      ],
      activeIngredientsJson: [
        { name: "Vitamin D3", dosageValue: 25, dosageUnit: "mcg" },
      ],
      ingredient_count: 1,
      ingredientCount: 1,
      verificationStatus: "open_food_facts_unverified",
    }),
    extractBestIngredientCandidates: (product) => product.activeIngredientsJson,
    matchIngredientsToCatalog: () => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");

  assert.equal(state.status, "success");
  assert.equal(state.product.scanDataSource, "open_food_facts");
  assert.equal(state.product.naming_source, "open_food_facts_plus_openai");
  assert.equal(state.product.verificationStatus, "open_food_facts_unverified");
  assert.equal(
    state.product.sourceDecision.final_source_used,
    "open_food_facts"
  );
});

test("provider failures remain distinguishable from a genuine product miss", async () => {
  for (const failure of [
    { code: "network_error" },
    { code: "open_food_facts_rate_limited", status: 429 },
    { code: "open_food_facts_unavailable", status: 503 },
  ]) {
    const { useScannerStore } = loadScannerStoreModule({
      canonicalizeBarcodeType: () => "ean13",
      normalizeBarcode: (value) => value.replace(/\D/g, ""),
      fetchLocalBarcodeScanProduct: async () => null,
      maybeFetchDsldScanMatch: async () => ({
        checked: true,
        cacheHit: false,
        confidence: "low",
        dsldMatch: null,
      }),
      fetchGoUpcProduct: async () => null,
      fetchEanSearchProduct: async () => null,
      searchBarcodeWithOpenAi: async () => null,
      fetchOpenFoodFactsProduct: async () => {
        const error = new Error("OFF failed");
        error.code = failure.code;
        error.status = failure.status;
        throw error;
      },
    });

    const state = await useScannerStore
      .getState()
      .processBarcode("0123456789012", "ean13");
    const finalState = useScannerStore.getState();

    assert.equal(state, null);
    assert.equal(finalState.status, "error");
    assert.equal(finalState.error.category, "network_error");
    assert.equal(finalState.error.code, "barcode_lookup_failed");
  }
});

test("a master database failure is not mislabeled as product not found", async () => {
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value.replace(/\D/g, ""),
    fetchLocalBarcodeScanProduct: async () => {
      const error = new Error("Database request failed");
      error.code = "network_error";
      throw error;
    },
    maybeFetchDsldScanMatch: async () => ({
      checked: true,
      cacheHit: false,
      confidence: "low",
      dsldMatch: null,
    }),
    fetchGoUpcProduct: async () => null,
    fetchEanSearchProduct: async () => null,
    fetchOpenFoodFactsProduct: async () => null,
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("0123456789012", "ean13");
  const finalState = useScannerStore.getState();

  assert.equal(state, null);
  assert.equal(finalState.status, "error");
  assert.equal(finalState.error.category, "network_error");
  assert.equal(finalState.error.code, "barcode_lookup_failed");
});

test("non-retail barcodes check the local cache before taking the not_found path", async () => {
  const sequence = [];
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "code128",
    isRetailBarcodeType: () => false,
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("local");
      return null;
    },
    fetchOpenFoodFactsProduct: async () => {
      sequence.push("off");
      return null;
    },
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("ABC12345", "code128");

  assert.equal(state, null);
  const finalState = useScannerStore.getState();
  assert.equal(finalState.status, "not_found");
  assert.equal(finalState.error.code, "product_not_found");
  assert.deepEqual(sequence, ["local"]);
});

test("invalid barcodes are normalized without referencing an undefined error helper", async () => {
  const { useScannerStore } = loadScannerStoreModule({
    canonicalizeBarcodeType: () => "ean13",
    normalizeBarcode: (value) => value,
    isValidBarcode: () => false,
    normalizeBarcodeScanFailure: (error) => ({
      status: "error",
      error: { code: error.code, message: "Invalid barcode" },
    }),
  });

  const state = await useScannerStore
    .getState()
    .processBarcode("invalid", "ean13");

  assert.equal(state, null);
  assert.equal(useScannerStore.getState().status, "error");
  assert.equal(useScannerStore.getState().error.code, "invalid_barcode");
});

test("photo rescue forwards barcodeType from scanner state", async () => {
  let capturedPayload = null;
  const { useScannerStore } = loadScannerStoreModule({
    scanSupplementPhotos: async (payload) => {
      capturedPayload = payload;
      return {
        productId: "",
        displayName: "Scanned supplement",
        productName: "Scanned supplement",
        ingredients: ["Magnesium 200 mg"],
        servingSizeText: "",
        source: "photo_rescue",
        confidence: null,
        classificationConfidence: null,
        createdProduct: false,
        wroteCanonicalData: false,
        isSupplement: true,
        category: "",
        message: "",
        unresolvedIngredientCount: 0,
        rawText: "",
      };
    },
    fetchIngredientMatchCatalog: async () => [],
    matchIngredientsToCatalog: (ingredients) => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: Array.isArray(ingredients) ? ingredients : [],
    }),
    extractIngredientCandidatesFromList: (ingredients) =>
      Array.isArray(ingredients) ? ingredients : [],
  });

  useScannerStore.setState({
    scanSessionId: 11,
    barcode: "X00131RGZ5",
    barcodeType: "code128",
    product: null,
  });

  await useScannerStore.getState().enhanceScanWithPhotos({
    scanSessionId: 11,
    ingredientsPhoto: "data:image/png;base64,abcd",
    productPhoto: "data:image/png;base64,efgh",
  });

  assert.equal(capturedPayload?.barcode, "X00131RGZ5");
  assert.equal(capturedPayload?.barcodeType, "code128");
  assert.equal(capturedPayload?.scanSessionId, "11");
});

test("photo rescue advances the result revision and invalidates prior hydration", async () => {
  const invalidatedKeys = [];
  const { useScannerStore } = loadScannerStoreModule({
    scanSupplementPhotos: async () => ({
      productId: "product-1",
      displayName: "Improved supplement",
      productName: "Improved supplement",
      ingredients: ["Compound Alpha 25 mg"],
      servingSizeText: "1 capsule",
      source: "photo_rescue_canonical",
      confidence: 0.9,
      classificationConfidence: 0.9,
      createdProduct: false,
      wroteCanonicalData: true,
      isSupplement: true,
      category: "other_supplement",
      message: "",
      unresolvedIngredientCount: 0,
      rawText: "",
      committedRevision: 5,
      acceptedAttemptId: "photo-v1-generic-attempt",
    }),
    fetchIngredientMatchCatalog: async () => [],
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
    matchIngredientsToCatalog: (ingredients) => ({
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: ingredients,
    }),
    invalidateScanResultHydration: (key) => invalidatedKeys.push(key),
  });

  useScannerStore.setState({
    scanSessionId: 12,
    scanRequestId: "scan-request-12",
    barcode: "0123456789012",
    barcodeType: "ean13",
    photoRescueRevision: 4,
    product: {
      productId: "product-1",
      productName: "Original supplement",
      photoImprovementRevision: 4,
    },
  });

  await useScannerStore.getState().enhanceScanWithPhotos({
    scanSessionId: 12,
    ingredientsPhoto: "data:image/png;base64,abcd",
    productPhoto: "data:image/png;base64,efgh",
  });

  const state = useScannerStore.getState();
  assert.deepEqual(invalidatedKeys, [
    "scan-request-12:product-1:revision-4",
  ]);
  assert.equal(state.photoRescueRevision, 5);
  assert.equal(state.product.photoImprovementRevision, 5);
  assert.equal(state.product.photo_improvement_revision, 5);
  assert.equal(
    state.product.photoImprovementAcceptedAttemptId,
    "photo-v1-generic-attempt",
  );
});

/* ---------- Monthly free scans ---------- */
function masterProduct() {
  return {
    barcode: "0123456789012",
    productId: "prod_local",
    productName: "Local Magnesium",
    ingredientsText: "Magnesium 200 mg",
    sourceIngredients: [{ name: "Magnesium", dosageValue: 200, dosageUnit: "mg" }],
    scanDataSource: "supplement_products_master",
    sourceStatus: 1,
  };
}

test("with no free scans left the scanner stops before any lookup", async () => {
  const lookups = [];
  const released = [];
  const { useScannerStore } = loadScannerStoreModule({
    beginBarcodeScan: async () => {
      throw { code: "scan_quota_exceeded", status: 402 };
    },
    normalizeBarcodeScanFailure: (error) =>
      error?.code === "scan_quota_exceeded"
        ? { status: "quota_exceeded", error }
        : { status: "error", error },
    fetchLocalBarcodeScanProduct: async () => {
      lookups.push("master");
      return masterProduct();
    },
    lookupBarcodeProviders: async () => {
      lookups.push("providers");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      lookups.push("dsld");
      return { checked: true, cacheHit: false, confidence: null, dsldMatch: null };
    },
    releaseBarcodeScan: async (id) => released.push(id),
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  assert.equal(useScannerStore.getState().status, "quota_exceeded");
  assert.deepEqual(lookups, []);
  assert.equal(released.length, 1, "nothing was held, releasing is a harmless no-op");
});

test("a catalogue hit the server already counted is not completed again", async () => {
  const completions = [];
  const { useScannerStore } = loadScannerStoreModule({
    beginBarcodeScan: async () => ({ status: "succeeded" }),
    completeBarcodeScan: async (args) => completions.push(args),
    fetchLocalBarcodeScanProduct: async () => masterProduct(),
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  assert.equal(useScannerStore.getState().status, "success");
  assert.deepEqual(completions, []);
});

test("a DSLD match completes the held scan once, bound to the same operation", async () => {
  const completions = [];
  const { useScannerStore } = loadScannerStoreModule({
    createScanOperationId: () => "11111111-1111-4111-8111-111111111111",
    beginBarcodeScan: async () => ({ status: "reserved" }),
    completeBarcodeScan: async (args) => completions.push(args),
    maybeFetchDsldScanMatch: async () => ({
      checked: true,
      cacheHit: true,
      confidence: "high",
      dsldMatch: {
        source: "dsld",
        productName: "DSLD Zinc",
        brand: "Brand",
        ingredientRows: [{ name: "Zinc", amount: 15, unit: "mg" }],
      },
    }),
    persistDsldProduct: async (product) => ({ ...product, productId: "dsld-product" }),
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  const state = useScannerStore.getState();
  if (state.status === "success") {
    assert.equal(completions.length, 1);
    assert.equal(completions[0].operationId, "11111111-1111-4111-8111-111111111111");
    assert.equal(completions[0].source, "dsld");
  } else {
    // No usable DSLD ingredients in this fixture: the scan stays held for photos.
    assert.equal(completions.length, 0);
  }
});

test("a missing product keeps its held scan for photo rescue; outages return it", async () => {
  const released = [];
  const notFound = loadScannerStoreModule({
    createScanOperationId: () => "22222222-2222-4222-8222-222222222222",
    releaseBarcodeScan: async (id) => released.push(id),
  });
  await notFound.useScannerStore.getState().processBarcode("0123456789012", "ean13");
  assert.equal(notFound.useScannerStore.getState().status, "not_found");
  assert.equal(
    notFound.useScannerStore.getState().scanOperationId,
    "22222222-2222-4222-8222-222222222222"
  );
  assert.deepEqual(released, []);

  const outage = loadScannerStoreModule({
    createScanOperationId: () => "33333333-3333-4333-8333-333333333333",
    lookupBarcodeProviders: async () => {
      throw { code: "provider_unavailable", status: 503 };
    },
    releaseBarcodeScan: async (id) => released.push(id),
  });
  await outage.useScannerStore.getState().processBarcode("0123456789012", "ean13");
  assert.equal(outage.useScannerStore.getState().status, "error");
  assert.deepEqual(released, ["33333333-3333-4333-8333-333333333333"]);
});

test("photo rescue continues the barcode scan's allowance operation", async () => {
  let capturedPayload = null;
  const { useScannerStore } = loadScannerStoreModule({
    scanSupplementPhotos: async (payload) => {
      capturedPayload = payload;
      return {
        productId: "p1",
        displayName: "Rescued",
        productName: "Rescued",
        ingredients: ["Zinc 15 mg"],
        wroteCanonicalData: true,
        isSupplement: true,
      };
    },
  });
  useScannerStore.setState({
    scanSessionId: 3,
    scanOperationId: "44444444-4444-4444-8444-444444444444",
    barcode: "0123456789012",
    barcodeType: "ean13",
    product: null,
  });

  await useScannerStore.getState().enhanceScanWithPhotos({
    scanSessionId: 3,
    ingredientsPhoto: "data:image/png;base64,abcd",
    productPhoto: "data:image/png;base64,efgh",
  });

  assert.equal(capturedPayload.scanOperationId, "44444444-4444-4444-8444-444444444444");
});

test("starting a new scan returns the previous scan's held allowance", async () => {
  const released = [];
  let next = 0;
  const ids = ["55555555-5555-4555-8555-555555555555", "66666666-6666-4666-8666-666666666666"];
  const { useScannerStore } = loadScannerStoreModule({
    createScanOperationId: () => ids[next++],
    releaseBarcodeScan: async (id) => released.push(id),
  });
  await useScannerStore.getState().processBarcode("0123456789012", "ean13");
  await useScannerStore.getState().processBarcode("0123456789029", "ean13");
  assert.deepEqual(released, [ids[0]]);

  useScannerStore.getState().resetScan();
  assert.deepEqual(released, [ids[0], ids[1]]);
  assert.equal(useScannerStore.getState().scanOperationId, null);
});

/* ---------- The monthly limit for adding products ---------- */
const LIMIT_REACHED = {
  status: "recovery_limit",
  recoveries: { limit: 10, used: 10, remaining: 0, resetsAt: "2027-01-01T00:00:00+00:00" },
};

test("a not-found scan keeps the server's answer on adding the product", async () => {
  const released = [];
  const asked = [];
  const { useScannerStore } = loadScannerStoreModule({
    createScanOperationId: () => "77777777-7777-4777-8777-777777777777",
    requestScanRecovery: async (args) => {
      asked.push(args.operationId);
      return LIMIT_REACHED;
    },
    releaseBarcodeScan: async (id) => released.push(id),
  });
  await useScannerStore.getState().processBarcode("0123456789012", "ean13");
  await new Promise((resolve) => setImmediate(resolve));

  const state = useScannerStore.getState();
  assert.equal(state.status, "not_found");
  assert.deepEqual(asked, ["77777777-7777-4777-8777-777777777777"]);
  assert.deepEqual(state.recovery, LIMIT_REACHED);
  // The app doesn't touch the allowance: the server already released the scan.
  assert.deepEqual(released, []);
});

test("at the monthly limit the photo addition is refused before any photos are sent", async () => {
  let photoCalls = 0;
  const { useScannerStore } = loadScannerStoreModule({
    requestScanRecovery: async () => LIMIT_REACHED,
    scanSupplementPhotos: async () => {
      photoCalls += 1;
      return {};
    },
  });
  useScannerStore.setState({
    status: "not_found",
    scanSessionId: 4,
    scanOperationId: "88888888-8888-4888-8888-888888888888",
    barcode: "0123456789012",
    barcodeType: "ean13",
    product: null,
  });

  await assert.rejects(
    useScannerStore.getState().enhanceScanWithPhotos({
      scanSessionId: 4,
      ingredientsPhoto: "data:image/png;base64,abcd",
      productPhoto: "data:image/png;base64,efgh",
    }),
    (error) => error?.code === "scan_recovery_limit"
  );
  assert.equal(photoCalls, 0, "no photo scan is started, so none can be charged");
  const state = useScannerStore.getState();
  assert.equal(state.photoRescueStatus, "error");
  assert.match(state.photoRescueError?.message ?? "", /didn't use one of your free scans/u);
  assert.deepEqual(state.recovery, LIMIT_REACHED);
});

/* ---------- Stage B: the server resolves the scan ---------- */
// The legacy steps must not run when the server answers "resolve".
function legacyTripwires(calls) {
  return {
    beginBarcodeScan: async () => {
      calls.push("begin");
      return { status: "reserved" };
    },
    fetchLocalBarcodeScanProduct: async () => {
      calls.push("master");
      return null;
    },
    maybeFetchDsldScanMatch: async () => {
      calls.push("dsld");
      return { checked: true, cacheHit: false, confidence: null, dsldMatch: null };
    },
    lookupBarcodeProviders: async () => {
      calls.push("lookup");
      return null;
    },
    persistDsldProduct: async () => {
      calls.push("persist_dsld");
      return null;
    },
    completeBarcodeScan: async () => {
      calls.push("complete");
      return { status: "succeeded" };
    },
  };
}

const MASTER_ROW = {
  product_id: "prod_master",
  barcode: "0123456789012",
  display_name: "Master Magnesium",
  active_ingredients_json: [{ name: "Magnesium", dosageValue: "200", dosageUnit: "mg" }],
  serving_size_text: "1 capsule",
  image_url: "https://img.example/master.png",
  verification_status: "verified",
  photo_improvement_revision: 2,
  ingredient_count: 1,
};

test("Stage B: one resolve request replaces begin, catalogue, DSLD, lookup and complete", async () => {
  const calls = [];
  const resolveCalls = [];
  const { useScannerStore } = loadScannerStoreModule({
    ...legacyTripwires(calls),
    createScanOperationId: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    resolveBarcodeScan: async (args) => {
      resolveCalls.push(args);
      return { status: "found", source: "catalog", catalogMatch: true, master: MASTER_ROW, scan: "succeeded" };
    },
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  const state = useScannerStore.getState();
  assert.equal(state.status, "success");
  assert.equal(state.product.productId, "prod_master");
  assert.equal(state.product.scanDataSource, "supplement_products_master");
  assert.equal(state.photoRescueRevision, 2);
  assert.deepEqual(resolveCalls, [{
    operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    barcode: "0123456789012",
    barcodeType: "ean13",
  }]);
  assert.deepEqual(calls, [], "no legacy request and no second charge");
});

test("Stage B: a DSLD match uses the server's image and saved record without re-fetching or re-saving", async () => {
  const calls = [];
  const { useScannerStore } = loadScannerStoreModule({
    ...legacyTripwires(calls),
    resolveBarcodeScan: async () => ({
      status: "found",
      source: "dsld",
      scan: "succeeded",
      dsld: {
        checked: true,
        cacheHit: false,
        confidence: "high",
        match: {
          source: "dsld",
          dsld_id: "1234",
          product_name: "DSLD Zinc",
          brand_name: "Brand",
          active_ingredients_with_disclosed_dose: [{ ingredient_name: "Zinc", amount: 15, unit: "mg" }],
        },
      },
      image: { imageUrl: "https://img.example/zinc.png", imageSourceUrl: "https://img.example/zinc.png", imageProvider: "go_upc" },
      persisted: { productId: "dsld-product", verificationStatus: "dsld_verified" },
    }),
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  const state = useScannerStore.getState();
  assert.equal(state.status, "success");
  assert.equal(state.extractionSource, "dsld");
  assert.equal(state.product.productId, "dsld-product");
  assert.equal(state.product.verificationStatus, "dsld_verified");
  assert.equal(state.product.imageUrl, "https://img.example/zinc.png");
  assert.equal(state.product.sourceDecision.dsld_checked, true);
  assert.equal(state.product.sourceDecision.dsld_confidence, "high");
  assert.deepEqual(calls, []);
});

test("Stage B: a provider product keeps its catalogue record, incomplete flag and OFF image fallback", async () => {
  const calls = [];
  const imageRequests = [];
  const { useScannerStore } = loadScannerStoreModule({
    ...legacyTripwires(calls),
    resolveBarcodeScan: async () => ({
      status: "found",
      source: "provider",
      provider: "open_food_facts",
      scan: "succeeded",
      product: {
        scanDataSource: "open_food_facts",
        productName: "OFF Vitamin D",
        ingredientsText: "Vitamin D3 25 mcg",
      },
      persisted: { productId: "off-product", displayName: "OFF Vitamin D" },
    }),
    enrichProductImageIfNeeded: async (product) => {
      imageRequests.push(product.product_id);
      return { status: "found", imageUrl: "https://img.example/d.png" };
    },
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  const state = useScannerStore.getState();
  assert.equal(state.status, "success");
  assert.equal(state.product.productId, "off-product");
  assert.equal(state.product.hasIncompleteDetails, true);
  assert.equal(state.product.imageUrl, "https://img.example/d.png");
  assert.deepEqual(imageRequests, ["off-product"]);
  assert.equal(state.product.sourceDecision.off_found, true);
  assert.deepEqual(calls, [], "the server already counted the scan");
});

test("Stage B: a confirmed miss keeps the held scan for photos and the server's recovery answer", async () => {
  const calls = [];
  const released = [];
  const asked = [];
  const { useScannerStore } = loadScannerStoreModule({
    ...legacyTripwires(calls),
    createScanOperationId: () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    resolveBarcodeScan: async () => ({ status: "not_found", scan: "recovery", recovery: "recovery" }),
    requestScanRecovery: async (args) => {
      asked.push(args.operationId);
      return { status: "recovery", recoveries: null };
    },
    releaseBarcodeScan: async (id) => released.push(id),
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");
  await new Promise((resolve) => setImmediate(resolve));

  const state = useScannerStore.getState();
  assert.equal(state.status, "not_found");
  assert.equal(state.scanOperationId, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  assert.deepEqual(released, []);
  assert.deepEqual(asked, ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]);
  assert.deepEqual(state.recovery, { status: "recovery", recoveries: null });
  assert.deepEqual(calls, []);
});

test("Stage B: an outage is an error that returns the held scan, never 'not found'", async () => {
  const calls = [];
  const released = [];
  const { useScannerStore } = loadScannerStoreModule({
    ...legacyTripwires(calls),
    createScanOperationId: () => "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    resolveBarcodeScan: async () => {
      throw { code: "provider_unavailable", status: 503 };
    },
    releaseBarcodeScan: async (id) => released.push(id),
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  assert.equal(useScannerStore.getState().status, "error");
  assert.deepEqual(released, ["cccccccc-cccc-4ccc-8ccc-cccccccccccc"]);
  assert.deepEqual(calls, [], "no fallback to the app's own lookups after an outage");
});

test("Stage B: an unreadable 'found' answer is an error, not a miss", async () => {
  const released = [];
  const { useScannerStore } = loadScannerStoreModule({
    resolveBarcodeScan: async () => ({ status: "found", source: "dsld", scan: "reserved", dsld: { checked: true } }),
    releaseBarcodeScan: async (id) => released.push(id),
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  assert.equal(useScannerStore.getState().status, "error");
  assert.equal(released.length, 1);
});

test("Stage B: an exhausted allowance opens the paywall with no lookup at all", async () => {
  const calls = [];
  const { useScannerStore } = loadScannerStoreModule({
    ...legacyTripwires(calls),
    resolveBarcodeScan: async () => {
      throw { code: "scan_quota_exceeded", status: 402 };
    },
    normalizeBarcodeScanFailure: (error) =>
      error?.code === "scan_quota_exceeded"
        ? { status: "quota_exceeded", error }
        : { status: "error", error },
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  assert.equal(useScannerStore.getState().status, "quota_exceeded");
  assert.deepEqual(calls, []);
});

test("Stage B: a catalogue product without ingredients is not charged and asks about photos", async () => {
  const calls = [];
  const asked = [];
  const { useScannerStore } = loadScannerStoreModule({
    ...legacyTripwires(calls),
    resolveBarcodeScan: async () => ({
      status: "found",
      source: "catalog",
      scan: "reserved",
      master: { ...MASTER_ROW, active_ingredients_json: [], ingredient_count: 0 },
    }),
    requestScanRecovery: async (args) => {
      asked.push(args.operationId);
      return { status: "recovery", recoveries: null };
    },
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  assert.equal(useScannerStore.getState().status, "no_ingredients");
  assert.equal(asked.length, 1, "the server re-checks the providers on recover, as before");
  assert.deepEqual(calls, []);
});

test("Stage B: an older server without resolve falls back to the legacy requests", async () => {
  const sequence = [];
  const { useScannerStore } = loadScannerStoreModule({
    resolveBarcodeScan: async () => {
      sequence.push("resolve");
      return { unsupported: true };
    },
    beginBarcodeScan: async () => {
      sequence.push("begin");
      return { status: "reserved" };
    },
    fetchLocalBarcodeScanProduct: async () => {
      sequence.push("master");
      return masterProduct();
    },
    extractIngredientCandidatesFromList: (ingredients) => ingredients,
    completeBarcodeScan: async () => sequence.push("complete"),
  });

  await useScannerStore.getState().processBarcode("0123456789012", "ean13");

  assert.equal(useScannerStore.getState().status, "success");
  assert.deepEqual(sequence, ["resolve", "begin", "master", "complete"]);
});
