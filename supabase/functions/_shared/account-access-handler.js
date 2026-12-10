// Request handling for the account-access Edge Function: the signed-in
// member's tier, capabilities and free monthly allowances. Dependencies are
// injected so the rules can be tested without Deno, Supabase or RevenueCat.

const MAX_BODY_BYTES = 1024

export function createAccountAccessHandler({
  authenticate,
  enforceQuota,
  resolveTier,
  buildAccess,
  corsHeaders = {},
  logger = console,
}) {
  function jsonResponse(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json", ...headers },
    })
  }

  return async function handleAccountAccessRequest(req) {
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
      logger.error("[account-access] authentication failed", error?.message)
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
      body = rawBody ? JSON.parse(rawBody) : {}
    } catch {
      body = null
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ error: "Invalid request body.", code: "invalid_request" }, 400)
    }
    // "refresh" is sent after a purchase or restore so the server re-checks
    // RevenueCat instead of using its short-lived cache.
    const forceRefresh = body.refresh === true

    let quota
    try {
      quota = await enforceQuota(userId)
    } catch (error) {
      logger.error("[account-access] quota check threw", error?.message)
      quota = null
    }
    if (!quota?.ok) {
      return jsonResponse(
        quota?.body ?? { error: "Rate limit check failed." },
        quota?.status ?? 500,
        quota?.headers ?? {}
      )
    }

    let tier
    try {
      tier = await resolveTier(userId, { forceRefresh })
    } catch (error) {
      logger.error("[account-access] tier resolution threw", error?.message)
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

    try {
      return jsonResponse(await buildAccess(userId, tier.tier))
    } catch (error) {
      logger.error("[account-access] usage lookup failed", error?.message)
      return jsonResponse(
        {
          error: "We couldn't load your allowances. Please try again.",
          code: "access_temporarily_unavailable",
        },
        503
      )
    }
  }
}
