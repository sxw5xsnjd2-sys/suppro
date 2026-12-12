import {
  CATALOG_TYPES,
  getCatalogType,
  SUPPLEMENT_PRODUCT_PREFIX,
} from "@/features/supplements/catalog";
import { isCustomTrackedSupplement } from "@/features/supplements/isCustomTrackedSupplement";

// Mirrors the public_profiles and stacks constraints in
// supabase/migrations/202611140001_add_public_profiles_and_stacks.sql, as
// amended by 202611140002, 202611150001 and 202611170001. The username is the only public
// identity; profiles.name is never used here.
export const VISIBILITY = Object.freeze({
  PRIVATE: "private",
  PUBLIC: "public",
});

export const STACK_ITEM_TYPES = Object.freeze({
  SUPPLEMENT_PRODUCT: "supplement_product",
  ACTIVE_INGREDIENT: "active_ingredient",
  CUSTOM: "custom",
});

export const STACK_VISIBILITY_STATES = Object.freeze({
  NO_PROFILE: "no_profile",
  PRIVATE: "private",
  HIDDEN: "hidden",
  PUBLIC: "public",
});

export const MAX_PUBLIC_STACK_ITEMS = 50;
// Must match public.current_stacks_community_terms_version().
export const COMMUNITY_TERMS_VERSION = "2026-11-15";
export const SUPPORT_EMAIL = "hello@suppro.co.uk";
export const SHARED_STACK_NOTE =
  "A Stack is shared supplement information from that member's Tracker. It may not be up to date and isn't medical advice.";
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;
// Must match guard_public_profile_username() (interval '720 hours'). The
// server enforces it; the app only uses it to explain when editing reopens.
export const USERNAME_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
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
const MAX_STACK_ITEM_NAME_LENGTH = 80;
const USERNAME_PATTERN = /^[a-z0-9_]+$/u;
const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "help",
  "moderator",
  "official",
  "staff",
  "support",
  "team",
]);

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function collapseWhitespace(value) {
  return trimString(value)
    .replace(/[\u0000-\u001F\u007F]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/* ----------------------------------------
   Profile fields
----------------------------------------- */
export function normalizeUsernameInput(value) {
  return trimString(value).replace(/^@+/u, "").toLowerCase();
}

export function getUsernameError(username) {
  if (!username) return "Choose a username.";
  if (username.length < USERNAME_MIN_LENGTH) {
    return `Usernames need at least ${USERNAME_MIN_LENGTH} characters.`;
  }
  if (username.length > USERNAME_MAX_LENGTH) {
    return `Usernames can be up to ${USERNAME_MAX_LENGTH} characters.`;
  }
  if (!USERNAME_PATTERN.test(username)) {
    return "Use only lowercase letters, numbers and underscores.";
  }
  if (RESERVED_USERNAMES.has(username) || username.includes("suppro")) {
    return "That username isn't available.";
  }
  return "";
}

// When the member may change their username again, or null if they can now
// (or have no username yet).
export function getUsernameChangeAvailableAt(profile, now = Date.now()) {
  const changedAt = Date.parse(trimString(profile?.username_changed_at));
  if (!profile?.username || !Number.isFinite(changedAt)) return null;
  const availableAt = changedAt + USERNAME_CHANGE_COOLDOWN_MS;
  return availableAt > now ? new Date(availableAt) : null;
}

// "15 December 2026", in the device's time zone.
export function formatUsernameChangeDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${date.getDate()} ${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`;
}

export function formatPublicUsername(username) {
  const normalized = normalizeUsernameInput(username);
  return normalized ? `@${normalized}` : "";
}

// "supplement_guru" -> "SG", "rhami" -> "R".
export function getProfileInitials(username) {
  const initials = normalizeUsernameInput(username)
    .split("_")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("");
  return initials ? initials.toLocaleUpperCase() : "?";
}

/* ----------------------------------------
   Visibility
----------------------------------------- */
export function isPublicVisibility(value) {
  return value === VISIBILITY.PUBLIC;
}

export function hasAcceptedCommunityTerms(profile) {
  return Boolean(trimString(profile?.community_terms_accepted_at));
}

// Profiles made public before the guidelines existed stay out of Discover
// People until their owner accepts them.
export function needsCommunityTermsForDiscovery(profile) {
  return (
    isPlainObject(profile) &&
    (isPublicVisibility(profile.profile_visibility) ||
      isPublicVisibility(profile.stack_visibility)) &&
    !hasAcceptedCommunityTerms(profile)
  );
}

// Adds the acceptance to a visibility change when it is still needed.
export function withCommunityTermsAcceptance(profile, patch) {
  return hasAcceptedCommunityTerms(profile)
    ? patch
    : { ...patch, community_terms_version: COMMUNITY_TERMS_VERSION };
}

// A Stack can only be shared from a public profile. A public profile can
// still keep its Stack private. The database enforces the same rule
// (202612100002_require_public_profile_for_shared_stack.sql).
export function canShareStack(profile) {
  return isPlainObject(profile) && isPublicVisibility(profile.profile_visibility);
}

// Making a profile private always stops sharing its Stack too.
export function getMakeProfilePrivatePatch(profile) {
  return isPublicVisibility(profile?.stack_visibility)
    ? { profile_visibility: VISIBILITY.PRIVATE, stack_visibility: VISIBILITY.PRIVATE }
    : { profile_visibility: VISIBILITY.PRIVATE };
}

// Publishing from a private profile needs the member to make the profile
// public too, in the same change.
export function getPublishStackPatch(profile, { makeProfilePublic = false } = {}) {
  const patch = { stack_visibility: VISIBILITY.PUBLIC };
  if (!canShareStack(profile)) {
    if (!makeProfilePublic) return null;
    patch.profile_visibility = VISIBILITY.PUBLIC;
  }
  return withCommunityTermsAcceptance(profile, patch);
}

export function getStackVisibilityState(profile) {
  if (!isPlainObject(profile)) return STACK_VISIBILITY_STATES.NO_PROFILE;
  if (!isPublicVisibility(profile.stack_visibility)) {
    return STACK_VISIBILITY_STATES.PRIVATE;
  }
  if (!isPublicVisibility(profile.profile_visibility)) {
    return STACK_VISIBILITY_STATES.HIDDEN;
  }
  return STACK_VISIBILITY_STATES.PUBLIC;
}

const STACK_VISIBILITY_COPY = {
  [STACK_VISIBILITY_STATES.NO_PROFILE]: {
    label: "Private",
    detail: "Set your username to choose whether to share your Stack.",
  },
  [STACK_VISIBILITY_STATES.PRIVATE]: {
    label: "Private",
    detail: "Only you can see your Stack.",
  },
  // Only for records from before shared Stacks required a public profile.
  [STACK_VISIBILITY_STATES.HIDDEN]: {
    label: "Not shared",
    detail:
      "Your profile is private, so your Stack isn't shared. Make your profile public to share it.",
  },
  [STACK_VISIBILITY_STATES.PUBLIC]: {
    label: "Public",
    detail: "Your Stack is visible on your public profile.",
  },
};

export function describeStackVisibility(profile) {
  const state = getStackVisibilityState(profile);
  return { state, ...STACK_VISIBILITY_COPY[state] };
}

/* ----------------------------------------
   Public Stack payload
----------------------------------------- */
function isActiveOnDate(supplement, today) {
  const startDate = trimString(supplement?.startDate);
  const endDate = trimString(supplement?.endDate);
  if (startDate && today < startDate) return false;
  if (endDate && today > endDate) return false;
  return true;
}

function getStackItemReference(supplement) {
  if (isCustomTrackedSupplement(supplement)) {
    return { type: STACK_ITEM_TYPES.CUSTOM, id: null };
  }

  const catalogId = trimString(supplement?.catalogId);
  const catalogType = supplement?.catalogType ?? getCatalogType(catalogId);

  if (
    catalogType === CATALOG_TYPES.SUPPLEMENT_PRODUCT &&
    catalogId.startsWith(SUPPLEMENT_PRODUCT_PREFIX)
  ) {
    const productId = catalogId.slice(SUPPLEMENT_PRODUCT_PREFIX.length).trim();
    if (productId) {
      return { type: STACK_ITEM_TYPES.SUPPLEMENT_PRODUCT, id: productId };
    }
  }

  if (catalogType === CATALOG_TYPES.ACTIVE_INGREDIENT && catalogId) {
    return { type: STACK_ITEM_TYPES.ACTIVE_INGREDIENT, id: catalogId };
  }

  return { type: STACK_ITEM_TYPES.CUSTOM, id: null };
}

// The only Tracker data that ever leaves the device for a public Stack: which
// catalogue item (or custom name) is active today. The server rebuilds names,
// brands, images and scores from the catalogue; doses, times, schedules and the
// taken log are never read here.
export function buildPublicStackInput(supplements, { today } = {}) {
  const dateKey = trimString(today) || getLocalDateKey();
  const seen = new Set();
  const items = [];

  (Array.isArray(supplements) ? supplements : []).forEach((supplement) => {
    if (!isPlainObject(supplement) || !isActiveOnDate(supplement, dateKey)) {
      return;
    }

    const name = Array.from(collapseWhitespace(supplement.name))
      .slice(0, MAX_STACK_ITEM_NAME_LENGTH)
      .join("");
    const reference = getStackItemReference(supplement);
    if (!reference.id && !name) return;

    const key = `${reference.type}:${reference.id ?? name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);

    items.push(
      reference.id
        ? { type: reference.type, id: reference.id, name }
        : { type: reference.type, name }
    );
  });

  return items
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name, "en", { sensitivity: "base" }) ||
        left.type.localeCompare(right.type) ||
        String(left.id ?? "").localeCompare(String(right.id ?? ""))
    )
    .slice(0, MAX_PUBLIC_STACK_ITEMS);
}

export function getPublicStackSignature(items) {
  return JSON.stringify(Array.isArray(items) ? items : []);
}

function finiteScoreOrNull(value) {
  const score = Number(value);
  return value !== null && value !== "" && Number.isFinite(score)
    ? Math.round(score)
    : null;
}

// Normalises server-built items (preview RPC or stacks.items) for display.
export function normalizePublicStackItems(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(isPlainObject)
    .map((row, index) => {
      const type = Object.values(STACK_ITEM_TYPES).includes(row.type)
        ? row.type
        : STACK_ITEM_TYPES.CUSTOM;
      const id = trimString(row.id) || null;
      const imageUrl = trimString(row.image_url ?? row.imageUrl);
      return {
        key: `${type}:${id ?? `${index}:${trimString(row.name)}`}`,
        type,
        id,
        name: trimString(row.name),
        brand: trimString(row.brand) || null,
        imageUrl: imageUrl.startsWith("https://") ? imageUrl : null,
        evidenceScore: finiteScoreOrNull(row.evidence_score ?? row.evidenceScore),
      };
    })
    .filter((item) => item.name);
}

/* ----------------------------------------
   Errors
----------------------------------------- */
function getErrorText(error) {
  return [error?.message, error?.details, error?.hint]
    .map(trimString)
    .filter(Boolean)
    .join(" ");
}

export function isStackPublishBlockedError(error) {
  return (
    trimString(error?.code) === "42501" ||
    /row-level security/iu.test(getErrorText(error))
  );
}

export function getPublicProfileErrorMessage(
  error,
  fallback = "Something went wrong. Please try again."
) {
  const code = trimString(error?.code);
  const text = getErrorText(error);

  if (code === "23505") return "That username is already taken.";
  if (code === "23514") {
    if (/community_terms/iu.test(text)) {
      return "Please agree to the Community Guidelines first.";
    }
    if (/username_change_cooldown/iu.test(text)) {
      return "You can only change your username once every 30 days.";
    }
    if (/stack_requires_public_profile/iu.test(text)) {
      return "Make your profile public before sharing your Stack.";
    }
    return "That username isn't available.";
  }
  if (code === "23503") return "Finish setting up your account first.";
  if (code === "session_mismatch") return "Your session changed. Please try again.";
  if (isStackPublishBlockedError(error)) {
    return "You don't have permission to do that. Please sign in again.";
  }
  return fallback;
}
