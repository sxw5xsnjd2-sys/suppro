// These names follow feature semantics, including routes hidden from the tab bar.
// Rankings keeps its locked-shell behavior (the screen fetches nothing for free
// members). Scanning, Search, product details and the member's own Stack are
// free (scanning within the monthly allowance), as is finding people; see
// featureAccess.js for the per-action rules.
const PREMIUM_TAB_NAMES = new Set(["health", "stats", "ai"]);
const PREMIUM_TOP_LEVEL_ROUTES = new Set([
  "benefit-ranking",
  "favourites",
  "health",
]);
const PREMIUM_MODAL_ROUTES = new Set([
  "ai-chat",
  "favourites",
]);
const ACCOUNT_MANAGEMENT_TOP_LEVEL_ROUTES = new Set([
  "account",
  "connections",
  "login",
  "onboarding",
  "settings",
  "verify-email",
]);
const ACCOUNT_MANAGEMENT_MODAL_ROUTES = new Set([
  "account",
  "connections",
  "settings",
]);

function normalizeSegment(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSegments(segments) {
  if (!Array.isArray(segments)) return [];
  return segments.map(normalizeSegment).filter(Boolean);
}

function buildAccessPolicy({
  kind,
  routeKey,
  requiresActiveEntitlement,
  allowsWithoutEntitlement,
}) {
  return {
    kind,
    routeKey,
    requiresActiveEntitlement,
    allowsWithoutEntitlement,
  };
}

export function getSubscriptionRouteAccessPolicy(segments) {
  const normalizedSegments = normalizeSegments(segments);
  const [firstSegment, secondSegment, thirdSegment] = normalizedSegments;

  if (!firstSegment) {
    return buildAccessPolicy({
      kind: "neutral",
      routeKey: "root",
      requiresActiveEntitlement: false,
      allowsWithoutEntitlement: true,
    });
  }

  if (ACCOUNT_MANAGEMENT_TOP_LEVEL_ROUTES.has(firstSegment)) {
    return buildAccessPolicy({
      kind: "account_management",
      routeKey: firstSegment,
      requiresActiveEntitlement: false,
      allowsWithoutEntitlement: true,
    });
  }

  if (firstSegment === "(tabs)") {
    const tabName = secondSegment || "index";

    if (PREMIUM_TAB_NAMES.has(tabName)) {
      return buildAccessPolicy({
        kind: "premium",
        routeKey: `tab:${tabName}`,
        requiresActiveEntitlement: true,
        allowsWithoutEntitlement: false,
      });
    }

    return buildAccessPolicy({
      kind: "account_management",
      routeKey: `tab:${tabName}`,
      requiresActiveEntitlement: false,
      allowsWithoutEntitlement: true,
    });
  }

  if (firstSegment === "(modals)" || firstSegment === "modal") {
    const modalName =
      firstSegment === "(modals)"
        ? thirdSegment || secondSegment
        : secondSegment || thirdSegment;

    if (ACCOUNT_MANAGEMENT_MODAL_ROUTES.has(modalName)) {
      return buildAccessPolicy({
        kind: "account_management",
        routeKey: `modal:${modalName}`,
        requiresActiveEntitlement: false,
        allowsWithoutEntitlement: true,
      });
    }

    if (PREMIUM_MODAL_ROUTES.has(modalName)) {
      return buildAccessPolicy({
        kind: "premium",
        routeKey: `modal:${modalName}`,
        requiresActiveEntitlement: true,
        allowsWithoutEntitlement: false,
      });
    }
  }

  if (PREMIUM_TOP_LEVEL_ROUTES.has(firstSegment)) {
    return buildAccessPolicy({
      kind: "premium",
      routeKey: firstSegment,
      requiresActiveEntitlement: true,
      allowsWithoutEntitlement: false,
    });
  }

  return buildAccessPolicy({
    kind: "neutral",
    routeKey: normalizedSegments.join("/"),
    requiresActiveEntitlement: false,
    allowsWithoutEntitlement: true,
  });
}

export function resolveRevenueCatAccessState({
  isReady = false,
  isLoading = false,
  isIdentitySyncing = false,
  configurationError = "",
  statusCheckError = "",
  premiumActive = false,
}) {
  const hasConfigurationError =
    typeof configurationError === "string" && configurationError.trim().length > 0;
  const hasStatusCheckError =
    !isReady &&
    !isLoading &&
    typeof statusCheckError === "string" &&
    statusCheckError.trim().length > 0;
  const hasActiveAccess = premiumActive === true;
  const isResolved =
    hasActiveAccess ||
    hasConfigurationError ||
    hasStatusCheckError ||
    (isReady && !isLoading && !isIdentitySyncing);

  let status = "checking";
  let reason = "pending_revenuecat_state";

  if (hasActiveAccess) {
    status = "active";
    reason = "active_entitlement";
  } else if (hasConfigurationError) {
    status = "inactive";
    reason = "configuration_error";
  } else if (hasStatusCheckError) {
    status = "inactive";
    reason = "status_check_failed";
  } else if (isIdentitySyncing) {
    status = "checking";
    reason = "syncing_revenuecat_identity";
  } else if (isReady && !isLoading) {
    status = "inactive";
    reason = "missing_or_inactive_entitlement";
  }

  return {
    status,
    reason,
    hasActiveAccess,
    isResolved,
    shouldBlockPremiumAction: !hasActiveAccess,
    needsPaywall: !hasActiveAccess,
  };
}

function normalizeIdentityValue(value) {
  return typeof value === "string" ? value.trim() : "";
}

function hasNonEmptyMessage(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function resolveRevenueCatIdentityAction({
  hasConfigured = false,
  sessionAppUserId = "",
  currentIdentifiedAppUserId = "",
}) {
  if (!hasConfigured) {
    return "skip";
  }

  const normalizedSessionAppUserId = normalizeIdentityValue(sessionAppUserId);
  const normalizedCurrentAppUserId = normalizeIdentityValue(
    currentIdentifiedAppUserId
  );

  if (normalizedSessionAppUserId) {
    return normalizedCurrentAppUserId === normalizedSessionAppUserId
      ? "refresh_identified"
      : "log_in";
  }

  return normalizedCurrentAppUserId ? "log_out" : "refresh_anonymous";
}

export function resolveOriginAppPaywallAction({
  origin = "",
  hasActiveAccess = false,
  isReady = false,
  isLoading = false,
  configurationError = "",
  hasCurrentOffering = false,
}) {
  if (origin !== "app") {
    return "default";
  }

  if (hasActiveAccess) {
    return "continue_to_app";
  }

  const hasConfigurationError =
    typeof configurationError === "string" && configurationError.trim().length > 0;

  if (hasConfigurationError) {
    return "route_settings";
  }

  if (!isReady || isLoading) {
    return "wait";
  }

  if (!hasCurrentOffering) {
    return "route_settings";
  }

  return "present_paywall";
}

export function resolveOnboardingPaywallViewState({
  origin = "",
  hasActiveAccess = false,
  isReady = false,
  isLoading = false,
  isRefreshing = false,
  isRestoring = false,
  isPresentingPaywall = false,
  isIdentitySyncing = false,
  configurationError = "",
  purchasesUnavailable = false,
  hasCurrentOffering = false,
  hasPaywallPackages = false,
  hasDismissedPaywall = false,
}) {
  const hasConfigurationError = hasNonEmptyMessage(configurationError);
  const isBusy =
    isLoading ||
    isRefreshing ||
    isRestoring ||
    isPresentingPaywall ||
    isIdentitySyncing;
  const shouldRouteToSettings =
    origin === "app" &&
    !hasActiveAccess &&
    !isBusy &&
    (hasConfigurationError || !hasCurrentOffering || !hasPaywallPackages);

  if (hasActiveAccess) {
    return {
      status: "active",
      isBusy: false,
      showActivity: false,
      showPurchaseButton: false,
      showRestoreButton: false,
      showRetryButton: false,
      shouldAutoContinue: true,
      shouldRouteToSettings: false,
    };
  }

  // This build can't sell Premium (no RevenueCat key or no purchases
  // module): RevenueCat will never become ready, so say so at once rather
  // than waiting for it.
  if (purchasesUnavailable) {
    return {
      status: "purchases_unavailable",
      isBusy: false,
      showActivity: false,
      showPurchaseButton: false,
      showRestoreButton: false,
      showRetryButton: false,
      shouldAutoContinue: false,
      shouldRouteToSettings: false,
    };
  }

  if (isLoading || isRefreshing || isIdentitySyncing) {
    return {
      status: "checking_access",
      isBusy: true,
      showActivity: true,
      showPurchaseButton: false,
      showRestoreButton: false,
      showRetryButton: false,
      shouldAutoContinue: false,
      shouldRouteToSettings: false,
    };
  }

  if (isPresentingPaywall) {
    return {
      status: "presenting_paywall",
      isBusy: true,
      showActivity: true,
      showPurchaseButton: false,
      showRestoreButton: false,
      showRetryButton: false,
      shouldAutoContinue: false,
      shouldRouteToSettings: false,
    };
  }

  if (isRestoring) {
    return {
      status: "restoring",
      isBusy: true,
      showActivity: true,
      showPurchaseButton: false,
      showRestoreButton: false,
      showRetryButton: false,
      shouldAutoContinue: false,
      shouldRouteToSettings: false,
    };
  }

  // A failed setup or status check leaves RevenueCat not ready for good (it
  // only becomes ready after a successful check), so the error is shown as
  // soon as nothing is loading, before the not-ready wait below. Waiting
  // first kept the spinner up until the screen's timeout.
  if (hasConfigurationError) {
    return {
      status: "configuration_error",
      isBusy: false,
      showActivity: false,
      showPurchaseButton: false,
      showRestoreButton: true,
      showRetryButton: true,
      shouldAutoContinue: false,
      shouldRouteToSettings,
    };
  }

  if (!isReady) {
    return {
      status: "checking_access",
      isBusy: true,
      showActivity: true,
      showPurchaseButton: false,
      showRestoreButton: false,
      showRetryButton: false,
      shouldAutoContinue: false,
      shouldRouteToSettings: false,
    };
  }

  if (!hasCurrentOffering) {
    return {
      status: "missing_offering",
      isBusy: false,
      showActivity: false,
      showPurchaseButton: false,
      showRestoreButton: true,
      showRetryButton: true,
      shouldAutoContinue: false,
      shouldRouteToSettings,
    };
  }

  if (!hasPaywallPackages) {
    return {
      status: "missing_package",
      isBusy: false,
      showActivity: false,
      showPurchaseButton: false,
      showRestoreButton: true,
      showRetryButton: true,
      shouldAutoContinue: false,
      shouldRouteToSettings,
    };
  }

  if (hasDismissedPaywall) {
    return {
      status: "paywall_dismissed",
      isBusy: false,
      showActivity: false,
      showPurchaseButton: true,
      showRestoreButton: false,
      showRetryButton: false,
      shouldAutoContinue: false,
      shouldRouteToSettings: false,
    };
  }

  return {
    status: "ready_to_purchase",
    isBusy: false,
    showActivity: false,
    showPurchaseButton: true,
    showRestoreButton: true,
    showRetryButton: false,
    shouldAutoContinue: false,
    shouldRouteToSettings: false,
  };
}

// Wording for the in-app paywall screen. Set-up and SDK messages (API keys,
// native modules, RevenueCat internals) are for logs and diagnostics, never
// for members: they get a plain message they can act on (Try again or
// Close). Store messages about a purchase (e.g. a declined payment) are
// already written for members and pass through.
export const PAYWALL_LOAD_ERROR_MESSAGE =
  "We couldn't load SUPPRO Premium right now. Please check your connection and try again.";
export const PURCHASES_UNAVAILABLE_MESSAGE =
  "Purchases aren't available in this version of SUPPRO.";
const TECHNICAL_PAYWALL_ERROR_PATTERN =
  /revenuecat|expo_public|api[ _-]?key|native module|configur|\bsdk\b|initiali[sz]|undefined|exception|\bnull\b/iu;

export function toMemberPaywallErrorMessage(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text || TECHNICAL_PAYWALL_ERROR_PATTERN.test(text)) {
    return PAYWALL_LOAD_ERROR_MESSAGE;
  }
  return text;
}

export function resolveBackNavigationAction({
  canGoBack = false,
  fallbackHref = "/",
}) {
  return canGoBack ? { type: "back" } : { type: "replace", href: fallbackHref };
}

// What the Premium section in Settings shows. Two independent checks can
// answer: the RevenueCat SDK on the device and the account-access Edge
// Function (which asks RevenueCat's REST API with the server key). Either one
// reporting an active entitlement is verified Premium; a successful check
// without one is Free. Only when neither check has succeeded is the status
// unknown, and that is a genuine failure the member can retry. A failed
// request is never read as Free, and Premium is never assumed.
//   client: { hasActiveAccess, isResolved, reason } from resolveRevenueCatAccessState
//   server: { status: "idle" | "loading" | "ready" | "error", access }
export const SUBSCRIPTION_STATUS_VIEWS = Object.freeze({
  CHECKING: "checking",
  PREMIUM: "premium",
  FREE: "free",
  UNAVAILABLE: "unavailable",
});

const CLIENT_FAILURE_REASONS = new Set(["configuration_error", "status_check_failed"]);

export function resolveSubscriptionStatusView({ client = {}, server = {} } = {}) {
  const serverTier =
    server.status === "ready" && server.access && typeof server.access === "object"
      ? server.access.tier
      : null;

  if (client.hasActiveAccess === true || serverTier === "premium") {
    return SUBSCRIPTION_STATUS_VIEWS.PREMIUM;
  }

  const clientFailed = CLIENT_FAILURE_REASONS.has(client.reason);
  const clientCheckedFree = client.isResolved === true && !clientFailed;

  if (serverTier === "free" || clientCheckedFree) {
    return SUBSCRIPTION_STATUS_VIEWS.FREE;
  }

  // Neither check has confirmed anything yet: wait for the server unless it
  // has already failed.
  return server.status === "error"
    ? SUBSCRIPTION_STATUS_VIEWS.UNAVAILABLE
    : SUBSCRIPTION_STATUS_VIEWS.CHECKING;
}
