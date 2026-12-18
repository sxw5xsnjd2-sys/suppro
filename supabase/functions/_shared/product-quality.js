// Stage B product data quality: ingredient availability, usable doses and
// score readiness for one catalogue product. No rule lives here: matching is
// the product's linked active ingredients (product_active_ingredients, what
// Add to Stack and scoring read), doses go through SUPPRO's dose
// normalisation inside the ranking worker's scoring, and readiness is the
// ranking worker's own payload (benefit rows and ranking eligibility).
// Pure module; reads are injected.
import {
  buildProductScoreCachePayload,
  createSupabaseProductScoreRepository,
  scoreProductIngredients,
} from "./product-ranking-worker.js"

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

// What a record's verification status says about how its identity was
// established. None of these is an independent check that the product is the
// one in the member's hand; the UK benchmark measures that.
export function identityBasisForStatus(verificationStatus) {
  const status = trimString(verificationStatus)
  if (!status || status === "verified") return "curated"
  if (status === "dsld_verified") return "nih_label"
  if (status === "photo_verified") return "member_photos"
  if (status.endsWith("_unverified")) return "provider_listing"
  return "unknown"
}

// A matched active ingredient's dose is usable when SUPPRO's normalisation
// accepts it for scoring: a supported unit, a verified (or legacy) dose, a
// supported amount basis and a parseable serving size. A number alone is not
// enough.
export function classifyScoredDose(scored) {
  const dose = scored?.normalizedDose
  if (dose?.isScoringEligible === true) return "usable"
  if (dose?.unavailableReason === "dose_not_verified") return "unverified"
  return "unusable"
}

function doseCoverage(scoredIngredients) {
  if (!scoredIngredients.length) return null
  const classes = scoredIngredients.map(classifyScoredDose)
  const usable = classes.filter((value) => value === "usable").length
  if (usable === classes.length) return "all"
  if (usable > 0) return "partial"
  return classes.includes("unverified") ? "unverified" : "none"
}

// inputs: { masterProduct, ingredientRows, supplementRows } as loaded by the
// ranking worker's repository. rawIngredients: whether the record shows any
// label ingredient data at all (text or rows), decided by the caller from the
// data it served.
export function assessProductQuality({ masterProduct, ingredientRows, supplementRows, rawIngredients = null }) {
  const scored = scoreProductIngredients({ masterProduct, ingredientRows, supplementRows })
  if (!scored) return null
  const payload = buildProductScoreCachePayload({ masterProduct, ingredientRows, supplementRows })
  const matched = scored.scoredIngredients.length
  const hasRaw = rawIngredients ?? Number(masterProduct?.ingredient_count) > 0
  const benefitRows = payload.benefitRows.length
  return {
    ingredients: matched > 0 ? "matched" : hasRaw ? "text_only" : "none",
    doses: doseCoverage(scored.scoredIngredients),
    score: benefitRows > 0
      ? payload.rankingEligible ? "ready" : "unverified_product"
      : Number.isFinite(payload.overallEvidenceScore) ? "evidence_only" : "not_ready",
    basis: identityBasisForStatus(masterProduct?.verification_status),
  }
}

// Loads one product with the ranking worker's own queries, bounded by signal.
export function createProductQualityLoader(adminSupabase) {
  const repository = createSupabaseProductScoreRepository(adminSupabase)
  return async function loadProductQuality({ productId, rawIngredients = null, signal = null }) {
    const id = trimString(productId)
    if (!id) return null
    const loaded = await repository.load([id], { signal })
    const masterProduct = (loaded.masterRows ?? []).find((row) => trimString(row?.product_id) === id)
    if (!masterProduct) return null
    return assessProductQuality({
      masterProduct,
      ingredientRows: loaded.ingredientRows,
      supplementRows: loaded.supplementRows,
      rawIngredients,
    })
  }
}
