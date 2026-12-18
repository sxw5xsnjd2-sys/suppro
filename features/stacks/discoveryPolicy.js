import { STACK_ITEM_TYPES } from "@/features/stacks/stackPolicy";
import { SUPPLEMENT_PRODUCT_PREFIX } from "@/features/supplements/catalog";

// Mirrors supabase/functions/_shared/stacks-discovery-policy.js.
export const DISCOVERY_SEARCH_MIN_LENGTH = 2;
export const DISCOVERY_SEARCH_MAX_LENGTH = 20;
export const DISCOVERY_SEARCH_DEBOUNCE_MS = 300;
export const DISCOVERY_MAX_RESULTS = 20;
export const REPORT_DETAILS_MAX_LENGTH = 500;
const SEARCH_QUERY_PATTERN = /^[a-z0-9_]+$/u;

export const REPORT_REASONS = Object.freeze([
  { value: "offensive_username", label: "Offensive username" },
  { value: "offensive_supplement_name", label: "Offensive supplement name" },
  {
    value: "inappropriate_photo",
    label: "Inappropriate profile picture",
    requiresPhoto: true,
  },
  { value: "impersonation", label: "Pretending to be someone else" },
  { value: "spam", label: "Spam" },
  { value: "other", label: "Something else" },
]);

// The photo reason is only offered when the profile shows a photo.
export function getReportReasons({ hasPhoto = false } = {}) {
  return REPORT_REASONS.filter((reason) => hasPhoto || !reason.requiresPhoto);
}

export const DISCOVERY_ERROR_KINDS = Object.freeze({
  PREMIUM: "premium",
  STACK_VIEW_LIMIT: "stack_view_limit",
  SESSION_CLOSED: "session_closed",
  SIGNED_OUT: "signed_out",
  RATE_LIMITED: "rate_limited",
  OFFLINE: "offline",
  UNAVAILABLE: "unavailable",
});

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeDiscoveryQuery(value) {
  return trimString(value).replace(/^@+/u, "").toLowerCase();
}

// "idle" below the minimum length, "invalid" for characters a username can't
// contain, otherwise "ready".
export function getDiscoveryQueryState(query) {
  const normalized = normalizeDiscoveryQuery(query);
  if (normalized.length < DISCOVERY_SEARCH_MIN_LENGTH) return "idle";
  if (
    normalized.length > DISCOVERY_SEARCH_MAX_LENGTH ||
    !SEARCH_QUERY_PATTERN.test(normalized)
  ) {
    return "invalid";
  }
  return "ready";
}

export function getDiscoveryErrorKind(error) {
  const status = Number(error?.status);
  const code = trimString(error?.code).toLowerCase();
  if (code === "stack_view_quota_exceeded" || status === 402) {
    return DISCOVERY_ERROR_KINDS.STACK_VIEW_LIMIT;
  }
  if (code === "stack_view_session_closed" || status === 409) {
    return DISCOVERY_ERROR_KINDS.SESSION_CLOSED;
  }
  if (code === "premium_entitlement_required" || status === 403) {
    return DISCOVERY_ERROR_KINDS.PREMIUM;
  }
  if (status === 401) return DISCOVERY_ERROR_KINDS.SIGNED_OUT;
  if (status === 429 || error?.isQuotaLimited) {
    return DISCOVERY_ERROR_KINDS.RATE_LIMITED;
  }
  if (!Number.isFinite(status) || status === 0) {
    return DISCOVERY_ERROR_KINDS.OFFLINE;
  }
  return DISCOVERY_ERROR_KINDS.UNAVAILABLE;
}

const DISCOVERY_ERROR_COPY = {
  [DISCOVERY_ERROR_KINDS.PREMIUM]: "Discover People is part of SUPPRO Premium.",
  [DISCOVERY_ERROR_KINDS.STACK_VIEW_LIMIT]:
    "You've used your free Stack view for this month.",
  [DISCOVERY_ERROR_KINDS.SESSION_CLOSED]:
    "This viewing has ended. Open the Stack again to view it.",
  [DISCOVERY_ERROR_KINDS.SIGNED_OUT]: "Sign in again to use Discover People.",
  [DISCOVERY_ERROR_KINDS.RATE_LIMITED]:
    "You're doing that a bit too quickly. Please wait a minute and try again.",
  [DISCOVERY_ERROR_KINDS.OFFLINE]:
    "You seem to be offline. Check your connection and try again.",
  [DISCOVERY_ERROR_KINDS.UNAVAILABLE]:
    "Something went wrong. Please try again.",
};

export function getDiscoveryErrorMessage(error) {
  return DISCOVERY_ERROR_COPY[getDiscoveryErrorKind(error)];
}

export function getPublicProfileHref(publicId) {
  return `/people/${encodeURIComponent(trimString(publicId))}`;
}

const PUBLIC_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const WEB_ORIGIN_PATTERN = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/u;

export function isPublicProfileId(value) {
  return PUBLIC_ID_PATTERN.test(trimString(value));
}

// The link a member shares for their own profile and Stack. It opens the same
// screen as Discover People, behind the same sign-in and monthly view rules.
// origin is the website that hosts the link files (docs/stack-links.md). Until
// that is set up the app's own suppro:// link is used, which opens SUPPRO but
// does nothing on a phone without it.
export function getPublicProfileShareUrl(publicId, { origin = "" } = {}) {
  if (!isPublicProfileId(publicId)) return "";
  const id = trimString(publicId).toLowerCase();
  const webOrigin = trimString(origin).replace(/\/+$/u, "");
  return WEB_ORIGIN_PATTERN.test(webOrigin)
    ? `${webOrigin}/people/${id}`
    : `suppro://people/${id}`;
}

// Only the link is shared. With a sentence as well, "Copy" puts both on the
// clipboard, and pasting that into a browser searches for it.
export function getStackShareContent(url, platformOS) {
  return platformOS === "ios" ? { url } : { message: url };
}

// Opens the existing SUPPRO product or ingredient page. Custom supplements
// have no catalogue page.
export function getStackItemDetailsRoute(item) {
  const id = trimString(item?.id);
  if (!id) return null;

  if (item.type === STACK_ITEM_TYPES.SUPPLEMENT_PRODUCT) {
    return {
      pathname: "/modal/supplement-info",
      params: { id: `${SUPPLEMENT_PRODUCT_PREFIX}${id}`, name: item.name },
    };
  }
  if (item.type === STACK_ITEM_TYPES.ACTIVE_INGREDIENT) {
    return {
      pathname: "/modal/supplement-info",
      params: { id, name: item.name },
    };
  }
  return null;
}
