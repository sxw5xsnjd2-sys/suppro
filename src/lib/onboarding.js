import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "./supabase";
import { canEnterAuthenticatedApp, hasNonAnonymousSession } from "./authState";
import {
  PRIVACY_CHOICES_VERSION,
  hasRecordedEveryChoice,
  loadPrivacyChoices,
} from "@/features/privacy/privacyChoices";

export const QUESTIONNAIRE_STORAGE_KEY = "suppro.onboarding.questionnaire.v1";
export const ONBOARDING_DRAFT_STORAGE_KEY = "suppro.onboarding.draft.v1";
export const SIGNUP_PROMPTED_STORAGE_KEY = "suppro.onboarding.signupPrompted.v1";
export const SIGNUP_COMPLETED_STORAGE_KEY =
  "suppro.onboarding.signupCompleted.v1";
export const ONBOARDING_PREMIUM_COMPLETED_STORAGE_KEY =
  "suppro.onboarding.premiumCompleted.v1";
export const ONBOARDING_RATING_COMPLETED_STORAGE_KEY =
  "suppro.onboarding.ratingCompleted.v1";
export const ONBOARDING_APPLE_HEALTH_COMPLETED_STORAGE_KEY =
  "suppro.onboarding.appleHealthCompleted.v1";
export const ONBOARDING_APPLE_HEALTH_CONNECT_REQUESTED_STORAGE_KEY =
  "suppro.onboarding.appleHealthConnectRequested.v1";
export const ONBOARDING_RATING_REVIEW_ATTEMPTED_STORAGE_KEY =
  "suppro.onboarding.ratingReviewAttempted.v1";
export const ONBOARDING_REFERRAL_SOURCE_STORAGE_KEY =
  "suppro.onboarding.referralSource.v1";
// Short onboarding (v2): the introductory slides and the educational notice.
export const ONBOARDING_INTRO_COMPLETED_STORAGE_KEY =
  "suppro.onboarding.introCompleted.v2";
// The optional Apple Health offer is shown once per account on this device.
export const ONBOARDING_APPLE_HEALTH_OFFERED_KEY_PREFIX =
  "suppro.onboarding.appleHealthOffered.v2";
// The optional reminder (notification) offer, also once per account.
export const ONBOARDING_NOTIFICATIONS_OFFERED_KEY_PREFIX =
  "suppro.onboarding.notificationsOffered.v1";
// The optional privacy choices step ("Your privacy, your choice"). The
// account's choices on the server decide: an account that has made every
// choice under the current wording never sees it, on any device or after a
// reinstall. This marker (per account, holding the wording version) only
// saves asking the server again on this device, and stops the step repeating
// here after "Continue with everything off". A new wording version asks again.
export const ONBOARDING_PRIVACY_OFFERED_KEY_PREFIX =
  "suppro.onboarding.privacyChoicesOffered.v1";
// Set when an account is created on this device and cleared when its setup
// finishes. The optional Apple Health and reminder steps belong to setting up
// a new account only, so a returning member who logs in never repeats them,
// and one account's progress can never skip or repeat another's.
export const ONBOARDING_NEW_ACCOUNT_SETUP_KEY_PREFIX =
  "suppro.onboarding.newAccountSetup.v1";
// Answers given so far on the profile screens, kept only on this device until
// they're saved to the account, so closing the app doesn't lose them.
// Removed once the profile is saved, on sign out and on account deletion.
export const ONBOARDING_PROFILE_DRAFT_KEY_PREFIX =
  "suppro.onboarding.profileDraft.v1";
const ACCOUNT_SETUP_COMPLETIONS_TABLE = "account_setup_completions";
// The supported age policy: SUPPRO is for adults (the former questionnaire
// offered 18-24 upwards).
export const MIN_PROFILE_AGE = 18;
export const MAX_PROFILE_AGE = 120;

export const ONBOARDING_GATE_STATES = Object.freeze({
  NEEDS_INTRO: "needs_intro",
  NEEDS_PAYWALL: "needs_paywall",
  NEEDS_SIGNUP: "needs_signup",
  NEEDS_LOGIN: "needs_login",
  NEEDS_PRIVACY: "needs_privacy",
  NEEDS_PROFILE: "needs_profile",
  NEEDS_APPLE_HEALTH: "needs_apple_health",
  NEEDS_NOTIFICATIONS: "needs_notifications",
  COMPLETE: "complete",
});

const onboardingGateListeners = new Set();

export function notifyOnboardingGateChange() {
  onboardingGateListeners.forEach((listener) => {
    try {
      listener();
    } catch (error) {
      console.error("Failed to notify onboarding gate listener", error);
    }
  });
}

export function subscribeOnboardingGateChange(listener) {
  onboardingGateListeners.add(listener);

  return () => {
    onboardingGateListeners.delete(listener);
  };
}

function parseStoredJson(raw) {
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeOnboardingMode(mode) {
  return mode === "retake" ? "retake" : "first_run";
}

function normalizeOnboardingDraft(draft) {
  if (!draft || typeof draft !== "object") return null;

  const answers =
    draft.answers && typeof draft.answers === "object" ? draft.answers : {};
  const currentStepKey =
    typeof draft.currentStepKey === "string" && draft.currentStepKey.trim()
      ? draft.currentStepKey.trim()
      : null;
  const currentPageIndex = Number.isInteger(draft.currentPageIndex)
    ? Math.max(0, draft.currentPageIndex)
    : 0;

  return {
    currentStepKey,
    currentPageIndex,
    answers,
    mode: normalizeOnboardingMode(draft.mode),
  };
}

export async function getQuestionnaireAnswers() {
  const raw = await AsyncStorage.getItem(QUESTIONNAIRE_STORAGE_KEY);
  return parseStoredJson(raw);
}

export async function hasCompletedQuestionnaire() {
  const data = await getQuestionnaireAnswers();
  return Boolean(data?.completedAt);
}

export async function loadOnboardingDraft() {
  const raw = await AsyncStorage.getItem(ONBOARDING_DRAFT_STORAGE_KEY);
  return normalizeOnboardingDraft(parseStoredJson(raw));
}

export async function saveOnboardingDraft(draft) {
  const normalized = normalizeOnboardingDraft(draft);
  if (!normalized) {
    throw new Error("Onboarding draft must be an object.");
  }

  await AsyncStorage.setItem(
    ONBOARDING_DRAFT_STORAGE_KEY,
    JSON.stringify(normalized)
  );
}

export async function clearOnboardingDraft() {
  await AsyncStorage.removeItem(ONBOARDING_DRAFT_STORAGE_KEY);
}

export async function hasCompletedOnboardingPremium() {
  return (
    (await AsyncStorage.getItem(ONBOARDING_PREMIUM_COMPLETED_STORAGE_KEY)) ===
    "true"
  );
}

export async function hasCompletedOnboardingRating() {
  return (
    (await AsyncStorage.getItem(ONBOARDING_RATING_COMPLETED_STORAGE_KEY)) ===
    "true"
  );
}

export async function hasCompletedOnboardingAppleHealth() {
  return (
    (await AsyncStorage.getItem(ONBOARDING_APPLE_HEALTH_COMPLETED_STORAGE_KEY)) ===
    "true"
  );
}

// Per account: one account choosing to connect Apple Health must never
// connect it for another account that signs in on the same device.
export async function hasRequestedOnboardingAppleHealthConnect(userId) {
  if (!userId) return false;
  return (
    (await AsyncStorage.getItem(
      accountScopedKey(ONBOARDING_APPLE_HEALTH_CONNECT_REQUESTED_STORAGE_KEY, userId)
    )) === "true"
  );
}

export async function hasCompletedOnboardingReferralSource() {
  const data = parseStoredJson(
    await AsyncStorage.getItem(ONBOARDING_REFERRAL_SOURCE_STORAGE_KEY)
  );

  return Boolean(
    typeof data?.source === "string" &&
      data.source.trim() &&
      typeof data?.completedAt === "string" &&
      data.completedAt.trim()
  );
}

export async function markOnboardingRatingComplete() {
  await AsyncStorage.setItem(ONBOARDING_RATING_COMPLETED_STORAGE_KEY, "true");
  notifyOnboardingGateChange();
}

export async function clearOnboardingRatingComplete() {
  await AsyncStorage.removeItem(ONBOARDING_RATING_COMPLETED_STORAGE_KEY);
  notifyOnboardingGateChange();
}

export async function markOnboardingAppleHealthComplete() {
  await AsyncStorage.setItem(
    ONBOARDING_APPLE_HEALTH_COMPLETED_STORAGE_KEY,
    "true"
  );
  notifyOnboardingGateChange();
}

export async function clearOnboardingAppleHealthComplete() {
  await AsyncStorage.removeItem(ONBOARDING_APPLE_HEALTH_COMPLETED_STORAGE_KEY);
  notifyOnboardingGateChange();
}

export async function markOnboardingAppleHealthConnectRequested(userId) {
  if (!userId) return;
  await AsyncStorage.setItem(
    accountScopedKey(ONBOARDING_APPLE_HEALTH_CONNECT_REQUESTED_STORAGE_KEY, userId),
    "true"
  );
}

export async function hasAttemptedOnboardingRatingReview() {
  return (
    (await AsyncStorage.getItem(
      ONBOARDING_RATING_REVIEW_ATTEMPTED_STORAGE_KEY
    )) === "true"
  );
}

export async function markOnboardingRatingReviewAttempted() {
  await AsyncStorage.setItem(
    ONBOARDING_RATING_REVIEW_ATTEMPTED_STORAGE_KEY,
    "true"
  );
}

export async function markOnboardingReferralSourceComplete(source) {
  const normalizedSource = typeof source === "string" ? source.trim() : "";

  if (!normalizedSource) {
    throw new Error("Onboarding referral source is required.");
  }

  await AsyncStorage.setItem(
    ONBOARDING_REFERRAL_SOURCE_STORAGE_KEY,
    JSON.stringify({
      source: normalizedSource,
      completedAt: new Date().toISOString(),
    })
  );
  notifyOnboardingGateChange();
}

export async function clearOnboardingReferralSourceComplete() {
  await AsyncStorage.removeItem(ONBOARDING_REFERRAL_SOURCE_STORAGE_KEY);
  notifyOnboardingGateChange();
}

export async function markOnboardingPremiumComplete() {
  await AsyncStorage.setItem(ONBOARDING_PREMIUM_COMPLETED_STORAGE_KEY, "true");
  notifyOnboardingGateChange();
}

export async function clearOnboardingPremiumComplete() {
  await AsyncStorage.removeItem(ONBOARDING_PREMIUM_COMPLETED_STORAGE_KEY);
  notifyOnboardingGateChange();
}

export async function hasCompletedOnboardingIntro() {
  return Boolean(
    parseStoredJson(await AsyncStorage.getItem(ONBOARDING_INTRO_COMPLETED_STORAGE_KEY))
      ?.completedAt
  );
}

// The member saw the introduction and agreed to the educational notice. No
// questionnaire answers are collected: anything the old questionnaire asked
// (medications, conditions, pregnancy, metrics) stays unknown.
export async function markOnboardingIntroComplete() {
  await AsyncStorage.setItem(
    ONBOARDING_INTRO_COMPLETED_STORAGE_KEY,
    JSON.stringify({
      completedAt: new Date().toISOString(),
      educationalNoticeAccepted: true,
      version: 2,
    })
  );
  notifyOnboardingGateChange();
}

function accountScopedKey(prefix, userId) {
  return `${prefix}:account:${userId}`;
}

// Only this account's own marker counts. (The former device-wide
// "appleHealthCompleted" flag outlived deleted accounts, which is why a
// recreated account never saw the step.)
export async function hasOfferedOnboardingAppleHealth(userId) {
  if (!userId) return true;
  return (
    (await AsyncStorage.getItem(
      accountScopedKey(ONBOARDING_APPLE_HEALTH_OFFERED_KEY_PREFIX, userId)
    )) === "true"
  );
}

export async function markOnboardingAppleHealthOffered(userId) {
  if (userId) {
    await AsyncStorage.setItem(
      accountScopedKey(ONBOARDING_APPLE_HEALTH_OFFERED_KEY_PREFIX, userId),
      "true"
    );
  }
  notifyOnboardingGateChange();
}

export async function hasOfferedOnboardingNotifications(userId) {
  if (!userId) return true;
  return (
    (await AsyncStorage.getItem(
      accountScopedKey(ONBOARDING_NOTIFICATIONS_OFFERED_KEY_PREFIX, userId)
    )) === "true"
  );
}

export async function markOnboardingNotificationsOffered(userId) {
  if (userId) {
    await AsyncStorage.setItem(
      accountScopedKey(ONBOARDING_NOTIFICATIONS_OFFERED_KEY_PREFIX, userId),
      "true"
    );
  }
  notifyOnboardingGateChange();
}

export async function hasOfferedOnboardingPrivacy(userId) {
  if (!userId) return true;
  return (
    (await AsyncStorage.getItem(
      accountScopedKey(ONBOARDING_PRIVACY_OFFERED_KEY_PREFIX, userId)
    )) === String(PRIVACY_CHOICES_VERSION)
  );
}

// The member chose (Save preferences or Decline all) or continued after a
// failed save: the step isn't shown again on this device. Never a consent.
export async function markOnboardingPrivacyOffered(userId) {
  await rememberPrivacyStepOffered(userId);
  notifyOnboardingGateChange();
}

async function rememberPrivacyStepOffered(userId) {
  if (!userId) return;
  await AsyncStorage.setItem(
    accountScopedKey(ONBOARDING_PRIVACY_OFFERED_KEY_PREFIX, userId),
    String(PRIVACY_CHOICES_VERSION)
  );
}

// Whether a signed-in account still needs the privacy step: not offered on
// this device and not every choice recorded on the server. If the choices
// can't be read (offline), the app isn't held up: the next launch asks again.
export async function needsOnboardingPrivacyChoices(userId) {
  if (!userId || (await hasOfferedOnboardingPrivacy(userId))) return false;
  try {
    if (!hasRecordedEveryChoice(await loadPrivacyChoices(userId, { retry: true }))) return true;
    // Chosen on another device (or before a reinstall): remember it here.
    await rememberPrivacyStepOffered(userId);
    return false;
  } catch (error) {
    console.warn("Could not check privacy choices", error?.code ?? error?.message ?? error);
    return false;
  }
}

// Called from "Create account" before the account's setup is recorded, so the
// optional setup steps follow sign-up. "Continue with Apple/Google" in create
// mode can sign in an account that already exists; one that already finished
// setup is a returning member and isn't marked.
export async function markNewAccountSetupPending(userId) {
  if (!userId) return;
  let alreadySetUp = false;
  try {
    alreadySetUp = await hasCompletedAccountSetup(userId);
  } catch {
    // Unknown: offering two optional steps is better than skipping them.
  }
  if (alreadySetUp) return;
  await AsyncStorage.setItem(
    accountScopedKey(ONBOARDING_NEW_ACCOUNT_SETUP_KEY_PREFIX, userId),
    "pending"
  );
}

export async function isNewAccountSetupPending(userId) {
  if (!userId) return false;
  return (
    (await AsyncStorage.getItem(
      accountScopedKey(ONBOARDING_NEW_ACCOUNT_SETUP_KEY_PREFIX, userId)
    )) === "pending"
  );
}

// Every per-account onboarding marker, for removal when the account is
// deleted.
export function getAccountOnboardingStorageKeys(userId) {
  if (typeof userId !== "string" || !userId.trim()) return [];
  return [
    ONBOARDING_PRIVACY_OFFERED_KEY_PREFIX,
    ONBOARDING_APPLE_HEALTH_OFFERED_KEY_PREFIX,
    ONBOARDING_NOTIFICATIONS_OFFERED_KEY_PREFIX,
    ONBOARDING_NEW_ACCOUNT_SETUP_KEY_PREFIX,
    ONBOARDING_APPLE_HEALTH_CONNECT_REQUESTED_STORAGE_KEY,
    ONBOARDING_PROFILE_DRAFT_KEY_PREFIX,
  ].map((prefix) => accountScopedKey(prefix, userId.trim()));
}

export function getOnboardingProfileDraftStorageKey(userId) {
  return typeof userId === "string" && userId.trim()
    ? accountScopedKey(ONBOARDING_PROFILE_DRAFT_KEY_PREFIX, userId.trim())
    : null;
}

export async function loadOnboardingProfileDraft(userId) {
  const key = getOnboardingProfileDraftStorageKey(userId);
  return key ? parseStoredJson(await AsyncStorage.getItem(key)) : null;
}

export async function saveOnboardingProfileDraft(userId, draft) {
  const key = getOnboardingProfileDraftStorageKey(userId);
  if (key) await AsyncStorage.setItem(key, JSON.stringify(draft));
}

export async function clearOnboardingProfileDraft(userId) {
  const key = getOnboardingProfileDraftStorageKey(userId);
  if (key) await AsyncStorage.removeItem(key);
}

async function finishNewAccountSetup(userId) {
  if (!userId) return;
  await AsyncStorage.removeItem(
    accountScopedKey(ONBOARDING_NEW_ACCOUNT_SETUP_KEY_PREFIX, userId)
  );
}

export function normalizeProfileAge(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,3}$/.test(text)) return null;
  const age = Number(text);
  return age >= MIN_PROFILE_AGE && age <= MAX_PROFILE_AGE ? age : null;
}

// Which required profile fields a signed-in account is missing.
export function getMissingProfileFields({ profile, publicProfile }) {
  const missing = [];
  if (!(typeof profile?.name === "string" && profile.name.trim())) missing.push("name");
  if (!Number.isInteger(profile?.age) || profile.age < MIN_PROFILE_AGE) missing.push("age");
  if (!(typeof publicProfile?.username === "string" && publicProfile.username.trim())) {
    missing.push("username");
  }
  return missing;
}

// Signed out: the short introduction, then the Premium offer (dismissible;
// purchasing is optional), then create an account. A device that has had an
// account goes to log in instead. Former questionnaire completion counts as
// having seen the introduction.
export function resolveLoggedOutOnboardingGateState({
  signupCompleted = false,
  hasCompletedIntro = false,
  hasCompletedQuestionnaire = false,
  hasSeenPaywall = false,
}) {
  if (signupCompleted) return ONBOARDING_GATE_STATES.NEEDS_LOGIN;
  if (hasCompletedIntro || hasCompletedQuestionnaire) {
    return hasSeenPaywall
      ? ONBOARDING_GATE_STATES.NEEDS_SIGNUP
      : ONBOARDING_GATE_STATES.NEEDS_PAYWALL;
  }
  return ONBOARDING_GATE_STATES.NEEDS_INTRO;
}

// The first-run onboarding screens a signed-out device may stay on: the slides
// (no step) and the Premium offer before Create account. A device that has had
// an account (NEEDS_LOGIN) starts at log in, but "Create account" there needs
// the introduction first when this device hasn't completed it. The root gate
// must let it through, or the member bounces back to log in and can never
// create an account. app/login.jsx and app/_layout.jsx both rely on this.
export function isSignedOutOnboardingRouteAllowed({
  gateState,
  stepParam,
  originParam,
}) {
  const isIntro = !stepParam;
  const isOffer = stepParam === "paywall" && originParam === "onboarding";

  if (gateState === ONBOARDING_GATE_STATES.NEEDS_INTRO) return isIntro;
  if (gateState === ONBOARDING_GATE_STATES.NEEDS_PAYWALL) return isOffer;
  if (gateState === ONBOARDING_GATE_STATES.NEEDS_LOGIN) return isIntro || isOffer;
  return false;
}

// Signed in with a finished account: first the optional privacy choices, for
// any account that hasn't made them (right after "Create account", and once
// for existing accounts), then any missing profile fields. An account created
// on this device then gets the optional Apple Health (iOS) and reminder
// offers, once each. Returning members who log in skip both. Nothing here
// involves a purchase.
export function resolveSignedInOnboardingGateState({
  needsPrivacyChoices = false,
  missingProfileFields = [],
  isNewAccountSetup = false,
  requiresAppleHealthStep = false,
  hasOfferedAppleHealth = true,
  requiresNotificationsStep = false,
  hasOfferedNotifications = true,
}) {
  if (needsPrivacyChoices) return ONBOARDING_GATE_STATES.NEEDS_PRIVACY;
  if (missingProfileFields.length > 0) return ONBOARDING_GATE_STATES.NEEDS_PROFILE;
  if (!isNewAccountSetup) return ONBOARDING_GATE_STATES.COMPLETE;
  if (requiresAppleHealthStep && !hasOfferedAppleHealth) {
    return ONBOARDING_GATE_STATES.NEEDS_APPLE_HEALTH;
  }
  if (requiresNotificationsStep && !hasOfferedNotifications) {
    return ONBOARDING_GATE_STATES.NEEDS_NOTIFICATIONS;
  }
  return ONBOARDING_GATE_STATES.COMPLETE;
}

export async function loadOwnProfileRequirements(userId) {
  const [profileResult, publicProfileResult] = await Promise.all([
    supabase.from("profiles").select("name, age").eq("id", userId).maybeSingle(),
    supabase
      .from("public_profiles")
      .select("username")
      .eq("user_id", userId)
      .maybeSingle(),
  ]);
  if (profileResult.error) throw profileResult.error;
  if (publicProfileResult.error) throw publicProfileResult.error;
  return {
    profile: profileResult.data ?? null,
    publicProfile: publicProfileResult.data ?? null,
  };
}

async function hasCompletedAccountSetup(userId) {
  if (typeof userId !== "string" || !userId.trim()) {
    return false;
  }

  const { data, error } = await supabase
    .from(ACCOUNT_SETUP_COMPLETIONS_TABLE)
    .select("user_id, completed_at")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return Boolean(
    typeof data?.completed_at === "string" && data.completed_at.trim()
  );
}

export async function getOnboardingGateState({
  requiresAppleHealthStep = true,
  requiresNotificationsStep = false,
} = {}) {
  const { data } = await supabase.auth.getSession();
  const session = data?.session ?? null;
  const loggedIn = hasNonAnonymousSession(session);

  if (loggedIn) {
    const userId = session?.user?.id;
    const hasCompletedAccountMarker = await hasCompletedAccountSetup(userId);

    if (
      canEnterAuthenticatedApp({
        session,
        hasCompletedAccountSetup: hasCompletedAccountMarker,
      })
    ) {
      await AsyncStorage.setItem(SIGNUP_COMPLETED_STORAGE_KEY, "true");

      // If the profile can't be checked (e.g. offline), the member isn't
      // locked out: the app opens and the next launch asks again.
      let missingProfileFields = [];
      try {
        missingProfileFields = getMissingProfileFields(
          await loadOwnProfileRequirements(userId)
        );
      } catch (error) {
        console.warn("Could not check profile completeness", error?.code ?? error);
      }

      const [isNewAccountSetup, hasOfferedAppleHealth, hasOfferedNotifications, needsPrivacyChoices] =
        await Promise.all([
          isNewAccountSetupPending(userId),
          hasOfferedOnboardingAppleHealth(userId),
          hasOfferedOnboardingNotifications(userId),
          needsOnboardingPrivacyChoices(userId),
        ]);
      const state = resolveSignedInOnboardingGateState({
        needsPrivacyChoices,
        missingProfileFields,
        isNewAccountSetup,
        requiresAppleHealthStep,
        hasOfferedAppleHealth,
        requiresNotificationsStep,
        hasOfferedNotifications,
      });
      if (state === ONBOARDING_GATE_STATES.COMPLETE && isNewAccountSetup) {
        await finishNewAccountSetup(userId);
      }
      return state;
    }
  }

  const [signupCompleted, answers, introCompleted, paywallSeen] =
    await Promise.all([
      AsyncStorage.getItem(SIGNUP_COMPLETED_STORAGE_KEY),
      getQuestionnaireAnswers(),
      hasCompletedOnboardingIntro(),
      hasCompletedOnboardingPremium(),
    ]);

  return resolveLoggedOutOnboardingGateState({
    signupCompleted: signupCompleted === "true",
    hasCompletedIntro: introCompleted,
    hasCompletedQuestionnaire: Boolean(answers?.completedAt),
    hasSeenPaywall: paywallSeen,
  });
}

export async function hasCompletedOnboarding(options = {}) {
  return (await getOnboardingGateState(options)) === "complete";
}

export function parseNumericField(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) return numeric;

  const match = trimmed.match(/[-+]?\d*\.?\d+/);
  if (!match) return null;
  const fromMatch = Number(match[0]);
  return Number.isFinite(fromMatch) ? fromMatch : null;
}

export function parseHeightCm(rawHeight) {
  const text = String(rawHeight || "").trim().toLowerCase();
  if (!text) return null;

  const feetInchesMatch = text.match(
    /(\d+(?:\.\d+)?)\s*(?:ft|')\s*(\d+(?:\.\d+)?)?\s*(?:in|\"|$)?/
  );
  if (feetInchesMatch) {
    const feet = Number(feetInchesMatch[1]);
    const inches = Number(feetInchesMatch[2] ?? 0);
    if (Number.isFinite(feet) && Number.isFinite(inches)) {
      return Number((feet * 30.48 + inches * 2.54).toFixed(1));
    }
  }

  const inchesOnlyMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:in|inch|inches)\b/);
  if (inchesOnlyMatch) {
    const inches = Number(inchesOnlyMatch[1]);
    if (Number.isFinite(inches)) {
      return Number((inches * 2.54).toFixed(1));
    }
  }

  const numeric = parseNumericField(text);
  if (!Number.isFinite(numeric)) return null;

  if (text.includes("ft")) {
    return Number((numeric * 30.48).toFixed(1));
  }
  if (text.includes("in")) {
    return Number((numeric * 2.54).toFixed(1));
  }

  // Treat plain numeric input as centimeters.
  return Number(numeric.toFixed(1));
}

export function parseWeightKg(rawWeight) {
  const text = String(rawWeight || "").trim().toLowerCase();
  if (!text) return null;

  const numeric = parseNumericField(text);
  if (!Number.isFinite(numeric)) return null;

  if (/\b(lb|lbs|pound|pounds)\b/.test(text)) {
    return Number((numeric * 0.45359237).toFixed(1));
  }

  return Number(numeric.toFixed(1));
}
