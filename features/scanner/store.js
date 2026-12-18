import { create } from "zustand";
import {
  canonicalizeBarcodeType,
  isRetailBarcodeType,
  isValidBarcode,
  normalizeBarcode,
} from "@src/data/getOpenFoodFactsProduct";
import {
  fetchSupplementProductsMasterScanProduct,
} from "@src/data/getLocalBarcodeScanProduct";
import { buildScanDebugMetadata } from "@src/data/dsldSourceDecision";
import { maybeFetchDsldScanMatch } from "@src/data/getDsldScanProduct";
import {
  beginBarcodeScan,
  completeBarcodeScan,
  createScanOperationId,
  lookupBarcodeProviders,
  releaseBarcodeScan,
  requestScanRecovery,
  resolveBarcodeScan,
} from "@src/data/scanBarcodeApi";
import { fetchIngredientMatchCatalog } from "@src/data/getIngredientMatchCatalog";
import { persistDsldProduct } from "@src/data/persistGoUpcProduct";
import { queueMissingActiveIngredients } from "@src/data/queueMissingActiveIngredients";
import { scanSupplementPhotos } from "@src/data/scanSupplementPhotos";
import { enrichProductImageIfNeeded } from "@src/lib/productImages";
import {
  createLatencyTrace,
  createLatencyTraceId,
} from "@src/lib/latencyTelemetry";
import { supabase } from "@src/lib/supabase";
import {
  buildPartialProductDetailFailure,
  createScannerFailure,
  isScanQuotaExceededFailure,
  normalizeBarcodeScanFailure,
  normalizePhotoRescueFailure,
  SCANNER_FAILURE_CATEGORIES,
} from "@src/lib/scannerFailure";
import {
  logBuildAwareDiagnostic,
  logDevelopmentDiagnostic,
} from "@src/lib/runtimeConfig";
import {
  extractIngredientCandidatesFromList,
  extractBestIngredientCandidates,
  matchIngredientsToCatalog,
} from "./ingredientMatching";
import {
  buildDsldSecondaryProduct,
  enrichDsldProductWithGoUpcCosmetics,
} from "./dsldScanProduct";
import { buildMasterScanProduct } from "./masterScanProduct";
import { shouldUseStructuredScanIngredients } from "./scanIngredients";
import {
  buildScanResultHydrationKey,
  invalidateScanResultHydration,
} from "./resultHydration";
import { createScanRequestId, logScanTiming } from "./scanTiming";

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

const PROVISIONAL_BARCODE_SOURCE_CONFIG = {
  go_upc: {
    source: "go_upc",
    unverifiedStatus: "go_upc_unverified",
  },
  ean_search: {
    source: "ean_search",
    unverifiedStatus: "ean_search_unverified",
  },
  open_food_facts: {
    source: "open_food_facts",
    unverifiedStatus: "open_food_facts_unverified",
  },
  healthcare_api: {
    source: "healthcare_api",
    unverifiedStatus: "healthcare_api_unverified",
  },
};

function getProvisionalBarcodeSource(product) {
  const values = [
    product?.scanDataSource,
    product?.source,
    product?.sourceStatusVerbose,
    product?.verificationStatus,
    product?.verification_status,
  ]
    .map((value) => trimString(value).toLowerCase())
    .filter(Boolean);

  if (
    values.some(
      (value) =>
        value === "ean_search" ||
        value === "ean_search_plus_openai" ||
        value.includes("ean_search_unverified"),
    )
  ) {
    return "ean_search";
  }

  if (
    values.some(
      (value) =>
        value === "go_upc" ||
        value === "go_upc_plus_openai" ||
        value.includes("go_upc_unverified"),
    )
  ) {
    return "go_upc";
  }

  if (
    values.some(
      (value) =>
        value === "open_food_facts" ||
        value === "open_food_facts_plus_openai" ||
        value.includes("open_food_facts_unverified"),
    )
  ) {
    return "open_food_facts";
  }

  if (
    values.some(
      (value) =>
        value === "healthcare_api" || value.includes("healthcare_api_unverified"),
    )
  ) {
    return "healthcare_api";
  }

  return null;
}

function getProvisionalBarcodeSourceConfig(product) {
  return PROVISIONAL_BARCODE_SOURCE_CONFIG[
    getProvisionalBarcodeSource(product)
  ];
}

function getIngredientDisplayName(ingredient) {
  if (typeof ingredient === "string") {
    return trimString(ingredient);
  }

  if (!ingredient || typeof ingredient !== "object") {
    return "";
  }

  const name =
    trimString(ingredient.name) ||
    trimString(ingredient.canonicalName) ||
    trimString(ingredient.canonical_name) ||
    trimString(ingredient.rawName) ||
    trimString(ingredient.raw_name);
  const dosageDisplay =
    trimString(ingredient.dosageDisplay) ||
    trimString(ingredient.dosage_display) ||
    trimString(ingredient.dosageOriginalText) ||
    trimString(ingredient.dosage_original_text);
  const dosageValue =
    typeof ingredient.dosageValue === "number" &&
    Number.isFinite(ingredient.dosageValue)
      ? ingredient.dosageValue
      : typeof ingredient.dosage_value === "number" &&
          Number.isFinite(ingredient.dosage_value)
        ? ingredient.dosage_value
        : null;
  const dosageUnit =
    trimString(ingredient.dosageUnit) || trimString(ingredient.dosage_unit);

  if (!name) {
    return "";
  }

  if (dosageDisplay) {
    return `${name} ${dosageDisplay}`;
  }

  if (Number.isFinite(dosageValue) && dosageUnit) {
    return `${name} ${dosageValue}${dosageUnit}`;
  }

  return name;
}

function buildPhotoRescueProduct({
  barcode,
  currentProduct,
  productId,
  displayName,
  productName,
  ingredients,
  servingSizeText,
  wroteCanonicalData,
  resultRevision,
  acceptedAttemptId,
}) {
  const nextProductName =
    trimString(displayName) ||
    trimString(productName) ||
    trimString(currentProduct?.productName) ||
    trimString(currentProduct?.name) ||
    "Scanned supplement";
  const nextSourceIngredients = Array.isArray(ingredients)
    ? ingredients.filter((item) => getIngredientDisplayName(item))
    : [];
  const ingredientDisplayNames = nextSourceIngredients
    .map((item) => getIngredientDisplayName(item))
    .filter(Boolean);

  return {
    ...(currentProduct && typeof currentProduct === "object"
      ? currentProduct
      : {}),
    barcode: trimString(barcode) || trimString(currentProduct?.barcode),
    productId:
      trimString(productId) || trimString(currentProduct?.productId) || null,
    productName: nextProductName,
    name: nextProductName,
    ingredientsText:
      ingredientDisplayNames.join(", ") ||
      trimString(currentProduct?.ingredientsText),
    sourceIngredients: nextSourceIngredients,
    sourceStatus:
      typeof currentProduct?.sourceStatus === "number"
        ? currentProduct.sourceStatus
        : 1,
    sourceStatusVerbose: wroteCanonicalData
      ? "photo_rescue_canonical"
      : trimString(currentProduct?.sourceStatusVerbose) || "photo_rescue",
    scanDataSource: wroteCanonicalData
      ? "supplement_products_master"
      : trimString(currentProduct?.scanDataSource) || "photo_rescue",
    verificationStatus: wroteCanonicalData
      ? "photo_verified"
      : trimString(currentProduct?.verificationStatus) || null,
    hasIncompleteDetails: wroteCanonicalData
      ? false
      : Boolean(currentProduct?.hasIncompleteDetails),
    servingSizeText:
      trimString(servingSizeText) ||
      trimString(currentProduct?.servingSizeText),
    photoImprovementRevision: Number.isSafeInteger(resultRevision)
      ? resultRevision
      : getPhotoImprovementRevision(currentProduct),
    photo_improvement_revision: Number.isSafeInteger(resultRevision)
      ? resultRevision
      : getPhotoImprovementRevision(currentProduct),
    photoImprovementAcceptedAttemptId:
      trimString(acceptedAttemptId) ||
      trimString(currentProduct?.photoImprovementAcceptedAttemptId) ||
      trimString(currentProduct?.photo_improvement_accepted_attempt_id) ||
      null,
    photo_improvement_accepted_attempt_id:
      trimString(acceptedAttemptId) ||
      trimString(currentProduct?.photoImprovementAcceptedAttemptId) ||
      trimString(currentProduct?.photo_improvement_accepted_attempt_id) ||
      null,
  };
}

function createInitialState() {
  return {
    status: "idle",
    error: null,
    permissionState: null,
    scanSessionId: 0,
    scanRequestId: null,
    // The monthly-allowance operation for this scan (see scanBarcodeApi.js).
    // Photo rescue of the same product continues it.
    scanOperationId: null,
    // The server's answer on adding a product this scan didn't find:
    // { status, recoveries } from requestScanRecovery, or null until known.
    recovery: null,
    latencyTraceId: null,
    barcode: "",
    barcodeType: null,
    product: null,
    ingredients: [],
    matchedIngredients: [],
    matches: [],
    unmatchedIngredients: [],
    photoRescueStatus: "idle",
    photoRescueError: null,
    photoRescueAttemptId: 0,
    photoRescueRevision: 0,
    extractionSource: null,
    extractionConfidence: null,
  };
}

function getProductImageUrl(product) {
  return (
    trimString(product?.imageUrl) ||
    trimString(product?.image_url) ||
    trimString(product?.image) ||
    null
  );
}

function getActiveIngredientsJson(product) {
  const ingredients =
    product?.active_ingredients_json ?? product?.activeIngredientsJson;

  return Array.isArray(ingredients) ? ingredients.filter(Boolean) : [];
}

function getIngredientCount(product) {
  const count = product?.ingredient_count ?? product?.ingredientCount;
  if (typeof count === "number" && Number.isFinite(count)) {
    return count;
  }

  const parsed = Number.parseInt(String(count ?? "").trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function getPhotoImprovementRevision(product) {
  const value =
    product?.photoImprovementRevision ?? product?.photo_improvement_revision;
  const revision =
    typeof value === "number" ? value : Number(String(value ?? "").trim());
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
}

function buildIngredientsTextFromActiveIngredients(product) {
  return getActiveIngredientsJson(product)
    .map((ingredient) => getIngredientDisplayName(ingredient))
    .filter(Boolean)
    .join(", ");
}

function isVerifiedMasterBarcodeProduct(product) {
  return Boolean(
    trimString(product?.productId) &&
      trimString(product?.scanDataSource) === "supplement_products_master" &&
      trimString(product?.verificationStatus).toLowerCase() === "verified",
  );
}

// The catalogue record saved for a DSLD match, merged into the scan result.
function applyPersistedDsldRecord(product, persisted) {
  if (!persisted?.productId) {
    return product;
  }

  return {
    ...product,
    productId:
      trimString(persisted.productId) || trimString(product?.productId) || null,
    verificationStatus:
      trimString(persisted.verificationStatus) ||
      trimString(product?.verificationStatus) ||
      "dsld_verified",
    hasIncompleteDetails: false,
  };
}

async function persistCanonicalDsldProduct(product, barcodeType, telemetry) {
  const persisted = await persistDsldProduct(product, barcodeType, telemetry);
  return applyPersistedDsldRecord(product, persisted);
}

function logScannerSource(source, product) {
  logDevelopmentDiagnostic("log", "[scanner-source]", {
    source,
    scanDataSource: trimString(product?.scanDataSource) || null,
    barcode: trimString(product?.barcode) || null,
    productName:
      trimString(product?.productName) || trimString(product?.name) || null,
  });
}

// Adds the catalogue record (id, name, image) to a product found by a provider.
function mergePersistedProduct(product, persisted) {
  if (!persisted || typeof persisted !== "object") {
    return product;
  }

  return {
    ...product,
    productId:
      trimString(persisted.productId) || trimString(product?.productId) || null,
    product_id:
      trimString(persisted.productId) ||
      trimString(persisted.product_id) ||
      trimString(product?.product_id) ||
      trimString(product?.productId) ||
      null,
    displayName:
      trimString(persisted.displayName) ||
      trimString(product?.displayName) ||
      trimString(product?.display_name) ||
      null,
    display_name:
      trimString(persisted.displayName) ||
      trimString(persisted.display_name) ||
      trimString(product?.display_name) ||
      trimString(product?.displayName) ||
      null,
    imageUrl:
      trimString(persisted.imageUrl) || trimString(product?.imageUrl) || null,
    image_url:
      trimString(persisted.imageUrl) ||
      trimString(persisted.image_url) ||
      trimString(product?.image_url) ||
      trimString(product?.imageUrl) ||
      null,
    imageSourceUrl:
      trimString(persisted.imageSourceUrl) ||
      trimString(product?.imageSourceUrl) ||
      null,
    image_source_url:
      trimString(persisted.imageSourceUrl) ||
      trimString(persisted.image_source_url) ||
      trimString(product?.image_source_url) ||
      trimString(product?.imageSourceUrl) ||
      null,
    imageProvider:
      trimString(persisted.imageProvider) ||
      trimString(product?.imageProvider) ||
      null,
    nameSource:
      trimString(persisted.nameSource) ||
      trimString(persisted.name_source) ||
      trimString(product?.nameSource) ||
      trimString(product?.name_source) ||
      null,
    name_source:
      trimString(persisted.nameSource) ||
      trimString(persisted.name_source) ||
      trimString(product?.name_source) ||
      trimString(product?.nameSource) ||
      null,
    namingSource:
      trimString(persisted.nameSource) ||
      trimString(persisted.name_source) ||
      trimString(product?.namingSource) ||
      trimString(product?.naming_source) ||
      null,
    naming_source:
      trimString(persisted.nameSource) ||
      trimString(persisted.name_source) ||
      trimString(product?.naming_source) ||
      trimString(product?.namingSource) ||
      null,
    sourceStatusVerbose:
      trimString(product?.sourceStatusVerbose) ||
      trimString(persisted.nameSource) ||
      trimString(persisted.name_source) ||
      null,
    scanDataSource:
      trimString(product?.scanDataSource) ||
      trimString(persisted.nameSource) ||
      trimString(persisted.name_source) ||
      null,
    source:
      trimString(product?.source) ||
      trimString(persisted.nameSource) ||
      trimString(persisted.name_source) ||
      null,
    serving_size_text:
      trimString(persisted.servingSizeText) ||
      trimString(persisted.serving_size_text) ||
      trimString(product?.serving_size_text) ||
      trimString(product?.servingSizeText) ||
      null,
    ingredientsText:
      trimString(persisted.ingredientsText) ||
      trimString(persisted.ingredients_text) ||
      trimString(product?.ingredientsText) ||
      buildIngredientsTextFromActiveIngredients(persisted) ||
      buildIngredientsTextFromActiveIngredients(product),
    servingSizeText:
      trimString(persisted.servingSizeText) ||
      trimString(persisted.serving_size_text) ||
      trimString(product?.servingSizeText) ||
      trimString(product?.serving_size_text) ||
      null,
    active_ingredients_json:
      getActiveIngredientsJson(persisted).length > 0
        ? getActiveIngredientsJson(persisted)
        : getActiveIngredientsJson(product),
    activeIngredientsJson:
      getActiveIngredientsJson(persisted).length > 0
        ? getActiveIngredientsJson(persisted)
        : getActiveIngredientsJson(product),
    ingredient_count:
      getIngredientCount(persisted) ?? getIngredientCount(product),
    ingredientCount:
      getIngredientCount(persisted) ?? getIngredientCount(product),
    verificationStatus:
      trimString(persisted.verificationStatus) ||
      trimString(product?.verificationStatus) ||
      getProvisionalBarcodeSourceConfig(product)?.unverifiedStatus ||
      "go_upc_unverified",
    verification_status:
      trimString(persisted.verificationStatus) ||
      trimString(persisted.verification_status) ||
      trimString(product?.verification_status) ||
      trimString(product?.verificationStatus) ||
      getProvisionalBarcodeSourceConfig(product)?.unverifiedStatus ||
      "go_upc_unverified",
  };
}

async function maybeApplyImageFallback(product) {
  if (!product || typeof product !== "object" || getProductImageUrl(product)) {
    return product;
  }

  const productId =
    trimString(product?.product_id) || trimString(product?.productId);
  if (!productId) {
    return product;
  }

  try {
    const imageResult = await enrichProductImageIfNeeded({
      ...product,
      product_id: productId,
    });

    if (
      !imageResult?.imageUrl ||
      (imageResult.status !== "found" && imageResult.status !== "cached")
    ) {
      return product;
    }

    return {
      ...product,
      imageUrl: imageResult.imageUrl,
      image_url: imageResult.imageUrl,
      imageSourceUrl:
        trimString(imageResult.sourceUrl) ||
        trimString(product?.imageSourceUrl) ||
        trimString(product?.image_source_url) ||
        imageResult.imageUrl,
      image_source_url:
        trimString(imageResult.sourceUrl) ||
        trimString(product?.image_source_url) ||
        trimString(product?.imageSourceUrl) ||
        imageResult.imageUrl,
      imageProvider:
        trimString(product?.imageProvider) || "enrich_product_image",
    };
  } catch (imageFallbackError) {
    logBuildAwareDiagnostic(
      "warn",
      "[scanner] image fallback failed after Open Food Facts match",
      {
        developmentDetails: {
          message:
            typeof imageFallbackError?.message === "string"
              ? imageFallbackError.message
              : "Unknown error",
        },
      },
    );
    return product;
  }
}

// The scan result from scan-barcode's "resolve" answer (Stage B). It is
// built with the same modules the server used to decide whether the scan
// shows usable ingredients, so the charge and the screen agree.
async function buildResolvedScanProduct(resolved, { barcode, latencyTrace }) {
  const source = trimString(resolved?.source);
  const dsld =
    resolved?.dsld && typeof resolved.dsld === "object" ? resolved.dsld : null;
  const result = {
    product: null,
    extractionSource: null,
    offFound: false,
    offQuality: "missing",
    dsldChecked: Boolean(dsld?.checked),
    dsldCacheHit: Boolean(dsld?.cacheHit),
    dsldConfidence: dsld?.confidence ?? null,
  };
  if (resolved?.status !== "found") {
    return result;
  }

  if (source === "catalog" && resolved.master && typeof resolved.master === "object") {
    const product = buildMasterScanProduct(resolved.master, barcode);
    if (product) {
      result.product = product;
      result.extractionSource = trimString(product.scanDataSource) || null;
      logScannerSource("local", product);
    }
    return result;
  }

  if (source === "dsld" && dsld?.match && typeof dsld.match === "object") {
    let product = buildDsldSecondaryProduct({
      barcode,
      product: null,
      dsldMatch: dsld.match,
      sourceDecision: buildScanDebugMetadata({
        offFound: false,
        offQuality: "missing",
        dsldChecked: result.dsldChecked,
        dsldCacheHit: result.dsldCacheHit,
        dsldConfidence: result.dsldConfidence,
        finalSourceUsed: "photo_fallback_with_dsld",
      }),
    });
    if (!getProductImageUrl(product) && resolved.image && typeof resolved.image === "object") {
      product = enrichDsldProductWithGoUpcCosmetics(product, resolved.image);
    }
    product = applyPersistedDsldRecord(product, resolved.persisted);
    result.product = product;
    result.extractionSource = "dsld";
    logScannerSource("dsld", product);
    return result;
  }

  if (source === "provider" && resolved.product && typeof resolved.product === "object") {
    const providerSource =
      trimString(resolved.product.scanDataSource) ||
      trimString(resolved.provider) ||
      "go_upc";
    const persisted =
      resolved.persisted && typeof resolved.persisted === "object" && resolved.persisted.productId
        ? resolved.persisted
        : null;
    let product = {
      ...mergePersistedProduct(resolved.product, persisted),
      hasIncompleteDetails: true,
    };
    if (providerSource === "open_food_facts") {
      result.offFound = true;
      result.offQuality = trimString(resolved.product.ingredientsText)
        ? "ingredient_text"
        : "metadata_only";
      product = await latencyTrace.measure(
        "product_image_enrichment",
        () => maybeApplyImageFallback(product),
        { provider: "enrich_product_image" },
      );
    }
    result.product = product;
    result.extractionSource = trimString(product?.scanDataSource) || providerSource;
    logScannerSource(result.extractionSource, product);
  }
  return result;
}

function queueDeferredVerifiedMasterIngredientMatching({
  product,
  ingredients,
  barcode,
  scanRequestId,
  scanSessionId,
  get,
  set,
}) {
  logScanTiming(scanRequestId, "background_ingredient_matching_scheduled", {
    ingredientCount: ingredients.length,
  });

  setTimeout(async () => {
    const stateBeforeMatching = get();
    if (
      stateBeforeMatching.scanSessionId !== scanSessionId ||
      stateBeforeMatching.scanRequestId !== scanRequestId ||
      stateBeforeMatching.barcode !== barcode
    ) {
      logScanTiming(scanRequestId, "background_ingredient_matching_skipped", {
        reason: "stale_scan_session",
      });
      return;
    }

    try {
      logScanTiming(scanRequestId, "subsequent_database_query_started", {
        query: "ingredient_match_catalog_background",
      });
      const catalogRows = await fetchIngredientMatchCatalog();
      logScanTiming(scanRequestId, "subsequent_database_query_completed", {
        query: "ingredient_match_catalog_background",
        rowCount: catalogRows.length,
      });
      const nextMatches = matchIngredientsToCatalog(ingredients, catalogRows, {
        scanRequestId,
        logTiming: logScanTiming,
      });

      let applied = false;
      set((currentState) => {
        if (
          currentState.scanSessionId !== scanSessionId ||
          currentState.scanRequestId !== scanRequestId ||
          currentState.barcode !== barcode
        ) {
          return currentState;
        }

        applied = true;
        return {
          matchedIngredients: nextMatches.matchedIngredients,
          matches: nextMatches.matches,
          unmatchedIngredients: nextMatches.unmatchedIngredients,
        };
      });
      logScanTiming(scanRequestId, "background_ingredient_matching_completed", {
        applied,
        stale: !applied,
        matchedIngredientCount: nextMatches.matchedIngredients.length,
        unmatchedIngredientCount: nextMatches.unmatchedIngredients.length,
      });

      if (
        applied &&
        trimString(product?.productId) &&
        nextMatches.unmatchedIngredients.length
      ) {
        queueMissingActiveIngredients({
          productId: product.productId,
          ingredients: nextMatches.unmatchedIngredients,
        }).catch(() => {
          logBuildAwareDiagnostic(
            "warn",
            "[scanner] failed to queue missing active ingredients",
            {
              developmentDetails: { reason: "unexpected_queue_error" },
            },
          );
        });
      }
    } catch (error) {
      logScanTiming(scanRequestId, "background_ingredient_matching_completed", {
        failed: true,
        error: trimString(error?.message) || "unknown_error",
      });
      logBuildAwareDiagnostic(
        "warn",
        "[scanner] deferred verified-master ingredient matching failed",
        {
          developmentDetails: {
            message: trimString(error?.message) || "Unknown error",
          },
        },
      );
    }
  }, 0);
}

export const useScannerStore = create((set, get) => ({
  ...createInitialState(),

  setPermissionState: (permission) =>
    set(() => ({
      permissionState: permission
        ? {
            granted: Boolean(permission.granted),
            canAskAgain: Boolean(permission.canAskAgain),
            status: permission.status ?? "unknown",
          }
        : null,
    })),

  // Leaving a scan without a result returns its held free scan. A scan that
  // already succeeded is never released, so this is safe after a success.
  resetScan: () =>
    set((state) => {
      releaseBarcodeScan(state.scanOperationId);
      return {
        ...createInitialState(),
        permissionState: state.permissionState,
        scanSessionId: state.scanSessionId,
      };
    }),

  resetPhotoRescueState: () =>
    set((state) => ({
      photoRescueStatus: "idle",
      photoRescueError: null,
      photoRescueAttemptId:
        (Number.isFinite(state.photoRescueAttemptId)
          ? state.photoRescueAttemptId
          : 0) + 1,
    })),

  processBarcode: async (barcode, barcodeType, options = {}) => {
    const nextBarcode = normalizeBarcode(barcode, barcodeType);
    const nextBarcodeType = canonicalizeBarcodeType(barcodeType) || null;
    const nextScanSessionId = get().scanSessionId + 1;
    const scanRequestId =
      trimString(options?.scanRequestId) ||
      createScanRequestId(nextScanSessionId);
    // Each processBarcode call is a new scan with its own allowance operation.
    const previousScanOperationId = get().scanOperationId;
    const scanOperationId = createScanOperationId();
    if (previousScanOperationId) {
      releaseBarcodeScan(previousScanOperationId);
    }
    // Asks the server whether adding this product with photos is free, and
    // keeps its answer (including the monthly limit) for the screens.
    const trackScanRecovery = () =>
      requestScanRecovery({
        operationId: scanOperationId,
        barcode: nextBarcode,
        barcodeType: nextBarcodeType,
      }).then((recovery) => {
        if (recovery && get().scanOperationId === scanOperationId) {
          set(() => ({ recovery }));
        }
        return recovery;
      });
    const latencyTrace = createLatencyTrace({
      traceId:
        trimString(options?.latencyTraceId) ||
        createLatencyTraceId("barcode_scan"),
      flow: "barcode_scan",
      action: "resolve_unknown_barcode",
    });
    const finishScanResolution = latencyTrace.start("scan_resolution_total");

    logScanTiming(scanRequestId, "store_barcode_normalized", {
      barcode: nextBarcode,
      barcodeType: nextBarcodeType,
      scanSessionId: nextScanSessionId,
    });
    if (typeof __DEV__ !== "undefined" && __DEV__) {
      supabase.auth
        .getSession()
        .then(({ data, error }) => {
          logScanTiming(scanRequestId, "authentication_session_ready", {
            authenticated: Boolean(data?.session?.access_token),
            error: trimString(error?.message) || null,
            explicitlyAwaitedByScan: false,
          });
        })
        .catch((error) => {
          logScanTiming(scanRequestId, "authentication_session_ready", {
            authenticated: false,
            error: trimString(error?.message) || "session_check_failed",
            explicitlyAwaitedByScan: false,
          });
        });
    }

    if (!isValidBarcode(nextBarcode, nextBarcodeType)) {
      const invalid = normalizeBarcodeScanFailure({
        code: "invalid_barcode",
      });

      set(() => ({
        status: invalid.status,
        error: invalid.error,
        scanSessionId: nextScanSessionId,
        scanRequestId,
        scanOperationId: null,
        latencyTraceId: latencyTrace.traceId,
        barcode: nextBarcode,
        barcodeType: nextBarcodeType,
        product: null,
        ingredients: [],
        matchedIngredients: [],
        matches: [],
        unmatchedIngredients: [],
        photoRescueStatus: "idle",
        photoRescueError: null,
        photoRescueAttemptId: 0,
        photoRescueRevision: 0,
        extractionSource: null,
        extractionConfidence: null,
      }));
      logScanTiming(scanRequestId, "scanner_state_updated", {
        status: invalid.status,
      });
      finishScanResolution({
        resultStatus: invalid.status,
        success: false,
        errorCategory: "invalid_barcode",
      });

      return null;
    }

    set(() => ({
      status: "processing",
      error: null,
      scanSessionId: nextScanSessionId,
      scanRequestId,
      scanOperationId,
      recovery: null,
      latencyTraceId: latencyTrace.traceId,
      barcode: nextBarcode,
      barcodeType: nextBarcodeType,
      product: null,
      ingredients: [],
      matchedIngredients: [],
      matches: [],
      unmatchedIngredients: [],
      photoRescueStatus: "idle",
      photoRescueError: null,
      photoRescueAttemptId: 0,
      photoRescueRevision: 0,
      extractionSource: null,
      extractionConfidence: null,
    }));
    logScanTiming(scanRequestId, "scanner_state_updated", {
      status: "processing",
    });

    try {
      let product = null;
      let extractionSource = null;
      const retailBarcode = isRetailBarcodeType(nextBarcodeType);
      let offFound = false;
      let offQuality = "missing";
      let dsldChecked = false;
      let dsldCacheHit = false;
      let dsldConfidence = null;
      const lookupFailures = [];

      // Stage B: the server resolves the whole scan in one request
      // (admission, catalogue, NIH DSLD, providers, saving and charging).
      // "succeeded" means the scan has already been counted.
      let scanFinalized = false;
      let scanMetered = false;
      const resolved = await latencyTrace.measure(
        "scan_resolution_server",
        () =>
          resolveBarcodeScan({
            operationId: scanOperationId,
            barcode: nextBarcode,
            barcodeType: nextBarcodeType,
          }),
        { provider: "scan_barcode" },
      );
      const legacyFlow = resolved?.unsupported === true;
      const recordSuccessfulScan = async (source) => {
        if (!scanMetered || scanFinalized) return;
        scanFinalized = true;
        try {
          await completeBarcodeScan({
            operationId: scanOperationId,
            barcode: nextBarcode,
            barcodeType: nextBarcodeType,
            source,
          });
        } catch (completionError) {
          logBuildAwareDiagnostic(
            "warn",
            "[scanner] could not record the successful scan",
            { developmentDetails: { code: trimString(completionError?.code) || null } },
          );
        }
      };

      if (!legacyFlow) {
        scanFinalized = resolved?.scan === "succeeded";
        scanMetered = resolved?.scan === "reserved" || scanFinalized;
        ({
          product,
          extractionSource,
          offFound,
          offQuality,
          dsldChecked,
          dsldCacheHit,
          dsldConfidence,
        } = await buildResolvedScanProduct(resolved, {
          barcode: nextBarcode,
          latencyTrace,
        }));
        if (resolved?.status === "found" && !product) {
          // An answer the app can't read is never shown as "not found".
          lookupFailures.push(new Error("unreadable_resolution"));
        }
      } else {
        // A server without "resolve": the app runs the lookups itself, as
        // before Stage B (begin, catalogue, DSLD, providers, complete).
        // Admission: a free member with no scans left gets the paywall before
        // any lookup. "succeeded" means the server found the product in the
        // catalogue and has already counted the scan.
        const admission = await latencyTrace.measure(
          "scan_admission",
          () =>
            beginBarcodeScan({
              operationId: scanOperationId,
              barcode: nextBarcode,
              barcodeType: nextBarcodeType,
            }),
          { provider: "scan_barcode" },
        );
        scanFinalized = admission?.status === "succeeded";
        scanMetered = admission?.status === "reserved" || scanFinalized;
        const finishMasterLookup = latencyTrace.start(
          "master_database_lookup",
          { provider: "supplement_products_master" },
        );
        try {
          logScanTiming(scanRequestId, "master_lookup_started", {
            barcode: nextBarcode,
            barcodeType: nextBarcodeType,
          });
          product = await fetchSupplementProductsMasterScanProduct(
            nextBarcode,
            nextBarcodeType,
            { scanRequestId },
          );
          finishMasterLookup({
            cacheHit: Boolean(product),
            cacheStatus: product ? "hit" : "miss",
            found: Boolean(product),
            masterDatabaseHit: Boolean(product),
            success: true,
          });
          logScanTiming(scanRequestId, "master_lookup_completed", {
            found: Boolean(product),
            productId: trimString(product?.productId) || null,
          });
          logScanTiming(
            scanRequestId,
            product ? "master_product_found" : "master_product_missed",
            {
              verificationStatus:
                trimString(product?.verificationStatus) || null,
            },
          );
          extractionSource = trimString(product?.scanDataSource) || null;
          if (product) {
            logScannerSource("local", product);
          }
        } catch (localLookupError) {
          lookupFailures.push(localLookupError);
          finishMasterLookup({
            success: false,
            error: localLookupError,
          });
          logScanTiming(scanRequestId, "master_lookup_completed", {
            found: false,
            failed: true,
            error: trimString(localLookupError?.message) || "unknown_error",
          });
          logBuildAwareDiagnostic(
            "warn",
            "[scanner] supplement master lookup failed; falling back to DSLD",
            {
              developmentDetails: {
                message:
                  typeof localLookupError?.message === "string"
                    ? localLookupError.message
                    : "Unknown error",
              },
            },
          );
        }

        if (!product && retailBarcode) {
          logScanTiming(scanRequestId, "fallback_lookup_started", {
            fallback: "dsld",
          });
          const finishDsld = latencyTrace.start("dsld_total", {
            provider: "dsld",
          });
          let dsldResult;
          try {
            dsldResult = await maybeFetchDsldScanMatch({
              barcode: nextBarcode,
              barcodeType: nextBarcodeType,
              productName: "",
              telemetry: latencyTrace,
            });
            finishDsld({
              cacheHit: dsldResult.cacheHit,
              cacheStatus: dsldResult.cacheHit ? "hit" : "miss",
              found: Boolean(dsldResult.dsldMatch),
              success: true,
            });
          } catch (error) {
            finishDsld({ success: false, error });
            throw error;
          }
          dsldChecked = dsldResult.checked;
          dsldCacheHit = dsldResult.cacheHit;
          dsldConfidence = dsldResult.confidence;

          if (dsldResult.dsldMatch) {
            const sourceDecision = buildScanDebugMetadata({
              offFound,
              offQuality,
              dsldChecked,
              dsldCacheHit,
              dsldConfidence,
              finalSourceUsed: "photo_fallback_with_dsld",
            });
            product = buildDsldSecondaryProduct({
              barcode: nextBarcode,
              product: null,
              dsldMatch: dsldResult.dsldMatch,
              sourceDecision,
            });
            if (!getProductImageUrl(product)) {
              try {
                logScanTiming(scanRequestId, "fallback_lookup_started", {
                  fallback: "go_upc_cosmetic_enrichment",
                });
                const finishGoUpcCosmetics = latencyTrace.start(
                  "external_provider_call",
                  { mode: "cosmetic_enrichment", provider: "go_upc" },
                );
                let goUpcCosmetics;
                try {
                  goUpcCosmetics =
                    (
                      await lookupBarcodeProviders({
                        operationId: scanOperationId,
                        barcode: nextBarcode,
                        barcodeType: nextBarcodeType,
                        purpose: "image",
                      })
                    )?.product ?? null;
                  finishGoUpcCosmetics({
                    found: Boolean(goUpcCosmetics),
                    success: true,
                  });
                } catch (error) {
                  finishGoUpcCosmetics({ success: false, error });
                  throw error;
                }
                if (goUpcCosmetics) {
                  product = enrichDsldProductWithGoUpcCosmetics(
                    product,
                    goUpcCosmetics,
                  );
                }
              } catch (goUpcError) {
                logBuildAwareDiagnostic(
                  "warn",
                  "[scanner] Go-UPC cosmetic enrichment failed after DSLD match",
                  {
                    developmentDetails: {
                      message:
                        typeof goUpcError?.message === "string"
                          ? goUpcError.message
                          : "Unknown error",
                    },
                  },
                );
              }
            }
            product = await latencyTrace.measure(
              "product_persistence",
              () =>
                persistCanonicalDsldProduct(
                  product,
                  nextBarcodeType,
                  latencyTrace,
                ),
              { provider: "supabase", source: "dsld" },
            );
            extractionSource = "dsld";
            logScannerSource("dsld", product);
          }
        }

        // Healthcare API, Go-UPC, EAN-Search and Open Food Facts are called by
        // the scan-barcode Edge Function, which holds their credentials and
        // stops at the first provider with the product.
        if (!product && retailBarcode) {
          try {
            logScanTiming(scanRequestId, "fallback_lookup_started", {
              fallback: "server_providers",
            });
            const finishProviders = latencyTrace.start("external_provider_call", {
              provider: "scan_barcode",
            });
            let providerResult;
            try {
              providerResult = await lookupBarcodeProviders({
                operationId: scanOperationId,
                barcode: nextBarcode,
                barcodeType: nextBarcodeType,
              });
              finishProviders({ found: Boolean(providerResult), success: true });
            } catch (error) {
              finishProviders({ success: false, error });
              throw error;
            }
            if (providerResult?.product) {
              const providerSource =
                trimString(providerResult.product.scanDataSource) ||
                trimString(providerResult.provider) ||
                "go_upc";
              scanFinalized = scanFinalized || providerResult.finalized;
              // The server saves its own copy of the provider's product and
              // returns the record; the app's copy isn't sent back to be saved.
              product = mergePersistedProduct(
                providerResult.product,
                providerResult.persisted,
              );
              product = {
                ...product,
                hasIncompleteDetails: true,
              };
              if (providerSource === "open_food_facts") {
                offFound = true;
                offQuality = trimString(providerResult.product.ingredientsText)
                  ? "ingredient_text"
                  : "metadata_only";
                product = await latencyTrace.measure(
                  "product_image_enrichment",
                  () => maybeApplyImageFallback(product),
                  { provider: "enrich_product_image" },
                );
              }
              extractionSource =
                trimString(product?.scanDataSource) || providerSource;
              logScannerSource(extractionSource, product);
            }
          } catch (providerError) {
            if (isScanQuotaExceededFailure(providerError)) {
              throw providerError;
            }
            lookupFailures.push(providerError);
            logBuildAwareDiagnostic(
              "warn",
              "[scanner] product data providers failed after database misses",
              {
                developmentDetails: {
                  code: trimString(providerError?.code) || null,
                  message:
                    typeof providerError?.message === "string"
                      ? providerError.message
                      : "Unknown error",
                },
              },
            );
          }
        }

      }

      if (!product) {
        if (lookupFailures.length > 0) {
          throw createScannerFailure({
            category: SCANNER_FAILURE_CATEGORIES.networkError,
            code: "barcode_lookup_failed",
            message:
              "We couldn't finish checking product databases. Please try again.",
          });
        }
        throw { code: "product_not_found" };
      }

      const finishClientProcessing = latencyTrace.start(
        "client_result_processing",
        {
          externalEnrichment:
            trimString(product?.scanDataSource) !==
            "supplement_products_master",
          masterDatabaseHit:
            trimString(product?.scanDataSource) ===
            "supplement_products_master",
        },
      );

      logScanTiming(scanRequestId, "ingredient_extraction_started", {
        sourceIngredientCount: product?.sourceIngredients?.length ?? 0,
      });
      const ingredientExtractionStartedAt =
        globalThis.performance?.now?.() ?? Date.now();
      const ingredients = shouldUseStructuredScanIngredients(product)
        ? extractIngredientCandidatesFromList(product.sourceIngredients, {
            scanRequestId,
            logTiming: logScanTiming,
          })
        : extractBestIngredientCandidates(product);
      const ingredientExtractionCompletedAt =
        globalThis.performance?.now?.() ?? Date.now();
      logScanTiming(scanRequestId, "ingredient_extraction_completed", {
        durationMs:
          Math.round(
            (ingredientExtractionCompletedAt - ingredientExtractionStartedAt) *
              10,
          ) / 10,
        ingredientCount: ingredients.length,
      });

      const sourceDecision = buildScanDebugMetadata({
        offFound,
        offQuality:
          trimString(product?.scanDataSource) === "open_food_facts"
            ? offQuality
            : "local_cache",
        dsldChecked,
        dsldCacheHit,
        dsldConfidence,
        finalSourceUsed:
          trimString(product?.scanDataSource) ===
            "supplement_products_master" ||
          trimString(product?.scanDataSource) === "off_products"
            ? trimString(product.scanDataSource)
            : trimString(product?.scanDataSource) === "go_upc"
              ? "go_upc"
              : trimString(product?.scanDataSource) === "go_upc_plus_openai"
                ? "go_upc_plus_openai"
                : trimString(product?.scanDataSource) === "ean_search"
                  ? "ean_search"
                  : trimString(product?.scanDataSource) ===
                      "ean_search_plus_openai"
                    ? "ean_search_plus_openai"
                    : trimString(product?.scanDataSource) === "dsld"
                      ? "dsld"
                      : trimString(product?.scanDataSource) ===
                          "openai_web_search"
                        ? "openai_web_search"
                        : trimString(product?.dsldMatch?.source)
                          ? "open_food_facts_with_dsld"
                          : trimString(product?.scanDataSource) ===
                              "open_food_facts"
                            ? "open_food_facts"
                            : trimString(product?.scanDataSource) ===
                                "open_food_facts_plus_openai"
                              ? "open_food_facts"
                            : "photo_fallback_pending",
      });
      if (product && typeof product === "object") {
        product = {
          ...product,
          sourceDecision,
        };
      }
      logDevelopmentDiagnostic(
        "log",
        "[scanner-source-decision]",
        sourceDecision,
      );

      if (!product.ingredientsText || ingredients.length === 0) {
        // The label can be added with photos; the server decides whether
        // that's a free recovery.
        trackScanRecovery();
        set(() => ({
          status: "no_ingredients",
          error: buildPartialProductDetailFailure(),
          scanSessionId: nextScanSessionId,
          scanRequestId,
          barcode: nextBarcode,
          barcodeType: nextBarcodeType,
          product,
          ingredients: [],
          matchedIngredients: [],
          matches: [],
          unmatchedIngredients: [],
          photoRescueStatus: "idle",
          photoRescueError: null,
          photoRescueRevision: getPhotoImprovementRevision(product),
          extractionSource,
          extractionConfidence: null,
        }));
        logScanTiming(scanRequestId, "scanner_state_updated", {
          status: "no_ingredients",
        });
        finishClientProcessing({
          ingredientCount: 0,
          resultStatus: "no_ingredients",
          success: true,
        });
        finishScanResolution({
          externalEnrichment:
            trimString(product?.scanDataSource) !==
            "supplement_products_master",
          masterDatabaseHit:
            trimString(product?.scanDataSource) ===
            "supplement_products_master",
          resultStatus: "no_ingredients",
          success: true,
        });

        return get();
      }

      if (isVerifiedMasterBarcodeProduct(product)) {
        await recordSuccessfulScan(extractionSource || "catalog");
        set(() => ({
          status: "success",
          error: null,
          scanSessionId: nextScanSessionId,
          scanRequestId,
          barcode: nextBarcode,
          barcodeType: nextBarcodeType,
          product,
          ingredients,
          matchedIngredients: [],
          matches: [],
          unmatchedIngredients: [],
          photoRescueStatus: "idle",
          photoRescueError: null,
          photoRescueRevision: getPhotoImprovementRevision(product),
          extractionSource,
          extractionConfidence: null,
        }));
        logScanTiming(scanRequestId, "scanner_state_updated", {
          status: "success",
          ingredientMatchingDeferred: true,
        });
        queueDeferredVerifiedMasterIngredientMatching({
          product,
          ingredients,
          barcode: nextBarcode,
          scanRequestId,
          scanSessionId: nextScanSessionId,
          get,
          set,
        });

        finishClientProcessing({
          ingredientCount: ingredients.length,
          resultStatus: "success",
          success: true,
        });
        finishScanResolution({
          cacheStatus: "hit",
          masterDatabaseHit: true,
          resultStatus: "success",
          success: true,
        });

        return get();
      }

      logScanTiming(scanRequestId, "subsequent_database_query_started", {
        query: "ingredient_match_catalog",
      });
      const catalogRows = await fetchIngredientMatchCatalog();
      logScanTiming(scanRequestId, "subsequent_database_query_completed", {
        query: "ingredient_match_catalog",
        rowCount: catalogRows.length,
      });
      const { matchedIngredients, matches, unmatchedIngredients } =
        matchIngredientsToCatalog(ingredients, catalogRows, {
          scanRequestId,
          logTiming: logScanTiming,
        });

      await recordSuccessfulScan(extractionSource === "dsld" ? "dsld" : "provider");
      set(() => ({
        status: "success",
        error: null,
        scanSessionId: nextScanSessionId,
        scanRequestId,
        barcode: nextBarcode,
        barcodeType: nextBarcodeType,
        product,
        ingredients,
        matchedIngredients,
        matches,
        unmatchedIngredients,
        photoRescueStatus: "idle",
        photoRescueError: null,
        photoRescueRevision: getPhotoImprovementRevision(product),
        extractionSource,
        extractionConfidence: null,
      }));
      logScanTiming(scanRequestId, "scanner_state_updated", {
        status: "success",
        matchedIngredientCount: matchedIngredients.length,
        unmatchedIngredientCount: unmatchedIngredients.length,
      });
      if (
        trimString(product?.scanDataSource) === "supplement_products_master" &&
        trimString(product?.productId) &&
        unmatchedIngredients.length
      ) {
        queueMissingActiveIngredients({
          productId: product.productId,
          ingredients: unmatchedIngredients,
        }).catch(() => {
          logBuildAwareDiagnostic(
            "warn",
            "[scanner] failed to queue missing active ingredients",
            {
              developmentDetails: { reason: "unexpected_queue_error" },
            },
          );
        });
      }

      finishClientProcessing({
        ingredientCount: ingredients.length,
        resultStatus: "success",
        success: true,
      });
      finishScanResolution({
        externalEnrichment:
          trimString(product?.scanDataSource) !==
          "supplement_products_master",
        masterDatabaseHit:
          trimString(product?.scanDataSource) ===
          "supplement_products_master",
        resultStatus: "success",
        success: true,
      });

      return get();
    } catch (error) {
      const normalized = normalizeBarcodeScanFailure(error);
      // A product that wasn't found can be added with photos as the same
      // scan, so its held scan is kept and the server is asked to make that
      // free (a genuine miss doesn't cost a scan). Other failures return it
      // now.
      if (normalized.status !== "not_found") {
        releaseBarcodeScan(scanOperationId);
      } else {
        trackScanRecovery();
      }

      set(() => ({
        status: normalized.status,
        error: normalized.error,
        scanSessionId: nextScanSessionId,
        scanRequestId,
        latencyTraceId: latencyTrace.traceId,
        barcode: nextBarcode,
        barcodeType: nextBarcodeType,
        product: null,
        ingredients: [],
        matchedIngredients: [],
        matches: [],
        unmatchedIngredients: [],
        photoRescueStatus: "idle",
        photoRescueError: null,
        extractionSource: null,
        extractionConfidence: null,
      }));
      logScanTiming(scanRequestId, "scanner_state_updated", {
        status: normalized.status,
      });
      finishScanResolution({
        externalEnrichment: isRetailBarcodeType(nextBarcodeType),
        masterDatabaseHit: false,
        resultStatus: normalized.status,
        success: false,
        error,
      });

      return null;
    }
  },

  enhanceScanWithPhotos: async ({
    expectedAccountId,
    scanSessionId,
    ingredientsPhoto,
    latencyTraceId,
    productPhoto,
  }) => {
    const latencyTrace = createLatencyTrace({
      traceId:
        trimString(latencyTraceId) || createLatencyTraceId("photo_improvement"),
      flow: "photo_improvement",
      action: "improve_with_photos",
    });
    const finishStoreProcessing = latencyTrace.start(
      "client_store_processing_total",
    );
    const currentState = get();
    const requestedScanSessionId = Number.parseInt(
      String(scanSessionId ?? ""),
      10,
    );

    if (
      !Number.isFinite(requestedScanSessionId) ||
      requestedScanSessionId !== currentState.scanSessionId
    ) {
      const error = new Error(
        "That scan is no longer active. Please rescan the barcode and try again.",
      );
      error.category = SCANNER_FAILURE_CATEGORIES.expiredScanSession;
      error.code = "expired_scan_session";

      set(() => ({
        photoRescueStatus: "error",
        photoRescueError: normalizePhotoRescueFailure(error),
      }));

      finishStoreProcessing({ success: false, error });

      throw error;
    }

    const ingredientsImage = trimString(ingredientsPhoto);
    const productImage = trimString(productPhoto);

    if (!ingredientsImage || !productImage) {
      const error = new Error("Both photos are required to improve this scan.");
      error.category = SCANNER_FAILURE_CATEGORIES.backendValidationFailure;
      error.code = "missing_photo_payload";

      set(() => ({
        photoRescueStatus: "error",
        photoRescueError: normalizePhotoRescueFailure(error),
      }));

      finishStoreProcessing({ success: false, error });

      throw error;
    }

    // Improving a product opened from its page (not straight after a barcode
    // scan) is a new photo scan; retries of it reuse the same operation.
    const scanOperationId =
      currentState.scanOperationId || createScanOperationId();
    // Adding a product the barcode scan didn't find: make sure the server has
    // had the chance to grant the free recovery before the photos are sent,
    // so it isn't charged as a second scan.
    if (
      currentState.scanOperationId &&
      (currentState.status === "not_found" ||
        currentState.status === "no_ingredients")
    ) {
      const recovery = await requestScanRecovery({
        operationId: currentState.scanOperationId,
        barcode: currentState.barcode,
        barcodeType: currentState.barcodeType,
      });
      // This month's free additions are used up. The server released the
      // scan uncharged and won't accept photos for it, so nothing is sent:
      // the addition is never quietly turned into a charged scan.
      if (recovery?.status === "recovery_limit") {
        const error = createScannerFailure({
          category: SCANNER_FAILURE_CATEGORIES.backendValidationFailure,
          code: "scan_recovery_limit",
          message:
            "You've reached this month's limit for adding products SUPPRO couldn't find. This scan didn't use one of your free scans.",
        });
        set(() => ({
          recovery,
          photoRescueStatus: "error",
          photoRescueError: normalizePhotoRescueFailure(error),
        }));
        finishStoreProcessing({ success: false, error });
        throw error;
      }
    }

    set(() => ({
      scanOperationId,
      photoRescueStatus: "processing",
      photoRescueError: null,
    }));

    try {
      logDevelopmentDiagnostic("info", "[scanner-photo-rescue] submitting", {
        hasExistingProductId: Boolean(
          trimString(currentState.product?.productId),
        ),
      });

      const extraction = await scanSupplementPhotos(
        {
          scanSessionId: String(requestedScanSessionId),
          barcode: currentState.barcode,
          barcodeType: currentState.barcodeType,
          productId: trimString(currentState.product?.productId) || undefined,
          currentProduct: currentState.product,
          ingredientsImage,
          productImage,
          scanOperationId,
        },
        { telemetry: latencyTrace, expectedAccountId },
      );

      const finishAfterEdge = latencyTrace.start(
        "client_store_processing_after_edge_return",
      );
      const ingredients = extractIngredientCandidatesFromList(
        extraction.ingredients,
      );

      if (extraction.isSupplement === false) {
        throw createScannerFailure({
          category: SCANNER_FAILURE_CATEGORIES.aiExtractionFailure,
          code: "ai_extraction_failed",
          message:
            extraction.message ||
            "We couldn't confirm from those photos that this product is a supplement.",
        });
      }

      if (extraction.wroteCanonicalData && !trimString(extraction.productId)) {
        throw createScannerFailure({
          category: SCANNER_FAILURE_CATEGORIES.backendValidationFailure,
          code: "missing_canonical_product",
          message:
            "Photo rescue finished without returning a canonical supplement product.",
        });
      }

      let matchedIngredients = [];
      let matches = [];
      let unmatchedIngredients = ingredients;

      if (ingredients.length) {
        try {
          const catalogRows = await fetchIngredientMatchCatalog();
          const nextMatches = matchIngredientsToCatalog(
            ingredients,
            catalogRows,
          );
          matchedIngredients = nextMatches.matchedIngredients;
          matches = nextMatches.matches;
          unmatchedIngredients = nextMatches.unmatchedIngredients;
        } catch (matchError) {
          logBuildAwareDiagnostic(
            "warn",
            "[scanner-photo-rescue] ingredient catalog matching failed",
            {
              developmentDetails: {
                message:
                  typeof matchError?.message === "string"
                    ? matchError.message
                    : "Unknown error",
              },
            },
          );

          if (!extraction.wroteCanonicalData) {
            throw matchError;
          }
        }
      }

      if (!extraction.wroteCanonicalData && !ingredients.length) {
        throw createScannerFailure({
          category: SCANNER_FAILURE_CATEGORIES.aiExtractionFailure,
          code: "ai_extraction_failed",
          message:
            "We couldn't read any usable supplement ingredients from those photos.",
        });
      }

      const stateBeforeApply = get();
      const previousRevision = Math.max(
        Number.isSafeInteger(stateBeforeApply.photoRescueRevision)
          ? Math.max(0, stateBeforeApply.photoRescueRevision)
          : 0,
        getPhotoImprovementRevision(stateBeforeApply.product),
      );
      const resultRevision =
        Number.isSafeInteger(extraction.committedRevision) &&
        extraction.committedRevision > previousRevision
          ? extraction.committedRevision
          : previousRevision + 1;
      const previousHydrationKey = buildScanResultHydrationKey({
        scanRequestId: stateBeforeApply.scanRequestId,
        productId: stateBeforeApply.product?.productId,
        scanSessionId: requestedScanSessionId,
        resultRevision: previousRevision,
      });
      invalidateScanResultHydration(previousHydrationKey);

      set(() => ({
        status: "success",
        error: null,
        product: buildPhotoRescueProduct({
          barcode: currentState.barcode,
          currentProduct: currentState.product,
          productId: extraction.productId,
          displayName: extraction.displayName,
          productName: extraction.productName,
          ingredients: extraction.ingredients,
          servingSizeText: extraction.servingSizeText,
          wroteCanonicalData: extraction.wroteCanonicalData,
          resultRevision,
          acceptedAttemptId: extraction.acceptedAttemptId,
        }),
        ingredients,
        matchedIngredients,
        matches,
        unmatchedIngredients,
        photoRescueStatus: "success",
        photoRescueError: null,
        photoRescueRevision: resultRevision,
        extractionSource: extraction.source || "photo_rescue",
        extractionConfidence: Number.isFinite(
          extraction.classificationConfidence,
        )
          ? extraction.classificationConfidence
          : Number.isFinite(extraction.confidence)
            ? extraction.confidence
            : null,
      }));

      logDevelopmentDiagnostic("info", "[scanner-photo-rescue] completed", {
        createdProduct: extraction.createdProduct,
        wroteCanonicalData: extraction.wroteCanonicalData,
        unmatchedIngredientCount: unmatchedIngredients.length,
      });
      finishAfterEdge({
        ingredientCount: ingredients.length,
        resultStatus: "usable",
        success: true,
      });
      finishStoreProcessing({ resultStatus: "success", success: true });
      return get();
    } catch (error) {
      const normalized = normalizePhotoRescueFailure(error);

      set(() => ({
        photoRescueStatus: "error",
        photoRescueError: normalized,
      }));

      finishStoreProcessing({ success: false, error });

      throw normalized;
    }
  },
}));
