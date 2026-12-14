import {
  parseBearerToken,
  resolveSupabaseAuthResult,
} from "./auth-policy.js"

const REVENUECAT_API_BASE = "https://api.revenuecat.com/v1";

type SupabaseAuthResult =
  | { ok: false; status: number; body: { error: string } }
  | { ok: true; user: { id: string; is_anonymous?: boolean } };

function trimString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSecretToken(value: unknown) {
  return trimString(value)
    .replace(/^Bearer\s+/i, "")
    .replace(/^["']|["']$/g, "")
    .trim();
}

function getRevenueCatSecretApiKey() {
  return normalizeSecretToken(Deno.env.get("REVENUECAT_SECRET_API_KEY"));
}

function getRevenueCatEntitlementId() {
  return (
    trimString(Deno.env.get("EXPO_PUBLIC_REVENUECAT_ENTITLEMENT_ID")) ||
    "Suppro Premium"
  );
}

function logRevenueCatEntitlementError(message: string, details?: unknown) {
  const edgeFunctionDebugFlag = trimString(
    Deno.env.get("EDGE_FUNCTION_DEBUG_LOGS")
  ).toLowerCase();
  const verboseLoggingEnabled =
    edgeFunctionDebugFlag === "1" ||
    edgeFunctionDebugFlag === "true" ||
    edgeFunctionDebugFlag === "yes" ||
    edgeFunctionDebugFlag === "on" ||
    !trimString(Deno.env.get("DENO_DEPLOYMENT_ID"));

  if (!verboseLoggingEnabled || typeof details === "undefined") {
    console.error(message);
    return;
  }

  console.error(message, details);
}

function parseTimestamp(value: unknown) {
  const text = trimString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function isRevenueCatEntitlementActive(entitlement: Record<string, unknown> | null) {
  if (!entitlement || typeof entitlement !== "object") {
    return false;
  }

  const expiresAt = parseTimestamp(entitlement.expires_date);
  const gracePeriodExpiresAt = parseTimestamp(entitlement.grace_period_expires_date);
  const latestExpiry = Math.max(expiresAt ?? -1, gracePeriodExpiresAt ?? -1);

  if (latestExpiry < 0) {
    return true;
  }

  return latestExpiry > Date.now();
}

export async function authenticateSupabaseUser({
  adminSupabase,
  authHeader,
}: {
  adminSupabase: any;
  authHeader: string | null;
}): Promise<SupabaseAuthResult> {
  const token = parseBearerToken(authHeader ?? "")
  if (!token) {
    return resolveSupabaseAuthResult({
      authHeader: authHeader ?? undefined,
    }) as SupabaseAuthResult
  }

  const {
    data: { user },
    error: authError,
  } = await adminSupabase.auth.getUser(token)

  return resolveSupabaseAuthResult({
    authHeader: authHeader ?? undefined,
    user,
    authError,
  }) as SupabaseAuthResult
}

function getEntitlementExpiry(entitlement: Record<string, unknown> | null) {
  const expiresAt = parseTimestamp(entitlement?.expires_date);
  const gracePeriodExpiresAt = parseTimestamp(
    entitlement?.grace_period_expires_date
  );
  const latestExpiry = Math.max(expiresAt ?? -1, gracePeriodExpiresAt ?? -1);
  return latestExpiry < 0 ? null : latestExpiry;
}

// Distinguishes "no active entitlement" from "couldn't ask RevenueCat", so an
// outage is never treated as proof that a subscriber is on the free tier.
// Active follows RevenueCat's own rules: trials, grace periods and lifetime
// (no expiry) grants all count.
export async function fetchRevenueCatEntitlementState({
  userId,
  timeoutMs = 6000,
}: {
  userId: string;
  timeoutMs?: number;
}): Promise<
  | { ok: true; active: boolean; expiresAt: number | null }
  | { ok: false; reason: string }
> {
  const revenueCatSecretApiKey = getRevenueCatSecretApiKey();
  if (!revenueCatSecretApiKey) {
    logRevenueCatEntitlementError("[revenuecat] missing secret API key");
    return { ok: false, reason: "missing_secret" };
  }

  let response: Response;
  try {
    response = await fetch(
      `${REVENUECAT_API_BASE}/subscribers/${encodeURIComponent(userId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${revenueCatSecretApiKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
  } catch {
    logRevenueCatEntitlementError("[revenuecat] entitlement request failed");
    return { ok: false, reason: "network_error" };
  }

  if (!response.ok) {
    await response.text().catch(() => "");
    logRevenueCatEntitlementError("[revenuecat] entitlement check failed", {
      status: response.status,
    });
    return { ok: false, reason: "upstream_error" };
  }

  const payload = await response.json().catch(() => null);
  if (!payload?.subscriber) {
    return { ok: false, reason: "invalid_response" };
  }

  const entitlement =
    payload.subscriber.entitlements &&
    typeof payload.subscriber.entitlements === "object"
      ? payload.subscriber.entitlements[getRevenueCatEntitlementId()] ?? null
      : null;

  return {
    ok: true,
    active: isRevenueCatEntitlementActive(entitlement),
    expiresAt: entitlement ? getEntitlementExpiry(entitlement) : null,
  };
}

export async function assertActiveRevenueCatEntitlement({
  userId,
}: {
  userId: string;
}) {
  const revenueCatSecretApiKey = getRevenueCatSecretApiKey();
  const entitlementId = getRevenueCatEntitlementId();

  if (!revenueCatSecretApiKey) {
    return {
      ok: false as const,
      status: 500,
      body: {
        error: "Subscription verification is temporarily unavailable.",
      },
    };
  }

  const response = await fetch(
    `${REVENUECAT_API_BASE}/subscribers/${encodeURIComponent(userId)}`,
    {
      method: "GET",
      signal: AbortSignal.timeout(6000),
      headers: {
        Authorization: `Bearer ${revenueCatSecretApiKey}`,
        "Content-Type": "application/json",
      },
    }
  );

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    logRevenueCatEntitlementError(
      "[revenuecat] entitlement check failed",
      {
        status: response.status,
        upstreamErrorPresent: Boolean(trimString(errorText)),
      }
    );
    return {
      ok: false as const,
      status: 502,
      body: {
        error: "RevenueCat entitlement check failed.",
        code: "revenuecat_entitlement_unavailable",
      },
    };
  }

  const payload = await response.json().catch(() => null);
  if (typeof payload?.subscriber?.entitlements !== "object" || !payload.subscriber.entitlements ||
      Array.isArray(payload.subscriber.entitlements)) {
    return { ok: false as const, status: 502, body: { error: "Subscription verification is temporarily unavailable." } };
  }
  const entitlement =
    payload?.subscriber?.entitlements &&
    typeof payload.subscriber.entitlements === "object"
      ? payload.subscriber.entitlements[entitlementId] ?? null
      : null;

  if (entitlement != null && (typeof entitlement !== "object" || !Object.hasOwn(entitlement, "expires_date") ||
      (entitlement.expires_date !== null && parseTimestamp(entitlement.expires_date) === null))) {
    return { ok: false as const, status: 502, body: { error: "Subscription verification is temporarily unavailable." } };
  }
  if (!isRevenueCatEntitlementActive(entitlement)) {
    return {
      ok: false as const,
      status: 403,
      body: {
        error: "Active premium subscription required.",
        code: "premium_entitlement_required",
      },
    };
  }

  return {
    ok: true as const,
  };
}
