import { catalogueBarcodeCandidates } from "../../supabase/functions/_shared/barcode-identity.js";
import { supabase } from "@src/lib/supabase";
import { logScanTiming } from "@/features/scanner/scanTiming";
import {
  buildMasterScanProduct,
  extractMasterIngredients,
  getMasterIngredientDisplayName as getIngredientDisplayName,
  getSupplementMasterSourceStatusVerbose,
  isProvisionalMasterVerificationStatus as isProvisionalVerificationStatus,
  MASTER_SCAN_PRODUCT_COLUMNS,
  normalizeMasterVerificationStatus as normalizeVerificationStatus,
  selectMasterRowByCandidates,
} from "@/features/scanner/masterScanProduct";
import { isValidBarcode, normalizeBarcode } from "./getOpenFoodFactsProduct";

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function buildBarcodeLookupCandidates(barcode, barcodeType) {
  const normalizedBarcode = normalizeBarcode(barcode, barcodeType);
  return catalogueBarcodeCandidates(normalizedBarcode, barcodeType);
}

export async function fetchSupplementProductsMasterScanProduct(
  barcode,
  barcodeType,
  { scanRequestId } = {},
) {
  const normalizedBarcode = normalizeBarcode(barcode, barcodeType);
  if (!isValidBarcode(normalizedBarcode, barcodeType)) {
    return null;
  }

  const barcodeCandidates = buildBarcodeLookupCandidates(
    normalizedBarcode,
    barcodeType
  );
  logScanTiming(scanRequestId, "database_query_started", {
    query: "supplement_products_master_by_barcode",
    barcodeCandidates,
    operator: "in",
  });
  const { data: masterBarcodeRows, error: masterBarcodeError } = await supabase
    .from("supplement_products_master")
    .select(MASTER_SCAN_PRODUCT_COLUMNS)
    .in("barcode", barcodeCandidates);

  if (masterBarcodeError) {
    throw masterBarcodeError;
  }
  logScanTiming(scanRequestId, "database_query_completed", {
    query: "supplement_products_master_by_barcode",
    rowCount: masterBarcodeRows?.length ?? 0,
  });

  // The same row choice and product as scan-barcode's "resolve" action.
  return buildMasterScanProduct(
    selectMasterRowByCandidates(masterBarcodeRows, barcodeCandidates),
    normalizedBarcode
  );
}

export async function fetchOffProductsBarcodeScanProduct(barcode, barcodeType) {
  const normalizedBarcode = normalizeBarcode(barcode, barcodeType);
  if (!isValidBarcode(normalizedBarcode, barcodeType)) {
    return null;
  }

  const barcodeCandidates = buildBarcodeLookupCandidates(
    normalizedBarcode,
    barcodeType
  );

  const { data: productRows, error: productError } = await supabase
    .from("off_products")
    .select("id, barcode, name, ingredients")
    .in("barcode", barcodeCandidates);

  if (productError) {
    throw productError;
  }

  const product = barcodeCandidates
    .map((candidate) =>
      (productRows ?? []).find((row) => trimString(row?.barcode) === candidate)
    )
    .find(Boolean);

  if (!product?.id) {
    return null;
  }

  const { data: masterRows, error: masterError } = await supabase
    .from("supplement_products_master")
    .select(
      "product_id, barcode, display_name, active_ingredients_json, serving_size_text, image_url, image_source_url, image_provider, verification_status, photo_improvement_revision"
    )
    .eq("product_id", product.id)
    .limit(1);

  if (masterError) {
    throw masterError;
  }

  const master = Array.isArray(masterRows) ? masterRows[0] : null;
  const masterIngredients = extractMasterIngredients(
    master?.active_ingredients_json
  );
  const hasMaster = Boolean(master?.product_id);
  const verificationStatus = normalizeVerificationStatus(master?.verification_status);
  const productName =
    trimString(master?.display_name) ||
    trimString(product?.name) ||
    "Scanned supplement";
  const ingredientsText =
    masterIngredients.length > 0
      ? masterIngredients.map((item) => getIngredientDisplayName(item)).join(", ")
      : trimString(product?.ingredients);
  const sourceStatusVerbose = hasMaster
    ? isProvisionalVerificationStatus(verificationStatus)
      ? getSupplementMasterSourceStatusVerbose(verificationStatus)
      : masterIngredients.length > 0
        ? "supplement_products_master"
        : "supplement_products_master_name_off_products_ingredients"
    : "off_products";

  return {
    barcode:
      trimString(master?.barcode) ||
      trimString(product?.barcode) ||
      normalizedBarcode,
    productId: trimString(product?.id) || null,
    productName,
    ingredientsText,
    sourceIngredients: masterIngredients,
    sourceStatus: 1,
    sourceStatusVerbose,
    scanDataSource: hasMaster
      ? "supplement_products_master"
      : "off_products",
    servingSizeText: trimString(master?.serving_size_text) || null,
    imageUrl: trimString(master?.image_url) || null,
    imageSourceUrl: trimString(master?.image_source_url) || null,
    imageProvider: trimString(master?.image_provider) || null,
    verificationStatus: hasMaster ? verificationStatus : null,
    photoImprovementRevision:
      hasMaster &&
      Number.isSafeInteger(Number(master?.photo_improvement_revision))
        ? Math.max(0, Number(master.photo_improvement_revision))
        : 0,
    photo_improvement_revision:
      hasMaster &&
      Number.isSafeInteger(Number(master?.photo_improvement_revision))
        ? Math.max(0, Number(master.photo_improvement_revision))
        : 0,
    hasIncompleteDetails:
      hasMaster && isProvisionalVerificationStatus(verificationStatus),
  };
}

export async function fetchLocalBarcodeScanProduct(barcode, barcodeType) {
  return (
    (await fetchSupplementProductsMasterScanProduct(barcode, barcodeType)) ||
    (await fetchOffProductsBarcodeScanProduct(barcode, barcodeType))
  );
}
