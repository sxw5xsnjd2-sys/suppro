import {
  buildAccessResponse,
  buildEntitlementCacheRow,
  FREE_MONTHLY_LIMITS,
  isEntitlementCacheFresh,
  resolveTierDecision,
  SCAN_RECOVERY_MAX_ATTEMPTS,
  SCAN_RECOVERY_MONTHLY_LIMIT,
  SCAN_RECOVERY_TTL_SECONDS,
  temporarilyUnavailable,
  TIERS,
} from "./access-policy.js";
import { fetchRevenueCatEntitlementState } from "./revenuecat.ts";

// Server-side tier resolution and monthly allowance calls. Every caller must
// already have authenticated the user (authenticateSupabaseUser); the user id
// passed here is trusted.

type TierResult =
  | { ok: true; tier: "premium" | "free"; source: string }
  | { ok: false; status: number; body: Record<string, unknown> };

const ENTITLEMENT_CACHE_TABLE = "account_entitlement_cache";

async function readEntitlementCache(adminSupabase: any, userId: string) {
  const { data, error } = await adminSupabase
    .from(ENTITLEMENT_CACHE_TABLE)
    .select("is_premium, entitlement_expires_at, checked_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error("[access] entitlement cache read failed", error.code ?? null);
    return null;
  }
  return data ?? null;
}

export async function resolveAccountTier({
  adminSupabase,
  userId,
  forceRefresh = false,
}: {
  adminSupabase: any;
  userId: string;
  forceRefresh?: boolean;
}): Promise<TierResult> {
  const now = Date.now();
  const cacheRow = await readEntitlementCache(adminSupabase, userId);

  if (!forceRefresh && isEntitlementCacheFresh(cacheRow, now)) {
    const cached = resolveTierDecision({ cacheRow, now });
    if (cached.ok) return cached as TierResult;
  }

  const revenueCat = await fetchRevenueCatEntitlementState({ userId });
  if (revenueCat.ok) {
    const { error } = await adminSupabase
      .from(ENTITLEMENT_CACHE_TABLE)
      .upsert(buildEntitlementCacheRow({ userId, revenueCat, now }), {
        onConflict: "user_id",
      });
    if (error) {
      console.error("[access] entitlement cache write failed", error.code ?? null);
    }
  }

  const decision = resolveTierDecision({ cacheRow, revenueCat, now });
  if (!decision.ok) {
    return temporarilyUnavailable() as TierResult;
  }
  return decision as TierResult;
}

export function isPremiumTier(result: TierResult) {
  return result.ok && result.tier === TIERS.PREMIUM;
}

async function callUsageRpc(
  adminSupabase: any,
  functionName: string,
  args: Record<string, unknown>,
) {
  const { data, error } = await adminSupabase.rpc(functionName, args);
  if (error) {
    console.error("[access] usage call failed", {
      functionName,
      code: error.code ?? null,
    });
    throw new Error("usage_call_failed");
  }
  return data;
}

export function admitMonthlyUsage(adminSupabase: any, {
  userId,
  feature,
  operationId,
  resourceKey,
  isPremium,
  ttlSeconds,
}: {
  userId: string;
  feature: "scan" | "stack_view";
  operationId: string;
  resourceKey: string;
  isPremium: boolean;
  ttlSeconds: number;
}) {
  return callUsageRpc(adminSupabase, "admit_monthly_usage", {
    p_user_id: userId,
    p_feature: feature,
    p_operation_id: operationId,
    p_resource_key: resourceKey,
    p_is_premium: isPremium,
    p_limit: FREE_MONTHLY_LIMITS[feature],
    p_ttl_seconds: ttlSeconds,
  });
}

export function finalizeMonthlyUsage(adminSupabase: any, {
  userId,
  operationId,
  resourceKey,
  result = null,
}: {
  userId: string;
  operationId: string;
  resourceKey: string;
  result?: unknown;
}) {
  return callUsageRpc(adminSupabase, "finalize_monthly_usage", {
    p_user_id: userId,
    p_operation_id: operationId,
    p_resource_key: resourceKey,
    p_result: result,
  });
}

export function releaseMonthlyUsage(adminSupabase: any, {
  userId,
  operationId,
}: {
  userId: string;
  operationId: string;
}) {
  return callUsageRpc(adminSupabase, "release_monthly_usage", {
    p_user_id: userId,
    p_operation_id: operationId,
  });
}

// Only scan-barcode calls this, after confirming the product is missing.
export function grantScanRecovery(adminSupabase: any, {
  userId,
  operationId,
  resourceKey,
  reason,
}: {
  userId: string;
  operationId: string;
  resourceKey: string;
  reason: "not_found" | "no_label_text";
}) {
  return callUsageRpc(adminSupabase, "grant_scan_recovery", {
    p_user_id: userId,
    p_operation_id: operationId,
    p_resource_key: resourceKey,
    p_reason: reason,
    p_monthly_limit: SCAN_RECOVERY_MONTHLY_LIMIT,
    p_scan_limit: FREE_MONTHLY_LIMITS.scan,
    p_ttl_seconds: SCAN_RECOVERY_TTL_SECONDS,
  });
}

// The first attempt for a product uses one of the month's recoveries.
export function recordScanRecoveryAttempt(adminSupabase: any, {
  userId,
  operationId,
  resourceKey,
}: {
  userId: string;
  operationId: string;
  resourceKey: string;
}) {
  return callUsageRpc(adminSupabase, "record_scan_recovery_attempt", {
    p_user_id: userId,
    p_operation_id: operationId,
    p_resource_key: resourceKey,
    p_max_attempts: SCAN_RECOVERY_MAX_ATTEMPTS,
    p_monthly_limit: SCAN_RECOVERY_MONTHLY_LIMIT,
  });
}

export async function buildAccountAccess(adminSupabase: any, {
  userId,
  tier,
}: {
  userId: string;
  tier: "premium" | "free";
}) {
  const usage = await callUsageRpc(adminSupabase, "get_monthly_usage", {
    p_user_id: userId,
    p_scan_limit: FREE_MONTHLY_LIMITS.scan,
    p_stack_view_limit: FREE_MONTHLY_LIMITS.stack_view,
  });
  return buildAccessResponse({ tier, usage });
}
