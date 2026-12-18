// Who may save a product to the catalogue through persist-go-upc-product, and
// what they may save. Pure module (fetch and Supabase are injected) so it runs
// under Node tests as well as Deno.
//
// Callers:
//   internal  another Edge Function with the service-role or internal key
//             (resolve-supplement-product, scan-barcode). Its data was fetched
//             by the server, so it is trusted as before.
//   user      a signed-in member. Guests (anonymous sessions) are refused:
//             their scans still show the product, it just isn't saved.
//
// A member's request only names a product. Its contents are never trusted:
//   dsld             the server fetches the label from NIH by dsldId (free)
//                    and saves only if the label's barcode matches.
//   open_food_facts  the server fetches the product from Open Food Facts
//                    (free) and saves that copy.
//   anything else    Go-UPC, EAN-Search and Healthcare API data can't be
//                    re-checked without a paid lookup, so it isn't saved.
//                    The app keeps showing what it found.

import { isTrustedEdgeFunctionRequest, parseBearerToken } from "./auth-policy.js"

import { canonicalizeBarcodeType, isValidBarcode, normalizeBarcode, sameBarcode } from "./barcode-providers.js"
export { sameBarcode as isSameBarcode } from "./barcode-providers.js"

export const PERSIST_CALLERS = Object.freeze({
  INTERNAL: "internal",
  USER: "user",
})

export const USER_PERSIST_PLANS = Object.freeze({
  VERIFY_DSLD: "verify_dsld",
  VERIFY_OPEN_FOOD_FACTS: "verify_open_food_facts",
  DECLINE: "decline",
})

// Quota buckets shared by every caller (edge_function_quotas has no foreign
// key on user_id). One fixed id per global bucket.
export const PERSIST_GLOBAL_QUOTA_USER_ID = "00000000-0000-4000-8000-000000000001"
export const AI_ENRICHMENT_GLOBAL_QUOTA_USER_ID = "00000000-0000-4000-8000-000000000002"

export const DEFAULT_PERSIST_GLOBAL_DAILY_LIMIT = 500
export const DEFAULT_AI_ENRICHMENT_GLOBAL_DAILY_LIMIT = 100

// Restrict externally sourced images to the known provider hosts.
export const TRUSTED_IMAGE_HOSTS = Object.freeze([
  "go-upc.s3.amazonaws.com",
  "images.openfoodfacts.org",
  "static.openfoodfacts.org",
])

const DSLD_LABEL_ID_PATTERN = /^\d{1,12}$/
const MAX_NAME_LENGTH = 200
const MAX_BRAND_LENGTH = 120

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function bounded(value, maxLength) {
  return trimString(value).slice(0, maxLength)
}

// Whole numbers only; anything else (a typo, a decimal) uses the default.
function positiveInteger(value, fallback) {
  const text = trimString(String(value ?? ""))
  if (!/^\d{1,9}$/.test(text)) return fallback
  const parsed = Number(text)
  return parsed > 0 ? parsed : fallback
}

// env: a function returning the named secret (Deno.env.get in production).
export function readPersistSecurityConfig(env) {
  const get = (name) => trimString(env(name))
  return {
    globalDailyLimit: positiveInteger(
      get("PERSIST_PRODUCT_GLOBAL_DAILY_LIMIT"),
      DEFAULT_PERSIST_GLOBAL_DAILY_LIMIT
    ),
    // Paid AI ingredient research stays off unless explicitly turned on.
    aiEnrichmentEnabled: get("PERSIST_AI_ENRICHMENT_ENABLED").toLowerCase() === "true",
    aiEnrichmentGlobalDailyLimit: positiveInteger(
      get("PERSIST_AI_ENRICHMENT_GLOBAL_DAILY_LIMIT"),
      DEFAULT_AI_ENRICHMENT_GLOBAL_DAILY_LIMIT
    ),
  }
}

// Classifies the caller before any work. "unauthorized" when there is no
// bearer token at all; a token that isn't a trusted key still needs the
// user check (authenticateSupabaseUser), which refuses anon keys and guests.
export function classifyPersistCaller({
  authorizationHeader = "",
  apiKeyHeader = "",
  serviceRoleKey = "",
  internalServiceRoleKey = "",
} = {}) {
  if (
    isTrustedEdgeFunctionRequest({
      authorizationHeader,
      apiKeyHeader,
      serviceRoleKey,
      internalServiceRoleKey,
    })
  ) {
    return { kind: PERSIST_CALLERS.INTERNAL }
  }
  return parseBearerToken(authorizationHeader)
    ? { kind: "needs_user_check" }
    : { kind: "unauthorized" }
}

export function planUserPersistence(requestedSource) {
  const source = trimString(requestedSource).toLowerCase()
  if (source === "dsld") return USER_PERSIST_PLANS.VERIFY_DSLD
  if (source === "open_food_facts" || source === "open_food_facts_plus_openai") {
    return USER_PERSIST_PLANS.VERIFY_OPEN_FOOD_FACTS
  }
  return USER_PERSIST_PLANS.DECLINE
}

export function normalizeDsldLabelId(value) {
  const id = trimString(String(value ?? ""))
  return DSLD_LABEL_ID_PATTERN.test(id) ? id : ""
}

// An internal caller may say which member a save is for (scan-barcode), so
// that member's quota applies. Members can't set it for themselves.
export function readOnBehalfOfUserId(body, callerKind) {
  if (callerKind !== PERSIST_CALLERS.INTERNAL) return ""
  const id = trimString(body?.onBehalfOfUserId).toLowerCase()
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : ""
}

export function isTrustedImageUrl(value) {
  const text = trimString(value)
  if (!text) return false
  try {
    const url = new URL(text)
    return url.protocol === "https:" && !url.username && !url.password && !url.port && TRUSTED_IMAGE_HOSTS.includes(url.hostname)
  } catch {
    return false
  }
}

function trustedImageFields(body) {
  const imageUrl = isTrustedImageUrl(body?.imageUrl) ? trimString(body.imageUrl) : ""
  if (!imageUrl) return { imageUrl: null, imageSourceUrl: null, imageProvider: null }
  return {
    imageUrl,
    imageSourceUrl: isTrustedImageUrl(body?.imageSourceUrl)
      ? trimString(body.imageSourceUrl)
      : imageUrl,
    imageProvider: new URL(imageUrl).hostname.includes("openfoodfacts")
      ? "open_food_facts"
      : "go_upc",
  }
}

// DSLD label JSON (api.ods.od.nih.gov/dsld/v9/label/{id}) to the ingredient
// rows persist-go-upc-product already stores. Amounts are the label's own.
export function flattenDsldIngredients(rows, result = []) {
  ;(Array.isArray(rows) ? rows : []).forEach((row) => {
    const quantities =
      Array.isArray(row?.quantity) && row.quantity.length ? row.quantity : [null]
    quantities.forEach((quantity) => {
      const dosageValue = quantity?.quantity == null || String(quantity.quantity).trim() === "" ? NaN : Number(quantity.quantity)
      const unit = trimString(quantity?.unit)
      result.push({
        name: trimString(row?.name) || trimString(row?.ingredientGroup),
        dosageValue: Number.isFinite(dosageValue) ? dosageValue : null,
        dosageUnit: unit || null,
        dosageDisplay: Number.isFinite(dosageValue) && unit ? `${dosageValue} ${unit}` : null,
        ingredientType: trimString(row?.category) || null,
        parentBlend: null,
      })
    })
    flattenDsldIngredients(row?.nestedRows, result)
  })
  return result.filter((row) => row.name)
}

function labelQuantity(raw) {
  return raw == null || String(raw).trim() === "" ? NaN : Number(raw)
}

// "2 Capsule(s)". A label giving a range ("1 to 2 Capsule(s)") or different
// servings keeps all of it, so it's never mistaken for one exact serving.
function dsldServingSizeText(label) {
  const servings = (Array.isArray(label?.servingSizes) ? label.servingSizes : []).map((serving) => {
    const least = labelQuantity(serving?.minQuantity ?? serving?.quantity)
    const most = labelQuantity(serving?.maxQuantity)
    const unit = trimString(serving?.unit)
    if (!Number.isFinite(least) || !unit) return ""
    return Number.isFinite(most) && most !== least ? `${least} to ${most} ${unit}` : `${least} ${unit}`
  })
  return [...new Set(servings.filter(Boolean))].join(" or ") || null
}

// The request body persist-go-upc-product continues with, built only from the
// server's own copy of the label. null when the label doesn't match.
export function buildVerifiedDsldBody({ label, barcode, barcodeType }) {
  if (!isPlainObject(label)) return null
  if (!sameBarcode(label.upcSku, barcode, barcodeType)) return null
  const sourceIngredients = flattenDsldIngredients(label.ingredientRows)
  const productName = bounded(label.fullName, MAX_NAME_LENGTH)
  if (!productName || sourceIngredients.length === 0) return null
  return {
    barcode,
    barcodeType,
    source: "dsld",
    productName,
    brand: bounded(label.brandName, MAX_BRAND_LENGTH),
    servingSizeText: dsldServingSizeText(label),
    sourceIngredients,
    dsldId: normalizeDsldLabelId(label.id),
    dsldConfidence: "high",
    exactBarcodeMatch: true,
    imageUrl: null, imageSourceUrl: null, imageProvider: null,
  }
}

// From the provider DTO returned by barcode-providers.js lookupOpenFoodFacts.
export function buildVerifiedOpenFoodFactsBody({ outcome, barcode, barcodeType }) {
  if (outcome?.status !== "found" || !isPlainObject(outcome.product)) return null
  const product = outcome.product
  if (!sameBarcode(product.barcode, barcode, barcodeType)) return null
  const productName = bounded(product.productName, MAX_NAME_LENGTH)
  if (!productName) return null
  const image = trustedImageFields({ imageUrl: product.imageUrl })
  return {
    barcode,
    barcodeType,
    source: "open_food_facts",
    productName,
    brand: bounded(product.brand, MAX_BRAND_LENGTH),
    servingSizeText: trimString(product.servingSizeText) || null,
    ingredientsText: trimString(product.ingredientsText).slice(0, 8000),
    ...image,
  }
}

// What a member's app gets when its data isn't saved. A 200 the old apps
// already handle: they keep showing the product they found.
export function declinedPersistence(code) {
  return { persisted: false, code }
}

export async function fetchDsldLabel({ labelId, fetchImpl, timeoutMs = 4000 }) {
  const id = normalizeDsldLabelId(labelId)
  if (!id) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(
      `https://api.ods.od.nih.gov/dsld/v9/label/${id}`,
      { headers: { accept: "application/json" }, signal: controller.signal }
    )
    if (!response.ok) return null
    const payload = await response.json()
    return isPlainObject(payload) && (!payload.id || normalizeDsldLabelId(payload.id) === id) ? payload : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function failure(status, error, code, headers) {
  return { ok: false, status, body: code ? { error, code } : { error }, ...(headers ? { headers } : {}) }
}

// Decides whether a save may go ahead and with which data. deps:
//   authenticateUser(authHeader)  -> { ok, user } (refuses anon keys and guests)
//   enforceQuota({ policyKey, userId, dailyLimitOverride })
//                                 -> { ok } | { ok: false, status, body, headers }
//   fetchDsldLabel(labelId)       -> label JSON or null (free NIH API)
//   lookupOpenFoodFacts(barcode)  -> barcode-providers outcome (free)
//   config                        -> readPersistSecurityConfig()
//   serviceRoleKey, internalServiceRoleKey
// Returns { ok: true, callerKind, userId, body } or a response to send.
// Anything it can't check (auth or quota service down) refuses the save.
export function createPersistRequestAuthorizer({
  authenticateUser,
  enforceQuota,
  fetchDsldLabel: fetchLabel,
  lookupOpenFoodFacts,
  config,
  serviceRoleKey = "",
  internalServiceRoleKey = "",
}) {
  async function enforceSaveQuotas(userId, canSave = true) {
    if (!userId) return failure(403, "A member is required for this save.")
    const own = await enforceQuota({ policyKey: "persist-product", userId })
    if (!own?.ok) return own ?? failure(503, "Product saving is unavailable right now.")
    if (!canSave) return { ok: true }
    const global = await enforceQuota({
      policyKey: "persist-product-global",
      userId: PERSIST_GLOBAL_QUOTA_USER_ID,
      dailyLimitOverride: config.globalDailyLimit,
    })
    return global?.ok ? { ok: true } : global ?? failure(503, "Product saving is unavailable right now.")
  }

  async function verifyUserBody(body) {
    const plan = planUserPersistence(body?.source)
    const barcodeType = canonicalizeBarcodeType(body?.barcodeType)
    const raw = trimString(body?.barcode)
    if (!raw || !isValidBarcode(raw, barcodeType) ||
      (["upc_e", "upc_a", "ean8", "ean13"].includes(barcodeType) && !/^[0-9]+$/.test(raw))) {
      return declinedPersistence("invalid_barcode")
    }
    const barcode = normalizeBarcode(raw, barcodeType)
    if (plan === USER_PERSIST_PLANS.VERIFY_DSLD) {
      const label = await fetchLabel(normalizeDsldLabelId(body?.dsldId))
      const verified = buildVerifiedDsldBody({ label, barcode, barcodeType })
      return verified ?? declinedPersistence("dsld_label_unverified")
    }
    if (plan === USER_PERSIST_PLANS.VERIFY_OPEN_FOOD_FACTS) {
      let outcome = null
      try {
        outcome = await lookupOpenFoodFacts(barcode, barcodeType)
      } catch {
        outcome = null
      }
      const verified = buildVerifiedOpenFoodFactsBody({ outcome, barcode, barcodeType })
      return verified ?? declinedPersistence("open_food_facts_unverified")
    }
    return declinedPersistence("unverified_source")
  }

  return async function authorize({ authorizationHeader = "", apiKeyHeader = "", body }) {
    const caller = classifyPersistCaller({
      authorizationHeader,
      apiKeyHeader,
      serviceRoleKey,
      internalServiceRoleKey,
    })

    if (caller.kind === PERSIST_CALLERS.INTERNAL) {
      const userId = readOnBehalfOfUserId(body, PERSIST_CALLERS.INTERNAL)
      const quota = await enforceSaveQuotas(userId)
      if (!quota.ok) return quota
      return { ok: true, callerKind: PERSIST_CALLERS.INTERNAL, userId, body }
    }

    if (caller.kind !== "needs_user_check") return failure(401, "Unauthorized")

    let auth
    try {
      auth = await authenticateUser(authorizationHeader)
    } catch {
      auth = null
    }
    if (!auth?.ok || !auth.user?.id || auth.user.is_anonymous === true) return failure(401, "Unauthorized")
    const userId = auth.user.id

    // Count requests from members before any provider work, including declines.
    const canSave = planUserPersistence(body?.source) !== USER_PERSIST_PLANS.DECLINE
    const quota = await enforceSaveQuotas(userId, canSave)
    if (!quota.ok) return quota
    if (!canSave) {
      return { ok: false, status: 200, body: declinedPersistence("unverified_source") }
    }
    const verified = await verifyUserBody(body)
    if (verified?.persisted === false) return { ok: false, status: 200, body: verified }
    return { ok: true, callerKind: PERSIST_CALLERS.USER, userId, body: verified }
  }
}

// Paid AI ingredient research: only when switched on, within the member's
// and the global daily limits. Any failure means no paid call.
export function createAiEnrichmentGate({ config, enforceQuota, claimProduct }) {
  return async function allowAiEnrichment({ userId, barcode, barcodeType }) {
    if (!config.aiEnrichmentEnabled || !userId || !barcode) return false

    const type = String(barcodeType ?? "")
      .trim().toLowerCase().replace(/[-_]/g, "")

    if (!["ean13", "ean8", "upca", "upce", "gtin14"].includes(type)) {
      return false
    }
    try {
      if (userId) {
        const own = await enforceQuota({ policyKey: "persist-ai-enrichment", userId })
        if (!own?.ok) return false
      }
      const global = await enforceQuota({
        policyKey: "persist-ai-enrichment-global",
        userId: AI_ENRICHMENT_GLOBAL_QUOTA_USER_ID,
        dailyLimitOverride: config.aiEnrichmentGlobalDailyLimit,
      })
      return Boolean(global?.ok && await claimProduct(barcode))
    } catch {
      return false
    }
  }
}
