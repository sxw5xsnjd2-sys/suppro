export const EDGE_FUNCTION_QUOTAS = {
  "ai-supplement-chat": {
    quotaKey: "ai_supplement_chat",
    functionName: "ai-supplement",
    shortWindowSeconds: 60,
    shortWindowLimit: 6,
    dailyLimit: 200,
    shortWindowMessage:
      "Too many AI chat requests. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily AI chat limit reached. Please try again tomorrow.",
  },
  "ai-supplement-summary": {
    quotaKey: "ai_supplement_summary",
    functionName: "ai-supplement",
    shortWindowSeconds: 60,
    shortWindowLimit: 10,
    dailyLimit: 200,
    shortWindowMessage:
      "Too many AI summary requests. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily AI summary limit reached. Please try again tomorrow.",
  },
  "scan-supplement-photos": {
    quotaKey: "scan_supplement_photos",
    functionName: "scan-supplement-photos",
    shortWindowSeconds: 600,
    shortWindowLimit: 4,
    dailyLimit: 30,
    shortWindowMessage:
      "Too many photo scan requests. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "Daily photo scan limit reached. Please try again tomorrow.",
  },
  "enrich-product-image": {
    quotaKey: "enrich_product_image",
    functionName: "enrich-product-image",
    shortWindowSeconds: 600,
    shortWindowLimit: 2,
    dailyLimit: 20,
    shortWindowMessage:
      "Too many image enrichment requests. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "Daily image enrichment limit reached. Please try again tomorrow.",
  },
  "queue-missing-active-ingredients": {
    quotaKey: "queue_missing_active_ingredients",
    functionName: "queue-missing-active-ingredients",
    shortWindowSeconds: 600,
    shortWindowLimit: 10,
    dailyLimit: 50,
    shortWindowMessage:
      "Too many catalog review queue requests. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "Daily catalog review queue limit reached. Please try again tomorrow.",
  },
  "search-supplement-products": {
    quotaKey: "search_supplement_products",
    functionName: "search-supplement-products",
    shortWindowSeconds: 60,
    shortWindowLimit: 30,
    dailyLimit: 500,
    shortWindowMessage:
      "Too many product searches. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily product search limit reached. Please try again tomorrow.",
  },
  "stacks-discovery": {
    quotaKey: "stacks_discovery",
    functionName: "stacks-discovery",
    shortWindowSeconds: 60,
    shortWindowLimit: 60,
    dailyLimit: 1500,
    shortWindowMessage:
      "Too many searches. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily Discover People limit reached. Please try again tomorrow.",
  },
  "stacks-moderation": {
    quotaKey: "stacks_moderation",
    functionName: "stacks-discovery",
    shortWindowSeconds: 60,
    shortWindowLimit: 20,
    dailyLimit: 200,
    shortWindowMessage:
      "Too many requests. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily report and block limit reached. Please try again tomorrow.",
  },
  "profile-avatar": {
    quotaKey: "profile_avatar",
    functionName: "profile-avatar",
    shortWindowSeconds: 600,
    shortWindowLimit: 10,
    dailyLimit: 30,
    shortWindowMessage:
      "Too many profile picture changes. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "Daily profile picture limit reached. Please try again tomorrow.",
  },
  "profile-avatar-read": {
    quotaKey: "profile_avatar_read",
    functionName: "profile-avatar",
    shortWindowSeconds: 60,
    shortWindowLimit: 30,
    dailyLimit: 1000,
    shortWindowMessage:
      "Too many requests. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily profile picture limit reached. Please try again tomorrow.",
  },
  "account-access": {
    quotaKey: "account_access",
    functionName: "account-access",
    shortWindowSeconds: 60,
    shortWindowLimit: 30,
    dailyLimit: 1000,
    shortWindowMessage:
      "Too many requests. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily account check limit reached. Please try again tomorrow.",
  },
  // Counts every barcode request (resolve, or start, provider lookup and
  // finish for the fallback flow). The monthly free-scan allowance is
  // separate and enforced in the database; paid provider lookups also have
  // their own budget ("scan-provider-lookup").
  "scan-barcode": {
    quotaKey: "scan_barcode",
    functionName: "scan-barcode",
    shortWindowSeconds: 60,
    shortWindowLimit: 40,
    dailyLimit: 600,
    shortWindowMessage:
      "Too many scans. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily scan limit reached. Please try again tomorrow.",
  },
  // Uncached NIH DSLD lookups per member (scan-barcode's server lookup; see
  // _shared/dsld-guard.js). The hourly limit can be changed with
  // SCAN_DSLD_ACCOUNT_HOURLY_LIMIT. A refusal only skips NIH for that scan:
  // these messages are never shown.
  "scan-dsld-lookup": {
    quotaKey: "scan_dsld_lookup",
    functionName: "scan-barcode",
    shortWindowSeconds: 3600,
    shortWindowLimit: 30,
    dailyLimit: 240,
    shortWindowMessage:
      "Too many new products checked. Please wait and try again.",
    dailyLimitMessage:
      "Daily new product limit reached. Please try again tomorrow.",
  },
  // Paid provider lookups per member: the Healthcare API -> Go-UPC ->
  // EAN-Search -> Open Food Facts cascade runs only for barcodes that are not
  // in SUPPRO's catalogue or NIH's DSLD. Counted once per cascade (and per
  // image lookup), whatever the action. Since one "resolve" request replaced
  // begin + lookup, the per-request "scan-barcode" limit alone would allow
  // twice the paid lookups it used to; this keeps paid usage bounded while
  // catalogue scans stay unaffected.
  "scan-provider-lookup": {
    quotaKey: "scan_provider_lookup",
    functionName: "scan-barcode",
    shortWindowSeconds: 600,
    shortWindowLimit: 30,
    dailyLimit: 200,
    shortWindowMessage:
      "You've looked up a lot of new products in a short time. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "You've reached today's limit for looking up new products. Please try again tomorrow.",
  },
  "premium-content": {
    quotaKey: "premium_content",
    functionName: "premium-content",
    shortWindowSeconds: 60,
    shortWindowLimit: 60,
    dailyLimit: 2000,
    shortWindowMessage:
      "Too many requests. Please wait a minute and try again.",
    dailyLimitMessage:
      "Daily research limit reached. Please try again tomorrow.",
  },
  // Catalogue saves started by a member (directly, or through scan-barcode).
  "persist-product": {
    quotaKey: "persist_product",
    functionName: "persist-go-upc-product",
    shortWindowSeconds: 600,
    shortWindowLimit: 20,
    dailyLimit: 80,
    shortWindowMessage:
      "Too many products saved. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "Daily product save limit reached. Please try again tomorrow.",
  },
  // Every member's saves together, in one shared bucket. The daily limit is
  // PERSIST_PRODUCT_GLOBAL_DAILY_LIMIT (default 500).
  "persist-product-global": {
    quotaKey: "persist_product_global",
    functionName: "persist-go-upc-product",
    shortWindowSeconds: 60,
    shortWindowLimit: 100,
    dailyLimit: 500,
    shortWindowMessage:
      "Product saving is busy. Please try again in a minute.",
    dailyLimitMessage:
      "Product saving is paused for today. Please try again tomorrow.",
  },
  // Paid AI ingredient research (off unless PERSIST_AI_ENRICHMENT_ENABLED).
  "persist-ai-enrichment": {
    quotaKey: "persist_ai_enrichment",
    functionName: "persist-go-upc-product",
    shortWindowSeconds: 600,
    shortWindowLimit: 5,
    dailyLimit: 20,
    shortWindowMessage:
      "Too many ingredient lookups. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "Daily ingredient lookup limit reached. Please try again tomorrow.",
  },
  "persist-ai-enrichment-global": {
    quotaKey: "persist_ai_enrichment_global",
    functionName: "persist-go-upc-product",
    shortWindowSeconds: 60,
    shortWindowLimit: 20,
    dailyLimit: 100,
    shortWindowMessage:
      "Ingredient lookups are busy. Please try again in a minute.",
    dailyLimitMessage:
      "Ingredient lookups are paused for today. Please try again tomorrow.",
  },
  "resolve-supplement-product": {
    quotaKey: "resolve_supplement_product",
    functionName: "resolve-supplement-product",
    shortWindowSeconds: 600,
    shortWindowLimit: 10,
    dailyLimit: 100,
    shortWindowMessage:
      "Too many product resolution requests. Please wait a few minutes and try again.",
    dailyLimitMessage:
      "Daily product resolution limit reached. Please try again tomorrow.",
  },
}

export function getEdgeFunctionQuotaPolicy(policyKey) {
  if (typeof policyKey !== "string") {
    return null
  }

  return EDGE_FUNCTION_QUOTAS[policyKey] ?? null
}

export function buildQuotaExceededBody(policy, result) {
  const code =
    result?.code === "daily_quota_exceeded"
      ? "daily_quota_exceeded"
      : "rate_limit_exceeded"
  const retryAfterSeconds =
    Number.isFinite(result?.retry_after_seconds) && result.retry_after_seconds > 0
      ? Math.ceil(result.retry_after_seconds)
      : policy.shortWindowSeconds

  return {
    error:
      code === "daily_quota_exceeded"
        ? policy.dailyLimitMessage
        : policy.shortWindowMessage,
    code,
    retryAfterSeconds,
  }
}
