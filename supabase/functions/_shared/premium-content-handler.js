// Request handling for the premium-content Edge Function: detailed evidence
// and rankings. The current app reads them only through here. The database
// stops the app's own roles reading them directly only once the deferred
// lockdown (supabase/migrations-deferred/202611280002_protect_premium_evidence.sql)
// is applied in Phase 3. Every action needs a
// verified Premium entitlement; an outage is "temporarily unavailable", never
// a paywall. Dependencies are injected for testing.
//
// Actions return the same row shapes the app's former direct queries did.

export const PREMIUM_CONTENT_ACTIONS = Object.freeze({
  // Benefit labels and icons for the Rankings tab.
  RANKING_BENEFITS: "ranking_benefits",
  // Supplements ranked for one benefit.
  BENEFIT_RANKING: "benefit_ranking",
  // Products ranked for one benefit (get_product_benefit_rankings).
  PRODUCT_BENEFIT_RANKINGS: "product_benefit_rankings",
  // Evidence summaries and benefit rows for specific supplements.
  SUPPLEMENT_EVIDENCE: "supplement_evidence",
  // Benefit scores for the given labels (rank position on a benefit).
  BENEFIT_LABEL_SCORES: "benefit_label_scores",
  // Supplement-by-benefit evidence used to ground AI chat answers.
  EVIDENCE_CATALOG: "evidence_catalog",
})

const MAX_BODY_BYTES = 4096
const MAX_IDS = 20
const MAX_LABELS = 20
const MAX_LABEL_LENGTH = 80
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function invalid(error) {
  return { ok: false, status: 400, body: { error, code: "invalid_request" } }
}

function normalizeLabel(value) {
  const label = trimString(value)
  return label && label.length <= MAX_LABEL_LENGTH ? label : ""
}

function nullableNumber(value) {
  if (value === null || value === undefined) return null
  return Number.isFinite(value) ? value : undefined
}

function nullableString(value, maxLength = 300) {
  if (value === null || value === undefined) return null
  return typeof value === "string" && value.length <= maxLength ? value : undefined
}

function nullableUuid(value) {
  if (value === null || value === undefined) return null
  const id = trimString(value).toLowerCase()
  return UUID_PATTERN.test(id) ? id : undefined
}

function validateProductRankingArgs(args) {
  if (!isPlainObject(args)) return null
  const benefitKey = trimString(args.p_benefit_key)
  const calculationVersion = trimString(args.p_calculation_version)
  const limit = Number(args.p_limit)
  if (
    !benefitKey ||
    benefitKey.length > 100 ||
    !calculationVersion ||
    calculationVersion.length > 100 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    return null
  }
  const cursor = {
    p_after_product_benefit_score: nullableNumber(args.p_after_product_benefit_score),
    p_after_overall_evidence_sort_score: nullableNumber(
      args.p_after_overall_evidence_sort_score
    ),
    p_after_verification_precedence: nullableNumber(args.p_after_verification_precedence),
    p_after_normalized_product_name: nullableString(args.p_after_normalized_product_name),
    p_after_product_id: nullableUuid(args.p_after_product_id),
  }
  if (Object.values(cursor).some((value) => value === undefined)) return null
  return {
    p_benefit_key: benefitKey,
    p_calculation_version: calculationVersion,
    p_limit: limit,
    ...cursor,
  }
}

export function validatePremiumContentRequest(body) {
  if (!isPlainObject(body)) return invalid("Invalid request body.")
  const action = trimString(body.action)
  if (!Object.values(PREMIUM_CONTENT_ACTIONS).includes(action)) {
    return invalid("Unknown action.")
  }

  switch (action) {
    case PREMIUM_CONTENT_ACTIONS.RANKING_BENEFITS:
    case PREMIUM_CONTENT_ACTIONS.EVIDENCE_CATALOG:
      return { ok: true, action, params: {} }
    case PREMIUM_CONTENT_ACTIONS.BENEFIT_RANKING: {
      const benefitLabel = normalizeLabel(body.benefitLabel)
      return benefitLabel
        ? { ok: true, action, params: { benefitLabel } }
        : invalid("Choose a benefit.")
    }
    case PREMIUM_CONTENT_ACTIONS.BENEFIT_LABEL_SCORES: {
      const labels = Array.isArray(body.labels)
        ? [...new Set(body.labels.map(normalizeLabel).filter(Boolean))]
        : []
      return labels.length && labels.length <= MAX_LABELS
        ? { ok: true, action, params: { labels } }
        : invalid("Invalid benefits.")
    }
    case PREMIUM_CONTENT_ACTIONS.SUPPLEMENT_EVIDENCE: {
      const ids = Array.isArray(body.supplementIds)
        ? [
            ...new Set(
              body.supplementIds
                .map((id) => trimString(id).toLowerCase())
                .filter((id) => UUID_PATTERN.test(id))
            ),
          ]
        : []
      return ids.length && ids.length <= MAX_IDS
        ? { ok: true, action, params: { supplementIds: ids } }
        : invalid("Invalid supplements.")
    }
    case PREMIUM_CONTENT_ACTIONS.PRODUCT_BENEFIT_RANKINGS: {
      const args = validateProductRankingArgs(body.args)
      return args ? { ok: true, action, params: { args } } : invalid("Invalid ranking request.")
    }
    default:
      return invalid("Unknown action.")
  }
}

export function createPremiumContentHandler({
  authenticate,
  enforceQuota,
  resolveTier,
  runQuery,
  corsHeaders = {},
  logger = console,
}) {
  function jsonResponse(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json", ...headers },
    })
  }

  return async function handlePremiumContentRequest(req) {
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
      logger.error("[premium-content] authentication failed", error?.message)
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
    const request = validatePremiumContentRequest(body)
    if (!request.ok) return jsonResponse(request.body, request.status)

    let tier
    try {
      tier = await resolveTier(userId)
    } catch (error) {
      logger.error("[premium-content] tier resolution threw", error?.message)
      tier = null
    }
    if (!tier?.ok) {
      return jsonResponse(
        tier?.body ?? {
          error: "We couldn't check your SUPPRO Premium status. Please try again.",
          code: "access_temporarily_unavailable",
        },
        tier?.status ?? 503
      )
    }
    if (tier.tier !== "premium") {
      return jsonResponse(
        { error: "This is part of SUPPRO Premium.", code: "premium_required" },
        403
      )
    }

    let quota
    try {
      quota = await enforceQuota(userId)
    } catch (error) {
      logger.error("[premium-content] quota check threw", error?.message)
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
      const data = await runQuery(request.action, request.params)
      return jsonResponse({ data: data ?? [] })
    } catch (error) {
      logger.error("[premium-content] query failed", {
        action: request.action,
        code: error?.code ?? null,
      })
      return jsonResponse({ error: "Something went wrong. Please try again." }, 500)
    }
  }
}
