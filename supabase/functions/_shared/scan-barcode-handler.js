// Request handling for the scan-barcode Edge Function. Dependencies are
// injected so the rules can be tested without Deno, Supabase, RevenueCat or
// the providers.
//
// One scan = one operation id chosen by the app. Actions:
//   begin    admit the scan (free tier: reserves one of the monthly scans) and
//            check SUPPRO's catalogue. A catalogue product with ingredients is
//            a successful scan, finalised here.
//   lookup   external providers (Healthcare API, Go-UPC, EAN-Search, Open Food
//            Facts). Only reachable with admission for the same barcode. A
//            product with label text is a successful scan, finalised here.
//   complete the app found usable results another way (DSLD match).
//   recover  the app is about to add a product the scan didn't find. The
//            server checks the miss itself (catalogue, then providers) and,
//            if it's genuine, converts the reservation into a free recovery.
//   release  the scan failed or was abandoned; the reserved scan is returned.
// Retries with the same operation id never charge twice, and an operation id
// is bound to one barcode. Photo rescue of the same product continues the
// same operation in scan-supplement-photos: free when it is a recovery,
// otherwise the reserved scan is charged when the photos succeed.
//
// A lookup that finds nothing (or a product without label text) grants the
// recovery straight away, so "recover" is usually an idempotent check.
//
// Stage B (current app): one action replaces begin, the app's own catalogue
// read and DSLD lookup, lookup and (usually) complete:
//   resolve  admit the scan, then catalogue -> DSLD -> providers on the server
//            (_shared/barcode-resolution.js), save what was found, charge a
//            free scan only when the result shows usable ingredients (the
//            app's own rule, features/scanner/scanIngredients.js) and grant
//            the recovery for a confirmed miss. Its aggregate measurement is
//            the only end-to-end identification measure. Older apps keep
//            begin/lookup/complete and contribute Stage A counters only.

import {
  catalogueCounters,
  COST_METRICS,
  lookupCounters,
  qualityCounters,
  resolutionCounters,
} from "./aggregate-measurement.js"
import { resolveBarcodeProduct } from "./barcode-resolution.js"
import { dsldMatchForResponse, dsldMatchIngredientRowCount } from "./dsld-scan-match.js"
import { identityBasisForStatus } from "./product-quality.js"
import { buildDsldSecondaryProduct } from "../../../features/scanner/dsldScanProduct.js"
import {
  buildMasterScanProduct,
  extractMasterIngredients,
  selectMasterRowByCandidates,
} from "../../../features/scanner/masterScanProduct.js"
import { hasUsableScanIngredients } from "../../../features/scanner/scanIngredients.js"
import {
  ACCESS_ERROR_CODES,
  buildBarcodeResourceKey,
  interpretScanAdmission,
  normalizeOperationId,
  normalizeRecoveryAllowance,
} from "./access-policy.js"
import {
  buildBarcodeLookupCandidates,
  canonicalizeBarcodeType,
  isValidBarcode,
  normalizeBarcode,
} from "./barcode-providers.js"

export const SCAN_BARCODE_ACTIONS = Object.freeze({
  BEGIN: "begin",
  LOOKUP: "lookup",
  COMPLETE: "complete",
  RECOVER: "recover",
  RELEASE: "release",
  RESOLVE: "resolve",
})

const MAX_BODY_BYTES = 2048
const COMPLETION_SOURCES = new Set(["dsld", "catalog", "provider"])

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function invalid(error, code = "invalid_request") {
  return { ok: false, status: 400, body: { error, code } }
}

export function validateScanBarcodeRequest(body) {
  if (!isPlainObject(body)) return invalid("Invalid request body.")
  const action = trimString(body.action)
  if (!Object.values(SCAN_BARCODE_ACTIONS).includes(action)) {
    return invalid("Unknown action.")
  }

  const operationId = normalizeOperationId(body.operationId)
  if (!operationId) {
    return invalid("A scan id is required.", ACCESS_ERROR_CODES.INVALID_OPERATION)
  }
  if (action === SCAN_BARCODE_ACTIONS.RELEASE) {
    return { ok: true, action, params: { operationId } }
  }

  const barcodeType = canonicalizeBarcodeType(body.barcodeType)
  const barcode = normalizeBarcode(body.barcode, barcodeType)
  if (!barcode || !isValidBarcode(barcode, barcodeType)) {
    return invalid("That barcode could not be read.", "invalid_barcode")
  }

  const purpose = trimString(body.purpose) === "image" ? "image" : "product"
  const source = trimString(body.source)
  return {
    ok: true,
    action,
    params: {
      operationId,
      barcode,
      barcodeType,
      resourceKey: buildBarcodeResourceKey(barcode),
      purpose,
      source: COMPLETION_SOURCES.has(source) ? source : "provider",
    },
  }
}

export function hasUsableLabelText(product) {
  return trimString(product?.ingredientsText).length > 0
}

export function createScanBarcodeHandler({
  authenticate,
  enforceQuota,
  resolveTier,
  admit,
  finalize,
  release,
  grantRecovery,
  findCatalogProduct,
  lookupProviders,
  // Optional. Saves a provider's product to the catalogue from the server's
  // own copy (the app's copy is never trusted). Resolves to the saved record
  // or null; a failure never affects the scan.
  persistProviderProduct = null,
  // Stage B "resolve" (all optional: without findCatalogRows the action is
  // refused exactly as by a server that predates it, so the app falls back).
  //   findCatalogRows(candidates)   -> catalogue rows (scan columns)
  //   lookupDsld({ barcode, barcodeType }) -> dsld-scan-match.js result
  //   fetchDsldLabel(dsldId)        -> NIH label JSON or null (cache hits)
  //   persistDsldLabel({ userId, label, barcode, barcodeType }) -> saved or null
  //   loadProductQuality({ productId, rawIngredients, signal }) -> quality
  findCatalogRows = null,
  lookupDsld = null,
  fetchDsldLabel = null,
  persistDsldLabel = null,
  loadProductQuality = null,
  dsldEnabled = true,
  // Optional paid-provider budget (quota "scan-provider-lookup"), asked
  // before every provider cascade or image lookup in any action:
  //   admitProviderLookup(userId) -> { ok } | { ok: false, status, body, headers }
  // A 429 refusal is returned to the app; any other failure is an outage.
  admitProviderLookup = null,
  // resolve: catalogue, DSLD and providers must answer within this time.
  // Past it the scan is answered "try again" (503 scan_timeout), lookups
  // still running are aborted and nothing can charge it afterwards: the
  // charge only ever happens in this request, after an in-time resolution.
  resolveDeadlineMs = 25000,
  now = () => (globalThis.performance?.now?.() ?? Date.now()),
  measurement = null,
  corsHeaders = {},
  logger = console,
}) {
  function jsonResponse(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json", ...headers },
    })
  }

  function failure(error, status = 500, code = undefined) {
    return jsonResponse(code ? { error, code } : { error }, status)
  }

  // Finalises a metered scan. Returns a Response when the result must not be
  // delivered (the reservation was released or expired meanwhile).
  async function finalizeOrReject({ userId, params, result }) {
    const finalized = await finalize({
      userId,
      operationId: params.operationId,
      resourceKey: params.resourceKey,
      result,
    })
    const status = trimString(finalized?.status)
    if (status === "succeeded" || status === "already_succeeded") return null
    const interpreted = interpretScanAdmission({
      status: status === "not_found" ? "operation_closed" : status,
    })
    return jsonResponse(interpreted.body, interpreted.status ?? 409)
  }

  // Converts an open reservation into a free recovery once the server has
  // confirmed the miss. Returns the response fields for the app.
  async function grantConfirmedRecovery({ userId, params, reason }) {
    const granted = await grantRecovery({
      userId,
      operationId: params.operationId,
      resourceKey: params.resourceKey,
      reason,
    })
    const status = trimString(granted?.status)
    const recoveries = normalizeRecoveryAllowance(granted?.recoveries)
    // At the monthly limit the database has already released the held scan,
    // so the usage returned is the allowance as it was before this scan.
    if (status === "recovery" || status === "recovery_limit") {
      return { status, recoveries, usage: granted?.usage ?? null }
    }
    if (status === "already_succeeded") return { status: "succeeded" }
    return {
      rejected: interpretScanAdmission({
        status: status === "operation_conflict" ? "operation_conflict" : "operation_closed",
      }),
    }
  }

  // Best effort during a lookup: the app asks again with "recover" if this
  // fails, so a database hiccup never fails the lookup itself.
  async function tryGrantRecoveryAfterLookup({ userId, params, reason }) {
    try {
      const catalog = await findCatalogProduct(
        buildBarcodeLookupCandidates(params.barcode, params.barcodeType)
      )
      if (catalog?.hasIngredients) return null
      const granted = await grantConfirmedRecovery({ userId, params, reason })
      return granted.rejected ? null : granted
    } catch (error) {
      logger.error("[scan-barcode] recovery grant failed")
      return null
    }
  }

  /* ---------- Paid provider budget and the resolve deadline ---------- */

  async function checkProviderBudget(userId) {
    if (!admitProviderLookup) return { ok: true }
    let admitted
    try {
      admitted = await admitProviderLookup(userId)
    } catch {
      admitted = null
    }
    if (admitted?.ok) return { ok: true }
    return admitted?.status === 429 ? { ok: false, refusal: admitted } : { ok: false }
  }

  function providerBudgetResponse(refusal) {
    return jsonResponse(
      refusal?.body ?? { error: "Too many new products looked up. Please try again later.", code: "rate_limit_exceeded" },
      429,
      refusal?.headers ?? {}
    )
  }

  const DEADLINE_EXCEEDED = Symbol("deadline_exceeded")

  function startDeadline(ms) {
    const controller = new AbortController()
    let timer = null
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort(new Error("deadline_exceeded"))
        resolve(DEADLINE_EXCEEDED)
      }, Math.max(1, Number(ms) || 25000))
    })
    return {
      signal: controller.signal,
      race: (promise) => Promise.race([promise, expired]),
      clear: () => clearTimeout(timer),
    }
  }

  /* ---------- Stage B: resolve ---------- */

  function catalogueRowFinder(params) {
    const candidates = buildBarcodeLookupCandidates(params.barcode, params.barcodeType)
    return async () => {
      const rows = await findCatalogRows(candidates)
      return selectMasterRowByCandidates(Array.isArray(rows) ? rows : [], candidates)
    }
  }

  async function safely(work) {
    try {
      return await work()
    } catch {
      return null
    }
  }

  // Saves a DSLD match from NIH's own label: the label the server fetched
  // while searching, or for a cache hit one label read (as the save path
  // always did). Never a second fetch of a label already held.
  async function saveDsldMatch({ userId, params, dsld }) {
    if (!persistDsldLabel) return null
    const label = dsld?.label ?? (fetchDsldLabel && dsld?.cacheDsldId != null
      ? await safely(() => fetchDsldLabel(String(dsld.cacheDsldId)))
      : null)
    if (!label) return null
    const saved = await safely(() => persistDsldLabel({
      userId, label, barcode: params.barcode, barcodeType: params.barcodeType,
    }))
    return saved && typeof saved === "object" && saved.productId ? saved : null
  }

  async function saveProviderProduct({ userId, params, providerOutcome }) {
    if (!persistProviderProduct) return null
    const saved = await safely(() => persistProviderProduct({
      userId, provider: providerOutcome.provider, product: providerOutcome.product,
      barcode: params.barcode, barcodeType: params.barcodeType,
    }))
    return saved && typeof saved === "object" && saved.productId ? saved : null
  }

  // Cosmetic: skipped (no image) when the member's provider budget is spent.
  async function imageForDsldMatch(params, userId, signal) {
    const budget = await checkProviderBudget(userId)
    if (!budget.ok) return null
    return safely(() => lookupProviders({
      barcode: params.barcode, barcodeType: params.barcodeType, purpose: "image", signal,
    }))
  }

  function imageFields(outcome) {
    if (outcome?.status !== "found" || !isPlainObject(outcome.product)) return null
    const { imageUrl, imageSourceUrl, imageProvider } = outcome.product
    return imageUrl ? { imageUrl, imageSourceUrl: imageSourceUrl ?? imageUrl, imageProvider: imageProvider ?? null } : null
  }

  function dsldSummary(dsld) {
    if (!dsld) return null
    return {
      checked: Boolean(dsld.checked),
      cacheHit: Boolean(dsld.cacheHit),
      confidence: dsld.confidence ?? null,
      ...(dsld.dsldMatch ? { match: dsldMatchForResponse(dsld.dsldMatch) } : {}),
    }
  }

  // A free scan is charged when its result shows usable ingredients. Returns
  // { response } when the result must be withheld, and whether this request
  // was a recognised duplicate of one that already succeeded.
  async function chargeScan({ userId, params, result }) {
    const finalized = await finalize({
      userId, operationId: params.operationId, resourceKey: params.resourceKey, result,
    })
    const status = trimString(finalized?.status)
    if (status === "succeeded") return { duplicate: false }
    if (status === "already_succeeded") return { duplicate: true }
    const interpreted = interpretScanAdmission({
      status: status === "not_found" ? "operation_closed" : status,
    })
    return { response: jsonResponse(interpreted.body, interpreted.status ?? 409) }
  }

  function scheduleResolutionMeasurement({ userId, rows, duplicate, quality }) {
    try {
      const session = measurement?.session?.(userId)
      if (!session) return
      const kept = duplicate ? rows.filter((row) => COST_METRICS.has(row.metric)) : rows
      session.deferredCounts(async (signal) => {
        if (duplicate || !quality) return kept
        let assessed = null
        if (quality.productId && loadProductQuality) {
          try {
            assessed = await loadProductQuality({ productId: quality.productId, rawIngredients: quality.rawIngredients, signal })
          } catch {
            assessed = null
          }
        }
        return [...kept, ...qualityCounters("resolution", "all", assessed, { rawIngredients: quality.rawIngredients })]
      })
    } catch { /* Measurement can never change a scan response. */ }
  }

  // A retry after a dropped response: the stored result, without paid
  // provider requests, charges or measurement.
  async function replayResolvedScan({ userId, params, decision, usage }) {
    const stored = decision.result
    if (isPlainObject(stored?.product)) {
      const row = await safely(catalogueRowFinder(params))
      return jsonResponse({
        status: "found", source: "provider", recovered: true, scan: "succeeded",
        provider: trimString(stored.provider) || null,
        product: stored.product,
        ...(row?.product_id ? { persisted: { productId: row.product_id } } : {}),
        usage,
      })
    }
    const replay = await resolveBarcodeProduct({
      barcodeType: params.barcodeType,
      findCatalogRow: catalogueRowFinder(params),
      lookupDsld: lookupDsld ? () => lookupDsld({ barcode: params.barcode, barcodeType: params.barcodeType, userId }) : null,
      dsldEnabled,
    })
    if (replay.source === "catalog") {
      return jsonResponse({ status: "found", source: "catalog", recovered: true, scan: "succeeded", catalogMatch: true, master: replay.row, usage })
    }
    if (replay.source === "dsld") {
      return jsonResponse({ status: "found", source: "dsld", recovered: true, scan: "succeeded", dsld: dsldSummary(replay.dsld), usage })
    }
    return failure("We couldn't finish checking product databases. Please try again.", 503, "provider_unavailable")
  }

  async function resolveScan({ userId, params, decision, metered, alreadySucceeded, usage, receivedAt }) {
    if (decision.recovery) {
      return jsonResponse({ status: "not_found", recovery: "recovery", scan: "recovery", usage })
    }
    if (alreadySucceeded) return replayResolvedScan({ userId, params, decision, usage })

    const deadline = startDeadline(resolveDeadlineMs)
    try {
      return await resolveWithinDeadline({ userId, params, metered, usage, receivedAt, deadline })
    } finally {
      deadline.clear()
    }
  }

  async function resolveWithinDeadline({ userId, params, metered, usage, receivedAt, deadline }) {
    let providerRefusal = null
    const resolution = await deadline.race(resolveBarcodeProduct({
      barcodeType: params.barcodeType,
      findCatalogRow: catalogueRowFinder(params),
      lookupDsld: lookupDsld ? () => lookupDsld({ barcode: params.barcode, barcodeType: params.barcodeType, userId }) : null,
      lookupProviders: async () => {
        const budget = await checkProviderBudget(userId)
        if (budget.refusal) {
          providerRefusal = budget.refusal
          return { status: "rate_limited", attempts: [] }
        }
        if (!budget.ok) return { status: "unavailable", attempts: [] }
        return lookupProviders({
          barcode: params.barcode, barcodeType: params.barcodeType, purpose: "product", signal: deadline.signal,
        })
      },
      dsldEnabled,
    }))

    if (resolution === DEADLINE_EXCEEDED) {
      // Lookups still running were aborted; whatever they return later is
      // dropped, so they can never charge, save or count anything.
      scheduleResolutionMeasurement({
        userId,
        rows: resolutionCounters({ outcome: "unavailable", latencyMs: now() - receivedAt }),
        duplicate: false,
        quality: null,
      })
      return failure("Checking product databases took too long. Please try again.", 503, "scan_timeout")
    }

    // Stage A counters continue unchanged for this path.
    const rows = []
    const catalogueFound = resolution.steps.catalogue === "found"
    rows.push(...catalogueCounters(resolution.steps.catalogue === "unavailable" ? null : {
      found: catalogueFound,
      hasIngredients: catalogueFound && Number(resolution.row?.ingredient_count) > 0,
    }))
    if (resolution.outcome === "rate_limited") {
      // A refused request, not a resolution: no Stage B outcome is counted.
      scheduleResolutionMeasurement({ userId, rows, duplicate: false, quality: null })
      return providerBudgetResponse(providerRefusal)
    }
    if (resolution.providers) rows.push(...lookupCounters(resolution.providers, true))

    let response
    let scan = metered ? "reserved" : "unmetered"
    let duplicate = false
    let quality = null
    let basis = null

    if (resolution.failure) {
      rows.push(...resolutionCounters({ outcome: "unavailable", latencyMs: now() - receivedAt }))
      scheduleResolutionMeasurement({ userId, rows, duplicate: false, quality: null })
      return failure("Something went wrong. Please try again.")
    }

    if (resolution.source === "catalog") {
      const product = buildMasterScanProduct(resolution.row, params.barcode)
      if (metered && hasUsableScanIngredients(product)) {
        const charged = await chargeScan({ userId, params, result: { source: "catalog" } })
        if (charged.response) return charged.response
        duplicate = charged.duplicate
        scan = "succeeded"
      }
      basis = identityBasisForStatus(resolution.row.verification_status)
      quality = {
        productId: trimString(resolution.row.product_id),
        rawIngredients: extractMasterIngredients(resolution.row.active_ingredients_json).length > 0 ||
          Number(resolution.row.ingredient_count) > 0,
      }
      response = { status: "found", source: "catalog", catalogMatch: true, master: resolution.row }
    } else if (resolution.source === "dsld") {
      const dsld = resolution.dsld
      const product = buildDsldSecondaryProduct({ barcode: params.barcode, product: null, dsldMatch: dsld.dsldMatch, sourceDecision: null })
      if (metered && hasUsableScanIngredients(product)) {
        const charged = await chargeScan({ userId, params, result: { source: "dsld" } })
        if (charged.response) return charged.response
        duplicate = charged.duplicate
        scan = "succeeded"
      }
      const [persisted, image] = await Promise.all([
        saveDsldMatch({ userId, params, dsld }),
        imageForDsldMatch(params, userId, deadline.signal),
      ])
      if (image) rows.push(...lookupCounters(image, false))
      basis = "nih_label"
      quality = { productId: trimString(persisted?.productId), rawIngredients: dsldMatchIngredientRowCount(dsld.dsldMatch) > 0 }
      response = {
        status: "found", source: "dsld", catalogMatch: false, dsld: dsldSummary(dsld),
        ...(imageFields(image) ? { image: imageFields(image) } : {}),
        ...(persisted ? { persisted } : {}),
      }
    } else if (resolution.source === "provider") {
      const providerOutcome = resolution.providers
      const hasLabel = hasUsableLabelText(providerOutcome.product)
      if (metered && hasLabel) {
        const charged = await chargeScan({ userId, params,
          result: { provider: providerOutcome.provider, product: providerOutcome.product } })
        if (charged.response) return charged.response
        duplicate = charged.duplicate
        scan = "succeeded"
      }
      const [persisted, recovery] = await Promise.all([
        saveProviderProduct({ userId, params, providerOutcome }),
        metered && !hasLabel ? safely(() => grantConfirmedRecovery({ userId, params, reason: "no_label_text" })) : null,
      ])
      const granted = recovery && !recovery.rejected ? recovery : null
      if (granted) scan = granted.status
      basis = "provider_listing"
      quality = { productId: trimString(persisted?.productId), rawIngredients: hasLabel }
      response = {
        status: "found", source: "provider", catalogMatch: false,
        provider: providerOutcome.provider, product: providerOutcome.product,
        ...(resolution.dsld ? { dsld: dsldSummary(resolution.dsld) } : {}),
        ...(persisted ? { persisted } : {}),
        ...(granted ? { recovery: granted.status, recoveries: granted.recoveries } : {}),
        ...(granted?.usage ? { usage: granted.usage } : {}),
      }
    } else {
      const providerStatus = resolution.providers?.status
      if (resolution.providers && providerStatus !== "not_found") {
        // An outage can't confirm a miss; the reservation stays for a retry.
        rows.push(...resolutionCounters({ outcome: "unavailable", latencyMs: now() - receivedAt }))
        scheduleResolutionMeasurement({ userId, rows, duplicate: false, quality: null })
        return failure("We couldn't finish checking product databases. Please try again.", 503, "provider_unavailable")
      }
      // The providers' own "not found" grants the recovery, as lookup does.
      // Paths that never reached them (non-retail codes) use "recover".
      const recovery = metered && providerStatus === "not_found"
        ? await safely(() => grantConfirmedRecovery({ userId, params, reason: "not_found" }))
        : null
      const granted = recovery && !recovery.rejected ? recovery : null
      if (granted) scan = granted.status
      response = {
        status: "not_found", catalogMatch: false,
        ...(resolution.dsld ? { dsld: dsldSummary(resolution.dsld) } : {}),
        ...(granted ? { recovery: granted.status, recoveries: granted.recoveries } : {}),
        ...(granted?.usage ? { usage: granted.usage } : {}),
      }
    }

    rows.push(...resolutionCounters({
      outcome: resolution.outcome,
      source: resolution.source === "catalog" ? "catalogue" : resolution.source,
      basis,
      latencyMs: now() - receivedAt,
    }))
    scheduleResolutionMeasurement({
      userId, rows, duplicate,
      quality: resolution.outcome === "identified" ? quality : null,
    })
    return jsonResponse({ usage, ...response, scan })
  }

  return async function handleScanBarcodeRequest(req) {
    const receivedAt = now()
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders })
    }
    if (req.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405)
    }

    let auth
    try {
      auth = await authenticate(req.headers.get("Authorization"))
    } catch (error) {
      logger.error("[scan-barcode] authentication failed")
      return jsonResponse({ error: "Unauthorized" }, 401)
    }
    if (!auth?.ok || !auth.user?.id || auth.user.is_anonymous === true) {
      return jsonResponse(auth?.body ?? { error: "Unauthorized" }, auth?.status ?? 401)
    }
    const userId = auth.user.id
    function measure(build) {
      try {
        measurement?.counts(userId, build())?.catch?.(() => {})
      } catch { /* Measurement cannot change a scan response. */ }
    }

    const rawBody = await req.text().catch(() => "")
    if (rawBody.length > MAX_BODY_BYTES) {
      return jsonResponse({ error: "Request too large.", code: "invalid_request" }, 413)
    }
    let body = null
    try {
      body = rawBody ? JSON.parse(rawBody) : null
    } catch {
      body = null
    }
    const request = validateScanBarcodeRequest(body)
    if (!request.ok) return jsonResponse(request.body, request.status)
    const { action, params } = request
    if (action === SCAN_BARCODE_ACTIONS.RESOLVE && !findCatalogRows) {
      return jsonResponse(invalid("Unknown action.").body, 400)
    }

    let quota
    try {
      quota = await enforceQuota(userId)
    } catch (error) {
      logger.error("[scan-barcode] quota check threw")
      quota = null
    }
    if (!quota?.ok) {
      return jsonResponse(
        quota?.body ?? { error: "Rate limit check failed." },
        quota?.status ?? 500,
        quota?.headers ?? {}
      )
    }

    try {
      if (action === SCAN_BARCODE_ACTIONS.RELEASE) {
        const released = await release({ userId, operationId: params.operationId })
        return jsonResponse({ status: trimString(released?.status) || "not_found" })
      }

      // Premium is resolved before any provider work. An outage is reported as
      // temporarily unavailable, never as a paywall or a spent free scan.
      let tier
      try {
        tier = await resolveTier(userId)
      } catch (error) {
        logger.error("[scan-barcode] tier resolution threw")
        tier = null
      }
      if (!tier?.ok) {
        return jsonResponse(
          tier?.body ?? {
            error: "We couldn't check your SUPPRO Premium status. Please try again.",
            code: ACCESS_ERROR_CODES.ACCESS_TEMPORARILY_UNAVAILABLE,
          },
          tier?.status ?? 503
        )
      }
      const isPremium = tier.tier === "premium"

      const admission = await admit({
        userId,
        operationId: params.operationId,
        resourceKey: params.resourceKey,
        isPremium,
      })
      const decision = interpretScanAdmission(admission)
      if (decision.action === "reject") {
        return jsonResponse(decision.body, decision.status)
      }
      const usage = admission?.usage ?? null
      const alreadySucceeded = decision.action === "recover"
      const metered = decision.metered === true

      if (action === SCAN_BARCODE_ACTIONS.RESOLVE) {
        return await resolveScan({ userId, params, decision, metered, alreadySucceeded, usage, receivedAt })
      }

      if (action === SCAN_BARCODE_ACTIONS.BEGIN) {
        if (decision.recovery) return jsonResponse({ status: "recovery", usage })
        if (alreadySucceeded) {
          return jsonResponse({ status: "succeeded", recovered: true, usage })
        }
        let catalog
        try {
          catalog = await findCatalogProduct(
            buildBarcodeLookupCandidates(params.barcode, params.barcodeType)
          )
        } catch (error) {
          measure(() => catalogueCounters(null))
          throw error
        }
        measure(() => catalogueCounters(catalog))
        if (catalog?.hasIngredients && metered) {
          const rejected = await finalizeOrReject({
            userId,
            params,
            result: { source: "catalog" },
          })
          if (rejected) return rejected
        }
        return jsonResponse({
          status: catalog?.hasIngredients ? "succeeded" : metered ? "reserved" : "unmetered",
          catalogMatch: Boolean(catalog?.found),
          usage,
        })
      }

      if (action === SCAN_BARCODE_ACTIONS.RECOVER) {
        if (decision.recovery) {
          return jsonResponse({ status: "recovery", usage })
        }
        if (!metered) {
          // Premium isn't metered; a scan that already succeeded has nothing
          // to recover (improving it with photos is free anyway).
          return jsonResponse({ status: alreadySucceeded ? "succeeded" : "unmetered", usage })
        }
        const catalog = await findCatalogProduct(
          buildBarcodeLookupCandidates(params.barcode, params.barcodeType)
        )
        if (catalog?.hasIngredients) {
          return jsonResponse({ status: "not_eligible", reason: "catalog_product", usage })
        }
        const budget = await checkProviderBudget(userId)
        if (budget.refusal) return providerBudgetResponse(budget.refusal)
        if (!budget.ok) {
          return failure("We couldn't finish checking product databases. Please try again.", 503, "provider_unavailable")
        }
        const outcome = await lookupProviders({
          barcode: params.barcode,
          barcodeType: params.barcodeType,
          purpose: "product",
        })
        measure(() => lookupCounters(outcome, false))
        if (outcome?.status === "found" && hasUsableLabelText(outcome.product)) {
          return jsonResponse({ status: "not_eligible", reason: "provider_product", usage })
        }
        if (outcome?.status !== "found" && outcome?.status !== "not_found") {
          // An outage can't confirm a miss; the reservation stays as it was.
          return failure(
            "We couldn't finish checking product databases. Please try again.",
            503,
            "provider_unavailable"
          )
        }
        const granted = await grantConfirmedRecovery({
          userId,
          params,
          reason: outcome.status === "found" ? "no_label_text" : "not_found",
        })
        if (granted.rejected) {
          return jsonResponse(granted.rejected.body, granted.rejected.status ?? 409)
        }
        return jsonResponse({ ...granted, usage: granted.usage ?? usage })
      }

      if (action === SCAN_BARCODE_ACTIONS.COMPLETE) {
        if (metered && !alreadySucceeded) {
          const rejected = await finalizeOrReject({
            userId,
            params,
            result: { source: params.source },
          })
          if (rejected) return rejected
        }
        return jsonResponse({ status: "succeeded", usage })
      }

      // lookup: a retry after a dropped response gets the stored product
      // instead of new provider requests.
      if (
        alreadySucceeded &&
        params.purpose === "product" &&
        isPlainObject(decision.result?.product)
      ) {
        let persisted = decision.result.persisted
        if (!persisted?.productId) {
          try {
            const catalog = await findCatalogProduct(buildBarcodeLookupCandidates(params.barcode, params.barcodeType))
            if (catalog?.productId) persisted = { productId: catalog.productId }
          } catch { /* The finalized provider result is still available. */ }
        }
        return jsonResponse({
          status: "found",
          recovered: true,
          provider: trimString(decision.result.provider) || null,
          product: decision.result.product,
          ...(persisted?.productId ? { persisted } : {}),
          usage,
        })
      }

      if (decision.recovery) {
        return jsonResponse({ status: "not_found", recovery: "recovery", usage })
      }

      const budget = await checkProviderBudget(userId)
      if (budget.refusal) return providerBudgetResponse(budget.refusal)
      if (!budget.ok) {
        return failure("We couldn't finish checking product databases. Please try again.", 503, "provider_unavailable")
      }
      const outcome = await lookupProviders({
        barcode: params.barcode,
        barcodeType: params.barcodeType,
        purpose: params.purpose,
      })
      measure(() => lookupCounters(outcome, params.purpose === "product"))
      if (outcome?.status === "found") {
        const isProduct = params.purpose === "product"
        if (!isProduct) {
          const { barcode, imageUrl, imageSourceUrl, imageProvider } = outcome.product
          return jsonResponse({ status: "found", provider: outcome.provider,
            product: { barcode, imageUrl, imageSourceUrl, imageProvider }, usage })
        }
        const hasLabel = hasUsableLabelText(outcome.product)
        if (metered && !alreadySucceeded && hasLabel) {
          const rejected = await finalizeOrReject({ userId, params,
            result: { provider: outcome.provider, product: outcome.product } })
          if (rejected) return rejected
        }
        const save = async () => {
          if (!persistProviderProduct) return null
          try {
            return await persistProviderProduct({ userId, provider: outcome.provider, product: outcome.product,
              barcode: params.barcode, barcodeType: params.barcodeType })
          } catch { return null }
        }
        const [persisted, recovery] = await Promise.all([
          save(),
          metered && !hasLabel ? tryGrantRecoveryAfterLookup({ userId, params, reason: "no_label_text" }) : null,
        ])
        return jsonResponse({
          status: "found",
          provider: outcome.provider,
          product: outcome.product,
          ...(persisted && typeof persisted === "object" && persisted.productId
            ? { persisted }
            : {}),
          ...(recovery
            ? { recovery: recovery.status, recoveries: recovery.recoveries }
            : {}),
          usage: recovery?.usage ?? usage,
        })
      }
      if (outcome?.status === "not_found") {
        const recovery =
          metered && params.purpose === "product"
            ? await tryGrantRecoveryAfterLookup({ userId, params, reason: "not_found" })
            : null
        return jsonResponse({
          status: "not_found",
          ...(recovery
            ? { recovery: recovery.status, recoveries: recovery.recoveries }
            : decision.recovery
              ? { recovery: "recovery" }
              : {}),
          usage: recovery?.usage ?? usage,
        })
      }
      return failure(
        "We couldn't finish checking product databases. Please try again.",
        503,
        "provider_unavailable"
      )
    } catch (error) {
      logger.error("[scan-barcode] request failed", { action })
      return failure("Something went wrong. Please try again.")
    }
  }
}
