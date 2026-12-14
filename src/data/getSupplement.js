import {
  extractIngredientCandidatesFromList,
  matchIngredientsToCatalog,
} from "@/features/scanner/ingredientMatching";
import {
  CATALOG_TYPES,
  createSupplementProductCatalogId,
  getCatalogEntityId,
  getCatalogType,
} from "@/features/supplements/catalog";
import { normalizeIngredientDose } from "@/features/supplements/doseNormalization";
import { supabase } from "@src/lib/supabase";
import {
  buildLinkedSupplementPayload,
  buildSupplementReferenceItems,
} from "./buildLinkedSupplementPayload";
import { fetchIngredientMatchCatalog } from "./getIngredientMatchCatalog";
import { fetchSupplementEvidenceById } from "./premiumContentApi";
import { logScanTiming } from "@/features/scanner/scanTiming";

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function logPhotoRegressionHydration({
  barcode,
  photoAttemptId,
  activeIngredients,
}) {
  if (
    typeof __DEV__ === "undefined" ||
    !__DEV__ ||
    trimString(barcode) !== "0616612990570"
  ) {
    return;
  }

  const ingredients = Array.isArray(activeIngredients)
    ? activeIngredients
    : [];
  console.info("[photo-improvement-regression] canonical_hydration", {
    photoAttemptId: trimString(photoAttemptId) || null,
    hydratedRowCount: ingredients.length,
    normalizedIngredientNames: ingredients
      .map((ingredient) =>
        trimString(
          ingredient?.normalizedDose?.ingredientName ||
            ingredient?.ingredientName ||
            ingredient?.ingredientRaw,
        ),
      )
      .filter(Boolean),
    finalDosePresentation: ingredients.map((ingredient) => ({
      normalizedIngredientName: trimString(
        ingredient?.normalizedDose?.ingredientName ||
          ingredient?.ingredientName ||
          ingredient?.ingredientRaw,
      ),
      originalDoseText:
        trimString(ingredient?.normalizedDose?.dosageOriginalText) || null,
      parsedCoefficient: ingredient?.normalizedDose?.cfuCoefficient ?? null,
      multiplierToken: ingredient?.normalizedDose?.cfuMultiplierToken ?? null,
      multiplierValue: ingredient?.normalizedDose?.cfuMultiplierValue ?? null,
      finalNumericCfuValue:
        ingredient?.normalizedDose?.unit === "CFU"
          ? ingredient.normalizedDose.value
          : null,
      canonicalUnit: ingredient?.normalizedDose?.unit ?? null,
      amountBasis: ingredient?.normalizedDose?.amountBasis ?? null,
      confidence: ingredient?.normalizedDose?.doseConfidence ?? null,
      reviewReason: ingredient?.normalizedDose?.doseReviewReason ?? null,
      doseDisplay:
        trimString(ingredient?.normalizedDose?.presentation?.displayText) ||
        null,
      doseStatus:
        trimString(ingredient?.normalizedDose?.presentation?.statusLabel) ||
        null,
      scoringValue: null,
      scoringStatus: null,
    })),
  });
}

function dedupeByKey(items, getKey) {
  const seen = new Set();

  return (items ?? []).filter((item) => {
    const key = getKey(item);

    if (!key || seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function buildProductIngredientKey(match) {
  return [
    trimString(match?.catalogId),
    trimString(match?.ingredientRaw).toLowerCase(),
    match?.dosageValue ?? "",
    trimString(match?.dosageUnit),
    trimString(match?.dosageDisplay),
    trimString(match?.chemicalForm),
    trimString(match?.amountBasis),
  ].join("|");
}

function normalizeIngredientComparisonName(value) {
  return trimString(value)
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

function buildProductIngredientDisplayDedupKey(match) {
  const catalogId = trimString(match?.catalogId);
  const ingredientName =
    normalizeIngredientComparisonName(
      match?.ingredientRaw || match?.ingredientName || match?.catalogName
    ) || "";
  const normalizedDose = normalizeDoseForComparison(
    match?.dosageValue,
    match?.dosageUnit
  );
  const normalizedUnit = trimString(match?.dosageUnit).toLowerCase();
  const chemicalForm = normalizeIngredientComparisonName(match?.chemicalForm);

  return [
    catalogId,
    ingredientName,
    Number.isFinite(normalizedDose) ? normalizedDose : "",
    normalizedUnit,
    chemicalForm,
  ].join("|");
}

function normalizeDoseForComparison(value, unit) {
  const doseValue = Number(value);
  const normalizedUnit = trimString(unit).toLowerCase();

  if (!Number.isFinite(doseValue)) {
    return null;
  }

  if (["g", "gram", "grams"].includes(normalizedUnit)) {
    return doseValue * 1000;
  }

  if (["mg", "milligram", "milligrams"].includes(normalizedUnit)) {
    return doseValue;
  }

  if (["mcg", "ug", "µg", "μg"].includes(normalizedUnit)) {
    return doseValue / 1000;
  }

  return doseValue;
}

function getActiveEquivalentPreferenceScore(match) {
  const ingredientName = normalizeIngredientComparisonName(match?.ingredientRaw);
  const catalogName = normalizeIngredientComparisonName(match?.catalogName);

  let score = 0;

  if (catalogName && ingredientName === catalogName) {
    score += 100;
  }

  if (Number.isFinite(Number(match?.dosageValue))) {
    score += 10;
  }

  return score;
}

function shouldReplaceDuplicateIngredient(existing, next) {
  const existingScore = getActiveEquivalentPreferenceScore(existing);
  const nextScore = getActiveEquivalentPreferenceScore(next);

  if (nextScore !== existingScore) {
    return nextScore > existingScore;
  }

  const existingDose = normalizeDoseForComparison(
    existing?.dosageValue,
    existing?.dosageUnit
  );
  const nextDose = normalizeDoseForComparison(next?.dosageValue, next?.dosageUnit);

  if (
    Number.isFinite(existingDose) &&
    Number.isFinite(nextDose) &&
    nextDose !== existingDose
  ) {
    return nextDose < existingDose;
  }

  return false;
}

function dedupeProductIngredientsForDisplay(matches) {
  const bestByKey = new Map();

  (matches ?? []).forEach((match) => {
    const key = buildProductIngredientDisplayDedupKey(match);

    if (!key) {
      return;
    }

    const existing = bestByKey.get(key);
    if (!existing || shouldReplaceDuplicateIngredient(existing, match)) {
      bestByKey.set(key, match);
    }
  });

  return Array.from(bestByKey.values());
}

function buildProductIngredientMatch(row, supplementNameById) {
  const supplementId = trimString(row?.canonical_supplement_id);
  const canonicalName = trimString(row?.canonical_name);
  const linkedSupplementName = trimString(supplementNameById.get(supplementId));
  const ingredientName = canonicalName || linkedSupplementName || "Active ingredient";
  const normalizedDose = normalizeIngredientDose({
    ...row,
    ingredientName,
  });
  const normalizedIngredientName =
    normalizedDose.ingredientName || ingredientName;

  return {
    catalogId: supplementId || null,
    catalogName: linkedSupplementName || "",
    ingredientName: normalizedIngredientName,
    ingredientRaw: normalizedIngredientName,
    classification: "active",
    matchType: supplementId ? "linked" : "product_active_ingredient",
    score: 100,
    verified: Boolean(supplementId),
    sourceTable: "product_active_ingredients",
    dosageValue: normalizedDose.value,
    dosageUnit: normalizedDose.unit,
    dosageOriginalText: normalizedDose.dosageOriginalText,
    dosageDisplay: normalizedDose.displayText,
    chemicalForm: trimString(row?.chemical_form) || null,
    amountBasis: normalizedDose.amountBasis,
    doseConfidence: normalizedDose.doseConfidence,
    doseReviewReason: normalizedDose.doseReviewReason,
    normalizedDose,
  };
}

function attachSupplementReferenceItems(row) {
  return {
    ...row,
    referenceItems: buildSupplementReferenceItems(row?.supplement_benefits),
  };
}

// Free columns only. Detailed evidence (supplements.evidence and every
// supplement_benefits row) is Premium and comes from premium-content when a
// caller passes includeEvidence (see mergePremiumEvidence).
const SUPPLEMENT_SELECT = `
  id,
  name,
  status,
  what_is_it,
  how_does_it_work,
  how_to_use,
  why_use_it,
  side_effects,
  risks_and_interactions,
  who_might_benefit,
  evidence_score,
  recommended_dose_status,
  recommended_dose_json,
  dose_scoring_profile_json
`;

// Adds evidence and benefit rows to supplement rows for Premium members. If
// the server refuses (not Premium) or is unreachable, rows stay free-only.
async function mergePremiumEvidence(rows, includeEvidence) {
  if (!includeEvidence || !rows?.length) return rows;
  try {
    const evidenceById = await fetchSupplementEvidenceById(
      rows.map((row) => row?.id)
    );
    return rows.map((row) => {
      const evidence = evidenceById.get(row?.id);
      return evidence
        ? {
            ...row,
            evidence: evidence.evidence ?? null,
            supplement_benefits: Array.isArray(evidence.supplement_benefits)
              ? evidence.supplement_benefits
              : [],
          }
        : row;
    });
  } catch (error) {
    console.warn("Failed to load Premium evidence", error?.code ?? error);
    return rows;
  }
}

const PRODUCT_ACTIVE_INGREDIENTS_SELECT = `
  canonical_supplement_id,
  canonical_name,
  ingredient_type,
  dosage_value,
  dosage_unit,
  dosage_original_text,
  chemical_form,
  amount_basis,
  dose_confidence,
  dose_review_reason
`;

async function getOffProductBarcode(productId, scanRequestId) {
  const cleanProductId = trimString(productId);
  if (!cleanProductId) {
    return null;
  }

  logScanTiming(scanRequestId, "result_database_query_started", {
    query: "off_products_barcode_by_product_id",
  });
  const { data, error } = await supabase
    .from("off_products")
    .select("barcode")
    .eq("id", cleanProductId)
    .maybeSingle();

  if (error) {
    console.warn("Failed to load off product barcode", error);
    return null;
  }

  logScanTiming(scanRequestId, "result_database_query_completed", {
    query: "off_products_barcode_by_product_id",
    found: Boolean(data),
  });
  return trimString(data?.barcode) || null;
}

export async function getSupplementsByIds(
  ids,
  {
    scanRequestId,
    query = "supplements_by_ids",
    telemetry,
    includeEvidence = false,
  } = {},
) {
  const cleanIds = Array.from(
    new Set((ids ?? []).map((id) => trimString(id)).filter(Boolean))
  );

  if (cleanIds.length === 0) {
    return [];
  }

  logScanTiming(scanRequestId, "result_database_query_started", { query });
  const finishQuery = telemetry?.start?.("database_linked_supplement_query", {
    provider: "supabase",
  });
  const { data, error } = await supabase
    .from("supplements")
    .select(SUPPLEMENT_SELECT)
    .in("status", ["approved", "pending"])
    .in("id", cleanIds);

  if (error) {
    finishQuery?.({ success: false, error });
    console.error(error);
    return [];
  }

  finishQuery?.({ rowCount: data?.length ?? 0, success: true });

  logScanTiming(scanRequestId, "result_database_query_completed", {
    query,
    rowCount: data?.length ?? 0,
  });
  const rows = await mergePremiumEvidence(data ?? [], includeEvidence);
  return rows.map((row) => ({
    ...attachSupplementReferenceItems(row),
    verified: row?.status === "approved",
    catalogType: CATALOG_TYPES.ACTIVE_INGREDIENT,
  }));
}

async function loadSupplementProductIngredientSets(
  catalogId,
  { scanRequestId, telemetry, includeEvidence = false } = {},
) {
  const productId = getCatalogEntityId(catalogId);
  if (!productId) {
    return {
      activeIngredients: [],
      linkedIngredients: [],
      supplementRows: [],
    };
  }

  logScanTiming(scanRequestId, "result_database_query_started", {
    query: "product_active_ingredients_by_product_id",
  });
  const finishIngredientLinks = telemetry?.start?.(
    "database_ingredient_link_query",
    { provider: "supabase" },
  );
  const { data, error } = await supabase
    .from("product_active_ingredients")
    .select(PRODUCT_ACTIVE_INGREDIENTS_SELECT)
    .eq("product_id", productId)
    .eq("ingredient_type", "active")
    .order("canonical_name", { ascending: true })
    .order("dosage_value", { ascending: true, nullsFirst: false })
    .order("dosage_original_text", { ascending: true });

  if (error) {
    finishIngredientLinks?.({ success: false, error });
    console.error("Failed to load product active ingredients", error);
    return {
      activeIngredients: [],
      linkedIngredients: [],
      supplementRows: [],
    };
  }
  finishIngredientLinks?.({ rowCount: data?.length ?? 0, success: true });
  logScanTiming(scanRequestId, "result_database_query_completed", {
    query: "product_active_ingredients_by_product_id",
    rowCount: data?.length ?? 0,
  });

  const supplementRows = await getSupplementsByIds(
    (data ?? []).map((row) => row?.canonical_supplement_id),
    {
      scanRequestId,
      query: "linked_supplements_by_ids",
      telemetry,
      includeEvidence,
    },
  );
  const supplementNameById = new Map(
    supplementRows.map((row) => [row.id, row.name])
  );

  const activeIngredients = dedupeProductIngredientsForDisplay(
    dedupeByKey(
      (data ?? [])
        .map((row) => buildProductIngredientMatch(row, supplementNameById))
        .filter((match) => trimString(match.ingredientName)),
      buildProductIngredientKey
    )
  );

  const linkedIngredients = dedupeByKey(
    activeIngredients.filter((match) => trimString(match.catalogId)),
    (match) => trimString(match.catalogId)
  );

  return {
    activeIngredients,
    linkedIngredients,
    supplementRows,
  };
}

async function loadMasterJsonIngredientSets(
  activeIngredientsJson,
  { scanRequestId, includeEvidence = false } = {},
) {
  if (
    !Array.isArray(activeIngredientsJson) ||
    activeIngredientsJson.length === 0
  ) {
    return {
      activeIngredients: [],
      linkedIngredients: [],
      supplementRows: [],
    };
  }

  const candidates = extractIngredientCandidatesFromList(
    activeIngredientsJson,
    { scanRequestId, logTiming: logScanTiming },
  );
  if (candidates.length === 0) {
    return {
      activeIngredients: [],
      linkedIngredients: [],
      supplementRows: [],
    };
  }

  logScanTiming(scanRequestId, "result_database_query_started", {
    query: "ingredient_match_catalog_fallback",
  });
  const catalogRows = await fetchIngredientMatchCatalog();
  logScanTiming(scanRequestId, "result_database_query_completed", {
    query: "ingredient_match_catalog_fallback",
    rowCount: catalogRows.length,
  });
  const { matchedIngredients } = matchIngredientsToCatalog(
    candidates,
    catalogRows,
    { scanRequestId, logTiming: logScanTiming },
  );
  const activeIngredients =
    dedupeProductIngredientsForDisplay(matchedIngredients);
  const linkedIngredients = dedupeByKey(
    activeIngredients.filter((match) => trimString(match.catalogId)),
    (match) => trimString(match.catalogId)
  );
  const supplementRows = await getSupplementsByIds(
    linkedIngredients.map((match) => match.catalogId),
    {
      scanRequestId,
      query: "fallback_linked_supplements_by_ids",
      includeEvidence,
    },
  );

  return {
    activeIngredients,
    linkedIngredients,
    supplementRows,
  };
}

export async function getSupplementProductActiveIngredients(catalogId) {
  const { activeIngredients } = await loadSupplementProductIngredientSets(
    catalogId
  );
  return activeIngredients;
}

export async function getSupplementProductLinkedIngredients(
  catalogId,
  options = {},
) {
  const { linkedIngredients } = await loadSupplementProductIngredientSets(
    catalogId,
    options,
  );
  return linkedIngredients;
}

async function getActiveIngredientById(catalogId, { includeEvidence = false } = {}) {
  const cleanId = getCatalogEntityId(catalogId);
  if (!cleanId) {
    return null;
  }

  const { data, error } = await supabase
    .from("supplements")
    .select(SUPPLEMENT_SELECT)
    .eq("id", cleanId)
    .in("status", ["approved", "pending"])
    .maybeSingle();

  if (error) {
    console.error(error);
    return null;
  }

  if (!data) {
    return null;
  }

  const [row] = await mergePremiumEvidence([data], includeEvidence);
  return {
    ...attachSupplementReferenceItems(row),
    verified: row?.status === "approved",
    catalogType: CATALOG_TYPES.ACTIVE_INGREDIENT,
  };
}

async function getSupplementProductById(
  catalogId,
  fallbackName,
  { scanRequestId, includeEvidence = false } = {},
) {
  const productId = getCatalogEntityId(catalogId);
  if (!productId) {
    return null;
  }

  logScanTiming(scanRequestId, "result_database_query_started", {
    query: "supplement_products_master_by_product_id",
  });
  const { data, error } = await supabase
    .from("supplement_products_master")
    .select(
      "product_id, barcode, display_name, active_ingredients_json, serving_size_text, image_url, image_thumbnail_url, image_source_url, image_provider, image_query, image_confidence, image_status, image_error, image_manual_override, image_last_checked_at, verification_status, photo_improvement_revision, photo_improvement_accepted_attempt_id"
    )
    .eq("product_id", productId)
    .maybeSingle();

  if (error) {
    console.error("Failed to load supplement product", error);
    return null;
  }
  logScanTiming(scanRequestId, "result_database_query_completed", {
    query: "supplement_products_master_by_product_id",
    found: Boolean(data),
  });

  if (!data) {
    return null;
  }

  let { activeIngredients, linkedIngredients, supplementRows } =
    await loadSupplementProductIngredientSets(catalogId, {
      scanRequestId,
      includeEvidence,
    });
  // Add to Stack needs these rows; the listing fallback below is display-only.
  const hasLinkedIngredientRows = linkedIngredients.length > 0;
  if (
    activeIngredients.length === 0 &&
    linkedIngredients.length === 0 &&
    Array.isArray(data?.active_ingredients_json) &&
    data.active_ingredients_json.length > 0
  ) {
    ({ activeIngredients, linkedIngredients, supplementRows } =
      await loadMasterJsonIngredientSets(data.active_ingredients_json, {
        scanRequestId,
        includeEvidence,
      }));
  }

  const supplementsByCatalogId = new Map(
    supplementRows.map((row) => [row.id, row])
  );
  const displayName =
    trimString(data?.display_name) || trimString(fallbackName) || "Supplement";
  const barcode =
    trimString(data?.barcode) ||
    (await getOffProductBarcode(data.product_id, scanRequestId));
  const verificationStatus =
    trimString(data?.verification_status) || "verified";
  logPhotoRegressionHydration({
    barcode,
    photoAttemptId: data?.photo_improvement_accepted_attempt_id,
    activeIngredients,
  });

  return {
    ...buildLinkedSupplementPayload({
      id: createSupplementProductCatalogId(data.product_id),
      name: displayName,
      verified: false,
      catalogType: CATALOG_TYPES.SUPPLEMENT_PRODUCT,
      matchedIngredients: linkedIngredients,
      displayIngredients: activeIngredients,
      servingSizeText: trimString(data?.serving_size_text) || null,
      supplementsByCatalogId,
    }),
    productId: String(data.product_id),
    product_id: String(data.product_id),
    hasLinkedIngredientRows,
    display_name: displayName,
    active_ingredients_json: Array.isArray(data?.active_ingredients_json)
      ? data.active_ingredients_json
      : null,
    barcode,
    image_url: trimString(data?.image_url) || null,
    image_thumbnail_url: trimString(data?.image_thumbnail_url) || null,
    image_source_url: trimString(data?.image_source_url) || null,
    image_provider: trimString(data?.image_provider) || null,
    image_query: trimString(data?.image_query) || null,
    image_confidence: Number.isFinite(Number(data?.image_confidence))
      ? Number(data.image_confidence)
      : null,
    image_status: trimString(data?.image_status) || "missing",
    image_error: trimString(data?.image_error) || null,
    image_manual_override: Boolean(data?.image_manual_override),
    image_last_checked_at: trimString(data?.image_last_checked_at) || null,
    verification_status: verificationStatus,
    verificationStatus,
    photo_improvement_revision: Number.isSafeInteger(
      Number(data?.photo_improvement_revision)
    )
      ? Math.max(0, Number(data.photo_improvement_revision))
      : 0,
    photoImprovementRevision: Number.isSafeInteger(
      Number(data?.photo_improvement_revision)
    )
      ? Math.max(0, Number(data.photo_improvement_revision))
      : 0,
    photoImprovementAcceptedAttemptId:
      trimString(data?.photo_improvement_accepted_attempt_id) || null,
    scanDetailsIncomplete:
      verificationStatus === "go_upc_unverified" ||
      verificationStatus === "ean_search_unverified",
    ingredient_count: activeIngredients.length,
  };
}

export async function getSupplementById(
  supplementId,
  fallbackName,
  options = {},
) {
  const catalogType = getCatalogType(supplementId);
  if (
    catalogType === CATALOG_TYPES.CUSTOM ||
    catalogType === CATALOG_TYPES.LEGACY_CUSTOM
  ) {
    return null;
  }

  if (catalogType === CATALOG_TYPES.SUPPLEMENT_PRODUCT) {
    return getSupplementProductById(supplementId, fallbackName, options);
  }

  return getActiveIngredientById(supplementId, options);
}
