import {
  buildQuotaExceededBody,
  getEdgeFunctionQuotaPolicy,
} from "./quota-policy.js"

type QuotaCheckResult = {
  allowed: boolean
  code: string
  retry_after_seconds: number | null
  short_window_count: number
  daily_count: number
}

type EnforceEdgeFunctionQuotaArgs = {
  adminSupabase: any
  policyKey: string
  userId: string
  // A configurable daily limit (for example a global cap set by a secret).
  // Ignored unless it is a positive whole number.
  dailyLimitOverride?: number
  // A configurable short-window limit, same rule.
  shortWindowLimitOverride?: number
}

type EnforceEdgeFunctionQuotaResult =
  | {
      ok: true
      policy: NonNullable<ReturnType<typeof getEdgeFunctionQuotaPolicy>>
      result: QuotaCheckResult
    }
  | {
      ok: false
      status: number
      body: {
        error: string
        code?: string
        retryAfterSeconds?: number
      }
      headers?: Record<string, string>
    }

export async function enforceEdgeFunctionQuota({
  adminSupabase,
  policyKey,
  userId,
  dailyLimitOverride,
  shortWindowLimitOverride,
}: EnforceEdgeFunctionQuotaArgs): Promise<EnforceEdgeFunctionQuotaResult> {
  const basePolicy = getEdgeFunctionQuotaPolicy(policyKey)
  if (!basePolicy) {
    throw new Error(`Unknown edge-function quota policy: ${policyKey}`)
  }
  let policy = basePolicy
  if (Number.isInteger(dailyLimitOverride) && (dailyLimitOverride as number) > 0) {
    policy = { ...policy, dailyLimit: dailyLimitOverride as number }
  }
  if (Number.isInteger(shortWindowLimitOverride) && (shortWindowLimitOverride as number) > 0) {
    policy = { ...policy, shortWindowLimit: shortWindowLimitOverride as number }
  }

  const { data, error } = await adminSupabase
    .rpc("enforce_edge_function_quota", {
      p_user_id: userId,
      p_quota_key: policy.quotaKey,
      p_short_window_seconds: policy.shortWindowSeconds,
      p_short_window_limit: policy.shortWindowLimit,
      p_daily_limit: policy.dailyLimit,
    })
    .single()

  if (error) {
    console.error("[quota] failed to enforce edge-function quota", {
      functionName: policy.functionName,
      quotaKey: policy.quotaKey,
    })
    return {
      ok: false,
      status: 500,
      body: {
        error: "Rate limit check failed.",
      },
    }
  }

  const result = data as QuotaCheckResult | null
  if (!result?.allowed) {
    const body = buildQuotaExceededBody(policy, result)
    return {
      ok: false,
      status: 429,
      body,
      headers: {
        "Retry-After": String(body.retryAfterSeconds),
      },
    }
  }

  return {
    ok: true,
    policy,
    result,
  }
}
