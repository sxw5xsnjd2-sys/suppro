// Which app actions are free, metered or Premium. The server is the authority
// (account-access, scan-barcode, stacks-discovery and premium-content all
// re-check); this only decides what the app shows and when it offers the
// paywall.
//
// Action names are the ones screens already pass to
// requireSubscriptionAccess(). Anything not listed as free stays Premium, so
// features outside the free tier keep their existing rules.

export const FREE_ACTIONS = new Set([
  // Own Stack (the Tracker): add, edit, delete, mark taken, share.
  "supplement_tracking",
  // Basic product search and product details (identity, label, overall score).
  "supplement_search",
  "supplement_info",
  // Scanning is metered by the monthly allowance, not by Premium.
  "scanner",
  "photo_rescue",
  // Finding people by username and previewing them.
  "people_search",
]);

export const PREMIUM_ACTIONS = Object.freeze({
  DETAILED_EVIDENCE: "detailed_evidence",
  RANKINGS: "benefit_ranking",
  AI_CHAT: "ai_chat",
  AI_SUMMARY: "ai_summary",
  FAVOURITES: "favourites",
  HEALTH_METRICS: "health_metrics",
});

export const METERED_FEATURES = Object.freeze({
  SCAN: "scan",
  STACK_VIEW: "stack_view",
});

export const FREE_MONTHLY_SCANS = 3;
export const FREE_MONTHLY_STACK_VIEWS = 1;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function isFreeAction(actionName) {
  return typeof actionName === "string" && FREE_ACTIONS.has(actionName);
}

function usageFor(accountAccess, feature) {
  if (!accountAccess || typeof accountAccess !== "object") return null;
  return feature === METERED_FEATURES.STACK_VIEW
    ? accountAccess.stackViews ?? null
    : accountAccess.scans ?? null;
}

// status:
//   unlimited  Premium (client or server says so)
//   available  free with at least one use left
//   exhausted  free with none left: offer the paywall before any work
//   unknown    usage hasn't loaded or failed; let the server decide
export function resolveMeteredAccess({
  hasActiveAccess = false,
  accountAccess = null,
  feature = METERED_FEATURES.SCAN,
}) {
  if (hasActiveAccess || accountAccess?.tier === "premium") {
    return { status: "unlimited", remaining: null, limit: null };
  }
  const usage = usageFor(accountAccess, feature);
  if (!usage || !Number.isFinite(usage.remaining)) {
    return { status: "unknown", remaining: null, limit: null };
  }
  return {
    status: usage.remaining > 0 ? "available" : "exhausted",
    remaining: usage.remaining,
    limit: Number.isFinite(usage.limit) ? usage.limit : null,
  };
}

// "2 of 3 scans remaining this month"; "" when there's nothing to show.
export function formatScanAllowanceLabel(meteredAccess) {
  if (meteredAccess?.status !== "available" && meteredAccess?.status !== "exhausted") {
    return "";
  }
  const { remaining, limit } = meteredAccess;
  if (!Number.isFinite(limit)) return "";
  if (remaining <= 0) return "No free scans left this month";
  return `${remaining} of ${limit} free ${limit === 1 ? "scan" : "scans"} remaining this month`;
}

// "1 December" in the device's time zone, from the server's reset time.
export function formatAllowanceResetDate(resetsAt) {
  const time = Date.parse(typeof resetsAt === "string" ? resetsAt : "");
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  return `${date.getDate()} ${MONTH_NAMES[date.getMonth()]}`;
}

export const PHOTO_RECOVERY_LIMIT_TITLE = "Photo recovery limit reached";

// What the scanner says about adding a product a barcode scan didn't find.
// Only the server's answer for this scan counts (see requestScanRecovery in
// src/data/scanBarcodeApi.js): nothing is promised until it arrives.
//   { kind: "free", message }          adding it is free
//   { kind: "limit_reached", title, message }
//                                      this month's free photo recoveries are
//                                      used up; the scan wasn't charged and
//                                      the addition can't go ahead
//   { kind: "none", message: "" }      nothing to say (Premium, unknown yet,
//                                      or the request failed)
export const PRODUCT_ADDITION_KINDS = Object.freeze({
  FREE: "free",
  LIMIT_REACHED: "limit_reached",
  NONE: "none",
});

export function describeProductAddition({ recovery, scanAccess } = {}) {
  const none = { kind: PRODUCT_ADDITION_KINDS.NONE, message: "" };
  if (scanAccess?.status === "unlimited") return none;

  const status = typeof recovery?.status === "string" ? recovery.status : "";
  if (status === "recovery") {
    return {
      kind: PRODUCT_ADDITION_KINDS.FREE,
      message: "Adding it won't use one of your free scans.",
    };
  }
  if (status !== "recovery_limit") return none;

  const limit =
    Number.isFinite(recovery?.recoveries?.limit) && recovery.recoveries.limit > 0
      ? recovery.recoveries.limit
      : null;
  const resetDate = formatAllowanceResetDate(recovery?.recoveries?.resetsAt);
  const used = limit
    ? `You've used all ${limit} free photo ${limit === 1 ? "recovery" : "recoveries"} this month.`
    : "You've used all your free photo recoveries this month.";
  const reset = resetDate
    ? `Your free recoveries reset on ${resetDate}.`
    : "Your free recoveries reset next month.";
  // Premium scans, including photo scans, have no monthly allowance on the
  // server (scan-barcode and scan-supplement-photos skip metering for it).
  return {
    kind: PRODUCT_ADDITION_KINDS.LIMIT_REACHED,
    title: PHOTO_RECOVERY_LIMIT_TITLE,
    message: `${used} ${reset} SUPPRO Premium has no monthly limit on scans or photo recoveries.`,
  };
}

// Server error codes that mean "offer the paywall", as opposed to errors that
// mean "try again" (an outage is never a reason to ask for payment).
const PAYWALL_ERROR_CODES = new Set([
  "scan_quota_exceeded",
  "stack_view_quota_exceeded",
  "premium_required",
  "premium_entitlement_required",
]);

export function isPaywallErrorCode(code) {
  return typeof code === "string" && PAYWALL_ERROR_CODES.has(code);
}
