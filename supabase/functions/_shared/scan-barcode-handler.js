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

  return async function handleScanBarcodeRequest(req) {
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

      if (action === SCAN_BARCODE_ACTIONS.BEGIN) {
        if (decision.recovery) return jsonResponse({ status: "recovery", usage })
        if (alreadySucceeded) {
          return jsonResponse({ status: "succeeded", recovered: true, usage })
        }
        const catalog = await findCatalogProduct(
          buildBarcodeLookupCandidates(params.barcode, params.barcodeType)
        )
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
        const outcome = await lookupProviders({
          barcode: params.barcode,
          barcodeType: params.barcodeType,
          purpose: "product",
        })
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

      const outcome = await lookupProviders({
        barcode: params.barcode,
        barcodeType: params.barcodeType,
        purpose: params.purpose,
      })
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
