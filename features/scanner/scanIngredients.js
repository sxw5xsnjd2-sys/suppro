// Which ingredient candidates a scanned product shows, and so whether the scan
// shows a result ("success") or asks for label photos ("no_ingredients").
// Shared by the scanner store and scan-barcode's "resolve" action (Deno), so a
// free scan is charged by the server under exactly the rule the app displays.
import {
  extractBestIngredientCandidates,
  extractIngredientCandidatesFromList,
} from "./ingredientMatching.js";

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function shouldUseStructuredScanIngredients(product) {
  return (
    (trimString(product?.scanDataSource) === "supplement_products_master" ||
      trimString(product?.scanDataSource) === "dsld") &&
    Array.isArray(product?.sourceIngredients) &&
    product.sourceIngredients.length > 0
  );
}

export function extractScanIngredients(product, options = {}) {
  return shouldUseStructuredScanIngredients(product)
    ? extractIngredientCandidatesFromList(product.sourceIngredients, options)
    : extractBestIngredientCandidates(product);
}

// False exactly when the scanner shows "no_ingredients" for this product.
export function hasUsableScanIngredients(product, ingredients = null) {
  const candidates = Array.isArray(ingredients)
    ? ingredients
    : extractScanIngredients(product);
  return Boolean(trimString(product?.ingredientsText)) && candidates.length > 0;
}
