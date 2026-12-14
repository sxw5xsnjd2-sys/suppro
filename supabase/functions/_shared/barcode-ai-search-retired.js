// search-barcode-with-openai is retired. App builds from 27 June to 22 August
// 2026 still call it; they treat this "nothing found" result (the function's
// former empty shape) as a miss and move on to photo recovery. No AI call is
// made and nothing is written to the catalogue. Pure module for Node tests.

export const RETIRED_VERIFICATION_STATUS = "openai_unverified"
const MAX_BARCODE_DIGITS = 14

export function sanitizeRetiredBarcode(value) {
  return typeof value === "string" ? value.replace(/\D/g, "").slice(0, MAX_BARCODE_DIGITS) : ""
}

export function buildRetiredBarcodeSearchResult(barcode) {
  return {
    barcode: sanitizeRetiredBarcode(barcode),
    product_name: null,
    brand: null,
    serving_size: null,
    ingredients_text: null,
    ingredients: [],
    source_urls: [],
    confidence: "low",
    verification_status: RETIRED_VERIFICATION_STATUS,
    persisted: false,
  }
}

// Reads the barcode from a request body without failing: any body, valid or
// not, gets the same empty result.
export function readRetiredRequestBarcode(rawBodyText) {
  if (typeof rawBodyText !== "string" || rawBodyText.length > 30_000) return ""
  try {
    const body = JSON.parse(rawBodyText)
    return sanitizeRetiredBarcode(body?.barcode)
  } catch {
    return ""
  }
}
