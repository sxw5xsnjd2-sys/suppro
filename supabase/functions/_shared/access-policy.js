// Shared free/Premium access rules for Edge Functions. Pure functions only, so
// they run under Node tests as well as Deno. The database (migration
// 202611280001_add_monthly_allowances.sql) is the authority for counting;
// this module decides tiers, shapes responses and maps results to errors.

export const FREE_MONTHLY_LIMITS = Object.freeze({
  scan: 3,
  stack_view: 1,
})

// A scan reservation covers the barcode lookup and any photo rescue of the
// same product. A Stack viewing session lasts at most 15 minutes.
export const SCAN_RESERVATION_TTL_SECONDS = 900
export const STACK_VIEW_SESSION_TTL_SECONDS = 900

// Adding a product the server confirmed is missing is free (migration
// 202612100001_add_scan_recovery.sql). A recovery lasts an hour, allows a few
// photo attempts, and a member can start a limited number a month, so a
// made-up barcode can't become a source of unlimited free photo scans. One is
// used when its first photos are processed, not when the barcode isn't found
// (20261217110000_count_recoveries_when_photos_start.sql).
export const SCAN_RECOVERY_TTL_SECONDS = 3600
export const SCAN_RECOVERY_MAX_ATTEMPTS = 5
export const SCAN_RECOVERY_MONTHLY_LIMIT = 10

// The monthly "add a missing product" allowance as the server reported it:
// { limit, used, remaining, resetsAt } or null.
export function normalizeRecoveryAllowance(value) {
  if (!isPlainObject(value)) return null
  const limit = Number.isFinite(value.limit) ? value.limit : null
  const used = Number.isFinite(value.used) ? value.used : null
  if (limit === null || used === null) return null
  return {
    limit,
    used,
    remaining: Number.isFinite(value.remaining)
      ? value.remaining
      : Math.max(limit - used, 0),
    resetsAt: trimString(value.resetsAt) || null,
  }
}

// RevenueCat answers are reused for 5 minutes. If RevenueCat is unreachable a
// cached answer up to 24 hours old is used rather than failing; older or no
// cache means "temporarily unavailable", never "free".
export const ENTITLEMENT_CACHE_FRESH_MS = 5 * 60 * 1000
export const ENTITLEMENT_CACHE_STALE_MAX_MS = 24 * 60 * 60 * 1000

export const ACCESS_ERROR_CODES = Object.freeze({
  SCAN_QUOTA_EXCEEDED: "scan_quota_exceeded",
  STACK_VIEW_QUOTA_EXCEEDED: "stack_view_quota_exceeded",
  PREMIUM_REQUIRED: "premium_required",
  ACCESS_TEMPORARILY_UNAVAILABLE: "access_temporarily_unavailable",
  OPERATION_CONFLICT: "operation_conflict",
  OPERATION_CLOSED: "operation_closed",
  INVALID_OPERATION: "invalid_operation",
  RECOVERY_EXHAUSTED: "scan_recovery_exhausted",
  RECOVERY_LIMIT: "scan_recovery_limit",
})

export const TIERS = Object.freeze({
  PREMIUM: "premium",
  FREE: "free",
})

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function toTimestamp(value) {
  if (value instanceof Date) return value.getTime()
  const parsed = Date.parse(trimString(value))
  return Number.isFinite(parsed) ? parsed : null
}

export function normalizeOperationId(value) {
  const id = trimString(value).toLowerCase()
  return UUID_PATTERN.test(id) ? id : ""
}

export function buildBarcodeResourceKey(barcode) {
  const normalized = trimString(barcode)
  return normalized ? `barcode:${normalized.slice(0, 64)}` : ""
}

export function buildPhotoResourceKey(operationId) {
  const id = normalizeOperationId(operationId)
  return id ? `photo:${id}` : ""
}

/* ----------------------------------------
   Tier resolution
----------------------------------------- */
// cacheRow: { is_premium, entitlement_expires_at, checked_at } | null
// revenueCat: undefined (not called), { ok: true, active, expiresAt } or
// { ok: false } (unreachable or misconfigured).
function cachedTier(cacheRow, now) {
  if (!isPlainObject(cacheRow)) return null
  if (cacheRow.is_premium !== true) return TIERS.FREE
  const expiresAt = toTimestamp(cacheRow.entitlement_expires_at)
  return expiresAt === null || expiresAt > now ? TIERS.PREMIUM : TIERS.FREE
}

export function isEntitlementCacheFresh(cacheRow, now = Date.now()) {
  const checkedAt = toTimestamp(cacheRow?.checked_at)
  return checkedAt !== null && now - checkedAt < ENTITLEMENT_CACHE_FRESH_MS
}

export function resolveTierDecision({ cacheRow = null, revenueCat = undefined, now = Date.now() }) {
  if (revenueCat?.ok === true) {
    return {
      ok: true,
      tier: revenueCat.active === true ? TIERS.PREMIUM : TIERS.FREE,
      source: "revenuecat",
    }
  }

  const checkedAt = toTimestamp(cacheRow?.checked_at)
  const tier = cachedTier(cacheRow, now)
  if (tier && checkedAt !== null) {
    const age = now - checkedAt
    if (revenueCat === undefined && age < ENTITLEMENT_CACHE_FRESH_MS) {
      return { ok: true, tier, source: "cache" }
    }
    if (revenueCat?.ok === false && age < ENTITLEMENT_CACHE_STALE_MAX_MS) {
      return { ok: true, tier, source: "stale_cache" }
    }
  }

  return { ok: false, code: ACCESS_ERROR_CODES.ACCESS_TEMPORARILY_UNAVAILABLE }
}

export function buildEntitlementCacheRow({ userId, revenueCat, now = Date.now() }) {
  return {
    user_id: userId,
    is_premium: revenueCat?.active === true,
    entitlement_expires_at: revenueCat?.expiresAt
      ? new Date(revenueCat.expiresAt).toISOString()
      : null,
    checked_at: new Date(now).toISOString(),
  }
}

/* ----------------------------------------
   Responses
----------------------------------------- */
export function buildCapabilities(tier) {
  const premium = tier === TIERS.PREMIUM
  return {
    canViewDetailedEvidence: premium,
    canViewRankings: premium,
    canManageOwnStacks: true,
    hasUnlimitedScans: premium,
    hasUnlimitedStackViews: premium,
  }
}

function toUsageSummary(summary, limit) {
  const used = Number.isFinite(summary?.used) ? summary.used : 0
  const reserved = Number.isFinite(summary?.reserved) ? summary.reserved : 0
  return {
    limit,
    used,
    reserved,
    remaining: Math.max(limit - used - reserved, 0),
  }
}

// usage: the get_monthly_usage() jsonb.
export function buildAccessResponse({ tier, usage }) {
  return {
    tier,
    ...buildCapabilities(tier),
    scans: toUsageSummary(usage?.scans, FREE_MONTHLY_LIMITS.scan),
    stackViews: toUsageSummary(usage?.stackViews, FREE_MONTHLY_LIMITS.stack_view),
    resetsAt: trimString(usage?.resetsAt) || null,
  }
}

export function temporarilyUnavailable() {
  return {
    ok: false,
    status: 503,
    body: {
      error: "We couldn't check your SUPPRO Premium status. Please try again.",
      code: ACCESS_ERROR_CODES.ACCESS_TEMPORARILY_UNAVAILABLE,
    },
  }
}

export function premiumRequired() {
  return {
    ok: false,
    status: 403,
    body: {
      error: "This is part of SUPPRO Premium.",
      code: ACCESS_ERROR_CODES.PREMIUM_REQUIRED,
    },
  }
}

function usageForBody(admission, limit) {
  return isPlainObject(admission?.usage)
    ? {
        ...toUsageSummary(admission.usage, limit),
        resetsAt: trimString(admission.usage.resetsAt) || null,
      }
    : null
}

// Maps an admit_monthly_usage() result for a scan to the outcome the caller
// should act on. "proceed" means do the work; "recover" means return the
// stored result without new work. A "recovery" (adding a product the server
// confirmed is missing) proceeds without charge.
export function interpretScanAdmission(admission) {
  const status = trimString(admission?.status)
  switch (status) {
    case "reserved":
    case "not_recorded":
      return { action: "proceed", metered: status === "reserved" }
    case "recovery":
      return { action: "proceed", metered: false, recovery: true }
    case "recovery_limit":
      // The scan was a confirmed miss, released uncharged; the monthly limit
      // for adding products stops it here. Never a paywall or a used scan.
      return {
        action: "reject",
        status: 429,
        body: {
          error:
            "You've reached this month's limit for adding products SUPPRO couldn't find. This scan didn't use one of your free scans.",
          code: ACCESS_ERROR_CODES.RECOVERY_LIMIT,
          recoveries: normalizeRecoveryAllowance(admission?.recoveries),
          usage: usageForBody(admission, FREE_MONTHLY_LIMITS.scan),
        },
      }
    case "already_succeeded":
      return { action: "recover", result: admission?.result ?? null }
    case "quota_exceeded":
      return {
        action: "reject",
        status: 402,
        body: {
          error: "You've used your free scans for this month.",
          code: ACCESS_ERROR_CODES.SCAN_QUOTA_EXCEEDED,
          usage: usageForBody(admission, FREE_MONTHLY_LIMITS.scan),
        },
      }
    case "operation_conflict":
      return {
        action: "reject",
        status: 409,
        body: {
          error: "This scan was already used for a different product.",
          code: ACCESS_ERROR_CODES.OPERATION_CONFLICT,
        },
      }
    case "operation_closed":
      return {
        action: "reject",
        status: 409,
        body: {
          error: "This scan has finished. Please start a new scan.",
          code: ACCESS_ERROR_CODES.OPERATION_CLOSED,
        },
      }
    default:
      return {
        action: "reject",
        status: 500,
        body: { error: "We couldn't start this scan. Please try again." },
      }
  }
}

// Maps a record_scan_recovery_attempt() result. Nothing here ever charges a
// scan: past the attempt limit the member starts a new scan, and past the
// monthly limit the photos aren't processed.
export function interpretRecoveryAttempt(attempt) {
  const status = trimString(attempt?.status)
  if (status === "recovery") return { action: "proceed" }
  if (status === "recovery_exhausted") {
    return {
      action: "reject",
      status: 429,
      body: {
        error:
          "You've tried adding this product several times. Please scan the barcode again to start over.",
        code: ACCESS_ERROR_CODES.RECOVERY_EXHAUSTED,
      },
    }
  }
  if (status === "recovery_limit") return interpretScanAdmission(attempt)
  return interpretScanAdmission({
    status: status === "operation_conflict" ? "operation_conflict" : "operation_closed",
  })
}
