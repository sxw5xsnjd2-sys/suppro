// The scan result for a DSLD (NIH) label match. Pure module shared by the app
// scanner store and scan-barcode's "resolve" action (Deno), so both build the
// same product and agree on whether it shows usable ingredients.

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function mapDsldIngredientRow(row, ingredientType) {
  const name = trimString(row?.ingredient_name) || trimString(row?.name);
  if (!name) {
    return null;
  }

  const dosageValueRaw = row?.amount_per_serving;
  const dosageValue =
    typeof dosageValueRaw === "number" && Number.isFinite(dosageValueRaw)
      ? dosageValueRaw
      : Number.parseFloat(String(dosageValueRaw ?? "").trim());
  const dosageUnit = trimString(row?.amount_unit) || null;
  const hasValidDosageValue = Number.isFinite(dosageValue);
  const dosageDisplay =
    hasValidDosageValue && dosageUnit ? `${dosageValue}${dosageUnit}` : null;

  return {
    ...row,
    name,
    amount: hasValidDosageValue ? dosageValue : null,
    unit: dosageUnit,
    dosageValue: hasValidDosageValue ? dosageValue : null,
    dosageUnit,
    dosageDisplay,
    ingredientType,
    ingredient_type: ingredientType,
    parentBlend:
      trimString(row?.parentBlend) ||
      trimString(row?.parent_blend) ||
      trimString(row?.blend_name) ||
      null,
    parent_blend:
      trimString(row?.parent_blend) ||
      trimString(row?.parentBlend) ||
      trimString(row?.blend_name) ||
      null,
  };
}

export function buildDsldSecondaryProduct({
  barcode,
  product,
  dsldMatch,
  sourceDecision,
}) {
  const dsldSourceIngredients = [
    ...(Array.isArray(dsldMatch?.active_ingredients_with_disclosed_dose)
      ? dsldMatch.active_ingredients_with_disclosed_dose.map((row) =>
          mapDsldIngredientRow(row, "active_with_disclosed_dose"),
        )
      : []),
    ...(Array.isArray(dsldMatch?.active_ingredients_without_disclosed_dose)
      ? dsldMatch.active_ingredients_without_disclosed_dose.map((row) =>
          mapDsldIngredientRow(row, "active_without_disclosed_dose"),
        )
      : []),
    ...(Array.isArray(dsldMatch?.proprietary_blend_rows)
      ? dsldMatch.proprietary_blend_rows.map((row) =>
          mapDsldIngredientRow(row, "proprietary_blend"),
        )
      : []),
  ].filter(Boolean);
  const dsldIngredientsText = dsldSourceIngredients
    .map((row) => trimString(row.name))
    .filter(Boolean)
    .join(", ");
  const productSourceIngredients = Array.isArray(product?.sourceIngredients)
    ? product.sourceIngredients
    : [];

  return {
    ...(product && typeof product === "object" ? product : {}),
    barcode: trimString(barcode) || trimString(product?.barcode),
    brand:
      trimString(product?.brand) || trimString(dsldMatch?.brand_name) || null,
    productName:
      trimString(product?.productName) ||
      trimString(dsldMatch?.product_name) ||
      null,
    ingredientsText:
      trimString(product?.ingredientsText) || dsldIngredientsText,
    sourceIngredients:
      productSourceIngredients.length > 0
        ? productSourceIngredients
        : dsldSourceIngredients,
    sourceStatus:
      typeof product?.sourceStatus === "number" ? product.sourceStatus : null,
    sourceStatusVerbose: trimString(product?.sourceStatusVerbose) || null,
    scanDataSource: trimString(product?.scanDataSource) || "dsld",
    servingSizeText:
      trimString(product?.servingSizeText) ||
      trimString(dsldMatch?.serving_size) ||
      null,
    imageUrl: trimString(product?.imageUrl) || null,
    imageSourceUrl: trimString(product?.imageSourceUrl) || null,
    dsldMatch,
    sourceDecision,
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

export function enrichDsldProductWithGoUpcCosmetics(product, goUpcProduct) {
  const goUpcImageUrl = getProductImageUrl(goUpcProduct);
  const productImageUrl = getProductImageUrl(product);
  const goUpcProductName =
    trimString(goUpcProduct?.productName) || trimString(goUpcProduct?.name);

  return {
    ...product,
    imageUrl: productImageUrl || goUpcImageUrl,
    imageSourceUrl:
      trimString(product?.imageSourceUrl) ||
      trimString(product?.image_source_url) ||
      trimString(goUpcProduct?.imageSourceUrl) ||
      trimString(goUpcProduct?.image_source_url) ||
      goUpcImageUrl ||
      null,
    imageProvider:
      trimString(product?.imageProvider) ||
      trimString(product?.image_provider) ||
      (goUpcImageUrl ? "go_upc" : null),
    imageDataSource:
      trimString(product?.imageDataSource) ||
      trimString(product?.image_data_source) ||
      (goUpcImageUrl ? "go_upc" : null),
    displayName:
      trimString(product?.displayName) ||
      trimString(product?.display_name) ||
      goUpcProductName ||
      null,
  };
}
