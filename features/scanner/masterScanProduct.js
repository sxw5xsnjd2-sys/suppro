// The scan result for a supplement_products_master row. Pure module shared by
// the app (src/data/getLocalBarcodeScanProduct.js) and scan-barcode's
// "resolve" action (Deno), so both build the same product from the same row.
// Imports are relative with extensions for Deno.
import { normalizeIngredientDose } from "../supplements/doseNormalization.js";

// The columns both sides read for a scan.
export const MASTER_SCAN_PRODUCT_COLUMNS =
  "product_id, barcode, display_name, active_ingredients_json, serving_size_text, image_url, image_source_url, image_provider, verification_status, photo_improvement_revision";

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeMasterVerificationStatus(value) {
  const status = trimString(value);
  return status || "verified";
}

function getProvisionalSourceFromVerificationStatus(verificationStatus) {
  if (verificationStatus === "ean_search_unverified") {
    return "ean_search";
  }

  if (verificationStatus === "go_upc_unverified") {
    return "go_upc";
  }

  return null;
}

export function isProvisionalMasterVerificationStatus(verificationStatus) {
  return Boolean(getProvisionalSourceFromVerificationStatus(verificationStatus));
}

export function getSupplementMasterSourceStatusVerbose(verificationStatus) {
  const provisionalSource =
    getProvisionalSourceFromVerificationStatus(verificationStatus);

  return provisionalSource
    ? `supplement_products_master_${provisionalSource}_unverified`
    : "supplement_products_master";
}

export function getMasterIngredientDisplayName(ingredient) {
  if (typeof ingredient === "string") {
    return trimString(ingredient);
  }

  if (!ingredient || typeof ingredient !== "object") {
    return "";
  }

  const normalizedDose = normalizeIngredientDose(ingredient, {
    allowDisplayParsing: true,
  });
  const name = normalizedDose.ingredientName || trimString(ingredient.name);

  if (!name) {
    return "";
  }

  if (normalizedDose.displayText) {
    return `${name} ${normalizedDose.displayText}`;
  }

  return name;
}

export function extractMasterIngredients(activeIngredientsJson) {
  if (!Array.isArray(activeIngredientsJson)) {
    return [];
  }

  const seen = new Set();
  const ingredients = [];

  activeIngredientsJson.forEach((item) => {
    const ingredient =
      item && typeof item === "object"
        ? (() => {
            const normalizedDose = normalizeIngredientDose(item, {
              allowDisplayParsing: true,
            });
            return {
              name: normalizedDose.ingredientName || trimString(item.name),
              dosageValue: normalizedDose.value,
              dosageUnit: normalizedDose.unit,
              dosageOriginalText: normalizedDose.dosageOriginalText,
              dosageDisplay: normalizedDose.displayText,
              chemicalForm: trimString(item.chemicalForm ?? item.chemical_form) || null,
              amountBasis: normalizedDose.amountBasis,
              doseConfidence: normalizedDose.doseConfidence,
              doseReviewReason: normalizedDose.doseReviewReason,
              normalizedDose,
            };
          })()
        : trimString(item);
    const key = getMasterIngredientDisplayName(ingredient).toLowerCase();

    if (!key || seen.has(key)) {
      return;
    }

    seen.add(key);
    ingredients.push(ingredient);
  });

  return ingredients;
}

function photoImprovementRevision(row) {
  return Number.isSafeInteger(Number(row?.photo_improvement_revision))
    ? Math.max(0, Number(row.photo_improvement_revision))
    : 0;
}

// The first row in candidate order, as the app has always chosen it.
export function selectMasterRowByCandidates(rows, barcodeCandidates) {
  return (barcodeCandidates ?? [])
    .map((candidate) =>
      (rows ?? []).find((row) => trimString(row?.barcode) === candidate),
    )
    .find(Boolean) ?? null;
}

export function buildMasterScanProduct(row, normalizedBarcode) {
  if (!row?.product_id) {
    return null;
  }

  const masterIngredients = extractMasterIngredients(row.active_ingredients_json);
  const verificationStatus = normalizeMasterVerificationStatus(
    row.verification_status,
  );
  const revision = photoImprovementRevision(row);

  return {
    barcode: trimString(row.barcode) || normalizedBarcode,
    productId: trimString(row.product_id) || null,
    productName: trimString(row.display_name) || "Scanned supplement",
    ingredientsText:
      masterIngredients.length > 0
        ? masterIngredients
            .map((item) => getMasterIngredientDisplayName(item))
            .join(", ")
        : "",
    sourceIngredients: masterIngredients,
    sourceStatus: 1,
    sourceStatusVerbose: getSupplementMasterSourceStatusVerbose(verificationStatus),
    scanDataSource: "supplement_products_master",
    servingSizeText: trimString(row.serving_size_text) || null,
    imageUrl: trimString(row.image_url) || null,
    imageSourceUrl: trimString(row.image_source_url) || null,
    imageProvider: trimString(row.image_provider) || null,
    verificationStatus,
    photoImprovementRevision: revision,
    photo_improvement_revision: revision,
    hasIncompleteDetails: isProvisionalMasterVerificationStatus(verificationStatus),
  };
}
