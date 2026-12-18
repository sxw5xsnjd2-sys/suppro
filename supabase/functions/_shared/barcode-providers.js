import { canonicalizeBarcodeType, sameBarcode } from "./barcode-identity.js"
export { canonicalizeBarcodeType, sameBarcode, catalogueBarcodeCandidates as buildBarcodeLookupCandidates } from "./barcode-identity.js"

// Server-side barcode lookups against external product-data providers.
// Pure module (fetch is injected) so it runs under Node tests and Deno.
//
// Only the barcode is ever sent to a provider: never the member's identity,
// Stack or health data. Credentials come from server secrets and are never
// logged or returned. Each adapter returns one of:
//   { status: "found", product }   allowlisted product DTO (see toProviderProduct)
//   { status: "not_found" }        the provider answered and has no product
//   { status: "unavailable", code } timeout, outage, auth or rate limit; this
//                                   is never treated as a definitive miss
//
// The DTO matches what the app's former client-side helpers returned, so the
// scanner's ingredient extraction, matching and persistence are unchanged.

export const RETAIL_BARCODE_TYPES = ["ean13", "ean8", "upc_a", "upc_e"]
export const ALPHANUMERIC_BARCODE_TYPES = ["code128", "code39", "code93"]
const SAFE_ALPHANUMERIC_BARCODE_PATTERN = /^[A-Za-z0-9._-]{4,40}$/

export const BARCODE_PROVIDERS = Object.freeze({
  HEALTHCARE_API: "healthcare_api",
  GO_UPC: "go_upc",
  EAN_SEARCH: "ean_search",
  OPEN_FOOD_FACTS: "open_food_facts",
})

// Healthcare API (healthcare-api.com, OpenAPI 0.2.1): one barcode route per UK
// retailer, GET /v1/{retailer}/products/search?query=&query_type=barcode with
// an X-API-Key header. 200 = ProductDetail, 404 = not found.
export const HEALTHCARE_API_RETAILERS = Object.freeze({
  hb: "Holland & Barrett",
  sd: "Superdrug",
  tesco: "Tesco",
})
const DEFAULT_HEALTHCARE_API_BASE_URL = "https://api.healthcare-api.com"
const DEFAULT_HEALTHCARE_API_RETAILERS = ["hb", "sd"]
const DEFAULT_PROVIDER_ORDER = [
  BARCODE_PROVIDERS.HEALTHCARE_API,
  BARCODE_PROVIDERS.GO_UPC,
  BARCODE_PROVIDERS.EAN_SEARCH,
  BARCODE_PROVIDERS.OPEN_FOOD_FACTS,
]
const GO_UPC_BASE_URL = "https://go-upc.com/api/v1/code"
const EAN_SEARCH_BASE_URL = "https://api.ean-search.org/api"
const OPEN_FOOD_FACTS_BASE_URL = "https://world.openfoodfacts.org/api/v3.6/product"
const OPEN_FOOD_FACTS_USER_AGENT = "Suppro/1.0 (support@suppro.co.uk)"
const OPEN_FOOD_FACTS_FIELDS = [
  "code",
  "product_name",
  "product_name_en",
  "brands",
  "quantity",
  "ingredients_text",
  "ingredients_text_en",
  "image_url",
  "selected_images",
  "categories_tags",
  "status",
]
const DEFAULT_TIMEOUT_MS = 6000
const RETRY_DELAY_MS = 300
const MAX_TEXT_LENGTH = 8000
const MAX_NAME_LENGTH = 300

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function boundedText(value, maxLength = MAX_TEXT_LENGTH) {
  const text = trimString(value)
  return text.length > maxLength ? text.slice(0, maxLength) : text
}

function httpsUrlOrNull(value) {
  const text = trimString(value)
  if (!text) return null
  try {
    const url = new URL(text)
    return url.protocol === "https:" ? url.toString() : null
  } catch {
    return null
  }
}

/* ----------------------------------------
   Barcode normalisation (same rules as the app)
----------------------------------------- */
export function normalizeBarcode(barcode, barcodeType) {
  const rawBarcode = trimString(barcode)
  const normalizedType = canonicalizeBarcodeType(barcodeType)
  if (RETAIL_BARCODE_TYPES.includes(normalizedType)) {
    if (!/^[0-9 -]+$/.test(rawBarcode)) return ""
    const cleaned = rawBarcode.replace(/[ -]/g, "")
    // Some scanners report UPC-A codes as ean13 but strip the leading 0.
    if (normalizedType === "ean13" && /^\d{12}$/.test(cleaned)) {
      return `0${cleaned}`
    }
    return cleaned
  }
  return rawBarcode
}

export function isValidBarcode(barcode, barcodeType) {
  const normalizedBarcode = normalizeBarcode(barcode, barcodeType)
  const normalizedType = canonicalizeBarcodeType(barcodeType)
  if (normalizedType === "ean13") return /^\d{13}$/.test(normalizedBarcode)
  if (normalizedType === "ean8") return /^\d{8}$/.test(normalizedBarcode)
  if (normalizedType === "upc_a") return /^\d{12}$/.test(normalizedBarcode)
  if (normalizedType === "upc_e") return /^\d{6,8}$/.test(normalizedBarcode)
  return SAFE_ALPHANUMERIC_BARCODE_PATTERN.test(normalizedBarcode)
}

export function isRetailBarcodeType(barcodeType) {
  return RETAIL_BARCODE_TYPES.includes(canonicalizeBarcodeType(barcodeType))
}

/* ----------------------------------------
   Configuration
----------------------------------------- */
function parseList(value) {
  return trimString(value)
    .toLowerCase()
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
}

function isDisabledFlag(value) {
  return ["0", "false", "no", "off", "disabled"].includes(
    trimString(value).toLowerCase()
  )
}

// env: a function returning the named secret (Deno.env.get in production).
export function readBarcodeProviderConfig(env) {
  const get = (name) => trimString(env(name))
  const order = parseList(get("BARCODE_PROVIDER_ORDER")).filter((name) =>
    DEFAULT_PROVIDER_ORDER.includes(name)
  )
  const retailers = parseList(get("HEALTHCARE_API_RETAILERS")).filter((code) =>
    Object.hasOwn(HEALTHCARE_API_RETAILERS, code)
  )
  const healthcareApiKey = get("HEALTHCARE_API_KEY")
  return {
    order: order.length ? order : DEFAULT_PROVIDER_ORDER,
    healthcareApi: {
      // Disabled with HEALTHCARE_API_ENABLED=false (e.g. an exhausted trial)
      // without an app release; the other providers then answer as before.
      enabled: Boolean(healthcareApiKey) && !isDisabledFlag(get("HEALTHCARE_API_ENABLED")),
      apiKey: healthcareApiKey,
      baseUrl: get("HEALTHCARE_API_BASE_URL") || DEFAULT_HEALTHCARE_API_BASE_URL,
      retailers: retailers.length ? retailers : DEFAULT_HEALTHCARE_API_RETAILERS,
    },
    goUpc: { apiKey: get("GO_UPC_API_KEY") },
    eanSearch: { token: get("EAN_SEARCH_TOKEN") },
  }
}

/* ----------------------------------------
   HTTP
----------------------------------------- */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function combineAbortSignals(first, second) {
  if (!first) return second
  if (typeof AbortSignal?.any === "function") return AbortSignal.any([first, second])
  const controller = new AbortController()
  for (const signal of [first, second]) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

function isRetryableStatus(status) {
  return status === 502 || status === 503 || status === 504
}

// One controlled retry for network errors and 502/503/504. Other statuses are
// returned to the adapter to interpret.
async function fetchWithRetry(fetchImpl, url, init, { timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1 } = {}) {
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (attempt < retries && isRetryableStatus(response.status)) {
        await response.body?.cancel?.().catch?.(() => {})
        await sleep(RETRY_DELAY_MS)
        continue
      }
      return { response }
    } catch (error) {
      lastError = error
      if (attempt < retries) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
    }
  }
  return {
    error: lastError?.name === "TimeoutError" ? "timeout" : "network_error",
  }
}

function unavailable(provider, code) {
  return { status: "unavailable", provider, code }
}

function statusCode(provider, status) {
  if (status === 401 || status === 403) return `${provider}_unauthorized`
  if (status === 402) return `${provider}_payment_required`
  if (status === 429) return `${provider}_rate_limited`
  return `${provider}_unavailable`
}

async function readJson(response) {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

/* ----------------------------------------
   Product DTO
----------------------------------------- */
// Only these fields leave the server. Raw provider payloads never do.
export function toProviderProduct({
  provider,
  barcode,
  productName,
  brand = "",
  imageUrl = null,
  ingredientsText = "",
  servingSizeText = null,
  packSizeText = null,
  retailer = null,
  retailerUrl = null,
  categoryTags = [],
  retrievedAt = new Date().toISOString(),
}) {
  const name = boundedText(productName, MAX_NAME_LENGTH)
  const image = httpsUrlOrNull(imageUrl)
  return {
    productName: name,
    name,
    brand: boundedText(brand, MAX_NAME_LENGTH),
    barcode,
    imageUrl: image,
    imageSourceUrl: image,
    imageProvider: image ? provider : null,
    ingredientsText: boundedText(ingredientsText),
    servingSizeText: boundedText(servingSizeText, 200) || null,
    packSizeText: boundedText(packSizeText, 200) || null,
    retailer,
    retailerUrl: httpsUrlOrNull(retailerUrl),
    categoryTags: Array.isArray(categoryTags)
      ? categoryTags.filter((tag) => typeof tag === "string").slice(0, 40)
      : [],
    sourceIngredients: [],
    active_ingredients_json: [],
    activeIngredientsJson: [],
    ingredient_count: 0,
    ingredientCount: 0,
    sourceStatus: 1,
    sourceStatusVerbose: provider,
    scanDataSource: provider,
    source: provider,
    verificationStatus: `${provider}_unverified`,
    verification_status: `${provider}_unverified`,
    hasIncompleteDetails: true,
    retrievedAt,
  }
}

/* ----------------------------------------
   Healthcare API
----------------------------------------- */
// Validates a ProductDetail. Required by the spec: source_url, sku, name.
// Nutritionals usually carry a supplement's per-serving amounts and are kept
// as label text for the app's existing ingredient extraction; nothing is
// parsed into doses here, so a missing amount never becomes zero. Retailer
// descriptions are marketing copy and are not used as ingredient data.
export function mapHealthcareApiProduct(payload, { barcode, retailer, retrievedAt }) {
  if (!isPlainObject(payload)) return null
  const name = trimString(payload.name)
  if (!name || !trimString(payload.sku) || !trimString(payload.source_url)) {
    return null
  }
  const reportedBarcode = trimString(payload.barcode_value)
  if (reportedBarcode && !sameBarcode(reportedBarcode, barcode)) {
    return null
  }

  const images = Array.isArray(payload.image_urls) ? payload.image_urls : []
  const labelText = [payload.nutritionals, payload.ingredients]
    .map((value) => trimString(value))
    .filter(Boolean)
    .join("\n")

  return toProviderProduct({
    provider: BARCODE_PROVIDERS.HEALTHCARE_API,
    barcode,
    productName: name,
    brand: trimString(payload.brand),
    imageUrl: images.map(httpsUrlOrNull).find(Boolean) ?? null,
    ingredientsText: labelText,
    packSizeText: trimString(payload.size) || null,
    retailer: HEALTHCARE_API_RETAILERS[retailer] ?? retailer,
    retailerUrl: payload.source_url,
    retrievedAt,
  })
}

export async function lookupHealthcareApi({ barcode, config, fetchImpl, now = () => new Date() }) {
  const provider = BARCODE_PROVIDERS.HEALTHCARE_API
  if (!config?.enabled || !config.apiKey) return { status: "skipped", provider }

  let invalidPayload = false
  let sawUnavailable = null
  // Retailers are asked one at a time and the first match wins, so a scan
  // costs one request when the first retailer stocks the product.
  for (const retailer of config.retailers) {
    const url = new URL(`/v1/${retailer}/products/search`, config.baseUrl)
    url.searchParams.set("query", barcode)
    url.searchParams.set("query_type", "barcode")

    const { response, error } = await fetchWithRetry(fetchImpl, url.toString(), {
      headers: { "X-API-Key": config.apiKey, Accept: "application/json" },
    })
    if (error) {
      sawUnavailable = `${provider}_${error}`
      continue
    }
    if (response.status === 404) {
      await response.body?.cancel?.().catch?.(() => {})
      continue
    }
    if (response.status === 422) {
      // Validation error: this retailer can't interpret the barcode.
      await response.body?.cancel?.().catch?.(() => {})
      continue
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch?.(() => {})
      sawUnavailable = statusCode(provider, response.status)
      // An auth or rate-limit failure applies to every retailer route.
      if ([401, 402, 403, 429].includes(response.status)) break
      continue
    }
    const payload = await readJson(response)
    if (!payload?.sku || !payload?.source_url || !payload?.name) invalidPayload = true
    const product = mapHealthcareApiProduct(payload, {
      barcode,
      retailer,
      retrievedAt: now().toISOString(),
    })
    // An invalid payload or a different barcode is treated as no match here.
    if (product) return { status: "found", provider, product }
  }

  return sawUnavailable ? unavailable(provider, sawUnavailable) : { status: "not_found", provider, measurementError: invalidPayload }
}

/* ----------------------------------------
   Go-UPC
----------------------------------------- */
export async function lookupGoUpc({ barcode, barcodeType = "", config, fetchImpl, now = () => new Date() }) {
  const provider = BARCODE_PROVIDERS.GO_UPC
  if (!config?.apiKey) return { status: "skipped", provider }

  const { response, error } = await fetchWithRetry(
    fetchImpl,
    `${GO_UPC_BASE_URL}/${encodeURIComponent(barcode)}`,
    { headers: { Authorization: `Bearer ${config.apiKey}` } }
  )
  if (error) return unavailable(provider, `${provider}_${error}`)
  if (response.status === 404) return { status: "not_found", provider }
  if (!response.ok) return unavailable(provider, statusCode(provider, response.status))

  const payload = await readJson(response)
  if (!isPlainObject(payload)) return { status: "not_found", provider, measurementError: true }
  const product = isPlainObject(payload?.product) ? payload.product : null
  if (!product || (payload.code != null && !sameBarcode(String(payload.code), barcode, barcodeType))) return { status: "not_found", provider }
  const brand = trimString(product.brand)
  const productName = trimString(product.name) || brand
  if (!productName) return { status: "not_found", provider }

  return {
    status: "found",
    provider,
    product: toProviderProduct({
      provider,
      barcode: trimString(payload?.code) || barcode,
      productName,
      brand,
      imageUrl: product.imageUrl,
      ingredientsText:
        typeof product.ingredients === "string"
          ? product.ingredients
          : trimString(product.ingredients?.text),
      retrievedAt: now().toISOString(),
    }),
  }
}

/* ----------------------------------------
   EAN-Search
----------------------------------------- */
function firstNonEmptyString(candidates) {
  for (const candidate of candidates) {
    const value = trimString(candidate)
    if (value) return value
  }
  return ""
}

export async function lookupEanSearch({ barcode, barcodeType = "", config, fetchImpl, now = () => new Date() }) {
  const provider = BARCODE_PROVIDERS.EAN_SEARCH
  if (!config?.token) return { status: "skipped", provider }

  // EAN-Search only accepts its token as a query parameter, so this URL is
  // never logged.
  const url = new URL(EAN_SEARCH_BASE_URL)
  url.searchParams.set("op", "barcode-lookup")
  url.searchParams.set("format", "json")
  url.searchParams.set("token", config.token)
  url.searchParams.set("ean", barcode)

  const { response, error } = await fetchWithRetry(fetchImpl, url.toString(), {})
  if (error) return unavailable(provider, `${provider}_${error}`)
  if (response.status === 404) return { status: "not_found", provider }
  if (!response.ok) return unavailable(provider, statusCode(provider, response.status))

  const payload = await readJson(response)
  if (!Array.isArray(payload) || (payload.some((item) => item?.error) &&
    !payload.some((item) => !item?.error || /(?:barcode|ean|product).*not found|no (?:product|barcode) found/i.test(String(item.error))))) {
    return { status: "not_found", provider, measurementError: true }
  }
  const product = Array.isArray(payload)
    ? payload.find((item) => isPlainObject(item) && !item.error) ?? null
    : null
  const productName = trimString(product?.name)
  if (!productName || (product.ean != null && !sameBarcode(String(product.ean), barcode, barcodeType))) return { status: "not_found", provider }

  return {
    status: "found",
    provider,
    product: toProviderProduct({
      provider,
      barcode: trimString(product.ean) || barcode,
      productName,
      imageUrl:
        firstNonEmptyString([
          product.image,
          product.imageUrl,
          product.image_url,
          product.imageLink,
          product.image_link,
        ]) ||
        (Array.isArray(product.images) ? firstNonEmptyString(product.images) : ""),
      retrievedAt: now().toISOString(),
    }),
  }
}

/* ----------------------------------------
   Open Food Facts
----------------------------------------- */
export async function lookupOpenFoodFacts({ barcode, barcodeType = "", fetchImpl, now = () => new Date() }) {
  const provider = BARCODE_PROVIDERS.OPEN_FOOD_FACTS
  const url = new URL(`${OPEN_FOOD_FACTS_BASE_URL}/${encodeURIComponent(barcode)}.json`)
  url.searchParams.set("fields", OPEN_FOOD_FACTS_FIELDS.join(","))

  const { response, error } = await fetchWithRetry(fetchImpl, url.toString(), {
    headers: { "User-Agent": OPEN_FOOD_FACTS_USER_AGENT },
  })
  if (error) return unavailable(provider, `${provider}_${error}`)
  if (response.status === 404) return { status: "not_found", provider }
  if (!response.ok) return unavailable(provider, statusCode(provider, response.status))

  const payload = await readJson(response)
  if (payload?.status !== 0 && !isPlainObject(payload?.product)) return { status: "not_found", provider, measurementError: true }
  if (payload?.status === 0) {
    return { status: "not_found", provider }
  }
  const product = payload.product
  const reportedCodes = [product.code, payload.code].filter((value) => value != null)
  if (!reportedCodes.length || reportedCodes.some((code) => !sameBarcode(String(code), barcode, barcodeType))) {
    return { status: "not_found", provider }
  }
  const productName = trimString(product.product_name) || trimString(product.product_name_en)
  if (!productName) return { status: "not_found", provider }

  return {
    status: "found",
    provider,
    product: toProviderProduct({
      provider,
      barcode,
      productName,
      brand: trimString(product.brands),
      imageUrl:
        trimString(product.image_url) ||
        trimString(product.selected_images?.front?.display?.en) ||
        trimString(product.selected_images?.front?.small?.en),
      ingredientsText:
        trimString(product.ingredients_text) || trimString(product.ingredients_text_en),
      servingSizeText: trimString(product.quantity) || null,
      categoryTags: product.categories_tags,
      retrievedAt: now().toISOString(),
    }),
  }
}

/* ----------------------------------------
   Cascade
----------------------------------------- */
const ADAPTERS = {
  [BARCODE_PROVIDERS.HEALTHCARE_API]: (args, config) =>
    lookupHealthcareApi({ ...args, config: config.healthcareApi }),
  [BARCODE_PROVIDERS.GO_UPC]: (args, config) => lookupGoUpc({ ...args, config: config.goUpc }),
  [BARCODE_PROVIDERS.EAN_SEARCH]: (args, config) =>
    lookupEanSearch({ ...args, config: config.eanSearch }),
  [BARCODE_PROVIDERS.OPEN_FOOD_FACTS]: (args) => lookupOpenFoodFacts(args),
}

// purpose "product": the full fallback chain, stopping at the first product.
// purpose "image": providers that supply images, for a catalogue/DSLD match
// that has no picture (the scanner's former Go-UPC cosmetic enrichment).
export async function resolveBarcodeFromProviders({
  barcode,
  barcodeType,
  config,
  fetchImpl,
  purpose = "product",
  logger = /** @type {{ log?: (...args: unknown[]) => void }} */ ({}),
  now = () => (globalThis.performance?.now?.() ?? Date.now()),
  // Optional AbortSignal (scan-barcode's resolve deadline): no provider is
  // asked once it fires and requests in flight are aborted, so nothing runs
  // on after the scan has been answered. Every provider not asked is
  // "unavailable", never "not found".
  signal = null,
}) {
  const retail = isRetailBarcodeType(barcodeType)
  const order =
    purpose === "image"
      ? [BARCODE_PROVIDERS.GO_UPC, BARCODE_PROVIDERS.HEALTHCARE_API].filter((name) =>
          config.order.includes(name)
        )
      : config.order
  const attempts = []

  for (const name of order) {
    // Open Food Facts only indexes retail EAN/UPC codes.
    if (name === BARCODE_PROVIDERS.OPEN_FOOD_FACTS && !retail) continue
    const adapter = ADAPTERS[name]
    // Measurement only (Phase 1): HTTP requests made, retries included, and
    // the time each provider took. The lookup itself is unchanged.
    let requests = 0
    const countedFetch = (url, init = {}) => {
      if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("aborted"))
      requests += 1
      return fetchImpl(url, signal ? { ...init, signal: combineAbortSignals(init.signal, signal) } : init)
    }
    const startedAt = now()
    let outcome
    if (signal?.aborted) {
      outcome = unavailable(name, "deadline_exceeded")
    } else {
      try {
        outcome = await adapter({ barcode, barcodeType, fetchImpl: countedFetch }, config)
      } catch {
        outcome = unavailable(name, `${name}_failed`)
      }
      if (signal?.aborted && outcome.status !== "found") outcome = unavailable(name, "deadline_exceeded")
    }
    attempts.push({
      provider: name,
      status: outcome.status,
      code: outcome.measurementError ? "invalid_provider_response" : outcome.code ?? null,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
      requests,
    })
    if (outcome.status === "found") {
      logger.log?.("[barcode-providers] resolved", { attempts })
      return { status: "found", provider: name, product: outcome.product, attempts }
    }
  }

  logger.log?.("[barcode-providers] no product", { attempts })
  // Not found only when every provider that was asked answered "not found";
  // otherwise the miss may be temporary and must not be treated as final.
  return attempts.some((attempt) => attempt.status === "unavailable")
    ? { status: "unavailable", attempts }
    : { status: "not_found", attempts }
}
