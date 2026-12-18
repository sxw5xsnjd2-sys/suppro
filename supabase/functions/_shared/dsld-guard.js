// Protects NIH's DSLD API (1,000 requests per hour per IP address) from
// SUPPRO's server lookups. Edge Function instances share outgoing addresses
// and run concurrently, so the state lives in Postgres (migration
// 20261214180000_scan_dsld_guard.sql), behind two service-only RPCs:
//
//   reserve_external_api_requests  the shared budget and the circuit breaker:
//     refuses while the circuit is open, otherwise reserves the requests in a
//     10-minute bucket (row lock, so concurrent instances can't overshoot).
//   record_external_api_outcome    opens the circuit on NIH throttling (for
//     Retry-After, or DSLD_DEFAULT_THROTTLE_SECONDS) or after repeated failed
//     lookups, and resets the failure count after a success.
//
// Each member also has an hourly budget of uncached lookups (the
// "scan-dsld-lookup" quota). A refusal of any kind skips NIH for that lookup:
// the scan continues to the providers and can never be counted as a genuine
// miss (barcode-resolution.js). Nothing here stores a barcode, account or
// product: the database holds one row per external API.
//
// Pure module: the RPC, quota check and clock are injected.
import { parseRetryAfterSeconds } from "./dsld-scan-match.js"

export const DSLD_GUARD_API = "nih_dsld"

export const DSLD_GUARD_DEFAULTS = Object.freeze({
  // NIH publishes 1,000 per hour per IP. 700 leaves room for other traffic
  // from a shared address. Reserved in 10-minute buckets of a sixth each, so
  // even two full buckets back to back stay below 1,000 in any hour
  // (7 x 116 = 812 at most in a rolling hour).
  globalHourlyLimit: 700,
  bucketSeconds: 600,
  // Uncached lookups per member per hour (and a daily ceiling).
  accountHourlyLimit: 30,
  accountDailyLimit: 240,
  // Consecutive failed lookups (timeouts, network errors, 5xx) before NIH is
  // rested, and for how long.
  failureThreshold: 3,
  failureCooldownSeconds: 120,
})

function positiveInteger(value, fallback) {
  const number = Number(String(value ?? "").trim())
  return Number.isInteger(number) && number > 0 ? number : fallback
}

/** @param {(name: string) => string | undefined} env */
export function readDsldGuardConfig(env = (_name) => undefined) {
  return {
    ...DSLD_GUARD_DEFAULTS,
    globalHourlyLimit: Math.min(
      positiveInteger(env("SCAN_DSLD_GLOBAL_HOURLY_LIMIT"), DSLD_GUARD_DEFAULTS.globalHourlyLimit),
      // Never above NIH's published limit.
      1000
    ),
    accountHourlyLimit: positiveInteger(env("SCAN_DSLD_ACCOUNT_HOURLY_LIMIT"), DSLD_GUARD_DEFAULTS.accountHourlyLimit),
  }
}

export function dsldBucketLimit(config) {
  return Math.max(1, Math.floor(config.globalHourlyLimit * config.bucketSeconds / 3600))
}

// rpc(name, args) -> { data, error } (one row). enforceAccountBudget(userId)
// -> { ok } (the edge quota). nowMs() -> epoch ms.
/** @param {{ rpc: Function, enforceAccountBudget?: Function | null, config?: { globalHourlyLimit: number, bucketSeconds: number, accountHourlyLimit: number, accountDailyLimit: number, failureThreshold: number, failureCooldownSeconds: number }, nowMs?: () => number, logger?: any }} options */
export function createDsldGuard({
  rpc,
  enforceAccountBudget = null,
  config = { ...DSLD_GUARD_DEFAULTS },
  nowMs = () => Date.now(),
  logger = console,
}) {
  const bucketLimit = dsldBucketLimit(config)
  // This instance's copy of the shared circuit, so an open circuit costs no
  // database call. The database stays authoritative.
  let knownOpenUntil = 0
  let knownFailures = 0

  async function reserve(requests) {
    if (nowMs() < knownOpenUntil) return { allowed: false, reason: "circuit_open" }
    const { data, error } = await rpc("reserve_external_api_requests", {
      p_api: DSLD_GUARD_API,
      p_requests: requests,
      p_bucket_seconds: config.bucketSeconds,
      p_bucket_limit: bucketLimit,
    })
    if (error || !data) throw new Error("dsld_guard_unavailable")
    knownFailures = Number(data.consecutive_failures) || 0
    if (data.allowed === true) return { allowed: true }
    const reason = data.reason === "circuit_open" ? "circuit_open" : "global_budget"
    if (reason === "circuit_open" && Number(data.retry_after_seconds) > 0) {
      knownOpenUntil = nowMs() + Number(data.retry_after_seconds) * 1000
    }
    return { allowed: false, reason }
  }

  async function record(outcome, retryAfterSeconds = null) {
    const { data, error } = await rpc("record_external_api_outcome", {
      p_api: DSLD_GUARD_API,
      p_outcome: outcome,
      p_retry_after_seconds: Number.isFinite(retryAfterSeconds) ? Math.round(retryAfterSeconds) : null,
      p_failure_threshold: config.failureThreshold,
      p_failure_cooldown_seconds: config.failureCooldownSeconds,
    })
    if (error) throw new Error("dsld_guard_unavailable")
    knownFailures = Number(data?.consecutive_failures) || 0
    const openUntil = Date.parse(data?.open_until ?? "")
    if (Number.isFinite(openUntil)) knownOpenUntil = Math.max(knownOpenUntil, openUntil)
  }

  return {
    // The admitRequests hook for lookupDsldScanMatch: the member's budget is
    // spent once per uncached lookup, before its searches.
    admitter(userId) {
      return async ({ phase, requests }) => {
        if (nowMs() < knownOpenUntil) return { allowed: false, reason: "circuit_open" }
        if (phase === "search" && enforceAccountBudget) {
          const budget = await enforceAccountBudget(userId)
          if (!budget?.ok) return { allowed: false, reason: "account_budget" }
        }
        return reserve(requests)
      }
    },
    reserve,
    // network: lookupDsldScanMatch's result.network, or { throttled,
    // retryAfterSeconds, failed } from another NIH request. Never throws.
    async report(network) {
      if (!network || network.aborted) return
      try {
        if (network.throttled) {
          await record("throttled", network.retryAfterSeconds)
          logger.warn?.("[dsld-guard] NIH throttled SUPPRO; DSLD lookups paused")
        } else if (network.failed) {
          await record("failed")
        } else if (knownFailures > 0 && network.requests > 0 && !network.rejected) {
          await record("succeeded")
        }
      } catch {
        logger.error?.("[dsld-guard] could not record the NIH outcome")
      }
    },
  }
}

// Identical lookups running at the same time in one instance share one NIH
// lookup (for example a retry sent while the first request is still
// running). Nothing is kept once the lookup settles: this is not a cache.
export function createInflightCoalescer() {
  const inflight = new Map()
  return function coalesce(key, work) {
    const running = inflight.get(key)
    if (running) return running
    const promise = Promise.resolve()
      .then(work)
      .finally(() => inflight.delete(key))
    inflight.set(key, promise)
    return promise
  }
}

// One NIH label read (scan-barcode's DSLD cache hits, persist-go-upc-product's
// re-check of a member's DSLD save) inside the shared budget and circuit
// breaker. fetchLabel is persist-product-policy.js's fetchDsldLabel. Resolves
// to the label or null (refused, throttled or failed).
export function createGuardedLabelFetcher({ guard, fetchLabel, fetchImpl }) {
  return async function fetchGuardedLabel(labelId) {
    if (!guard) return null
    try {
      const reserved = await guard.reserve(1)
      if (!reserved.allowed) return null
    } catch {
      return null
    }
    const network = { requests: 1, throttled: false, retryAfterSeconds: null, failed: false }
    const label = await fetchLabel({
      labelId,
      fetchImpl: async (url, init) => {
        try {
          const response = await fetchImpl(url, init)
          if (response.status === 429 || response.status === 403) {
            network.throttled = true
            network.retryAfterSeconds = parseRetryAfterSeconds(response.headers?.get?.("retry-after"))
          } else if (response.status >= 500) {
            network.failed = true
          }
          return response
        } catch (error) {
          network.failed = true
          throw error
        }
      },
    })
    await guard.report(network)
    return label
  }
}

// The guard as scan-barcode and persist-go-upc-product build it.
export function createSupabaseDsldGuard({ adminSupabase, enforceEdgeFunctionQuota, env }) {
  if (!adminSupabase) return { guard: null, config: readDsldGuardConfig(env) }
  const config = readDsldGuardConfig(env)
  const guard = createDsldGuard({
    rpc: (name, args) => adminSupabase.rpc(name, args).single(),
    enforceAccountBudget: enforceEdgeFunctionQuota
      ? (userId) => enforceEdgeFunctionQuota({
        adminSupabase,
        policyKey: "scan-dsld-lookup",
        userId,
        shortWindowLimitOverride: config.accountHourlyLimit,
        dailyLimitOverride: Math.max(config.accountHourlyLimit, config.accountDailyLimit),
      })
      : null,
    config,
  })
  return { guard, config }
}
