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
//   release  the scan failed or was abandoned; the reserved scan is returned.
// Retries with the same operation id never charge twice, and an operation id
// is bound to one barcode. Photo rescue of the same product continues the
// same operation in scan-supplement-photos.

import {
  ACCESS_ERROR_CODES,
  buildBarcodeResourceKey,
  interpretScanAdmission,
  normalizeOperationId,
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
  findCatalogProduct,
  lookupProviders,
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
      logger.error("[scan-barcode] authentication failed", error?.message)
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
      logger.error("[scan-barcode] quota check threw", error?.message)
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
        logger.error("[scan-barcode] tier resolution threw", error?.message)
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
        if (alreadySucceeded) {
          return jsonResponse({ status: "succeeded", recovered: true, usage })
        }
        const catalog = await findCatalogProduct(
          buildBarcodeLookupCandidates(params.barcode)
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
        return jsonResponse({
          status: "found",
          recovered: true,
          provider: trimString(decision.result.provider) || null,
          product: decision.result.product,
          usage,
        })
      }

      const outcome = await lookupProviders({
        barcode: params.barcode,
        barcodeType: params.barcodeType,
        purpose: params.purpose,
      })
      if (outcome?.status === "found") {
        if (
          metered &&
          !alreadySucceeded &&
          params.purpose === "product" &&
          hasUsableLabelText(outcome.product)
        ) {
          const rejected = await finalizeOrReject({
            userId,
            params,
            result: { provider: outcome.provider, product: outcome.product },
          })
          if (rejected) return rejected
        }
        return jsonResponse({
          status: "found",
          provider: outcome.provider,
          product: outcome.product,
          usage,
        })
      }
      if (outcome?.status === "not_found") {
        return jsonResponse({ status: "not_found", usage })
      }
      return failure(
        "We couldn't finish checking product databases. Please try again.",
        503,
        "provider_unavailable"
      )
    } catch (error) {
      logger.error("[scan-barcode] request failed", { action, message: error?.message })
      return failure("Something went wrong. Please try again.")
    }
  }
}
