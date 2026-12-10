import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "./supabase";
import { canEnterAuthenticatedApp, hasNonAnonymousSession } from "./authState";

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
const ACCOUNT_SETUP_COMPLETIONS_TABLE = "account_setup_completions";
// The supported age policy: SUPPRO is for adults (the former questionnaire
// offered 18-24 upwards).
export const MIN_PROFILE_AGE = 18;
export const MAX_PROFILE_AGE = 120;

export const ONBOARDING_GATE_STATES = Object.freeze({
  NEEDS_INTRO: "needs_intro",
  NEEDS_SIGNUP: "needs_signup",
  NEEDS_LOGIN: "needs_login",
  NEEDS_PROFILE: "needs_profile",
  NEEDS_APPLE_HEALTH: "needs_apple_health",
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

export async function hasRequestedOnboardingAppleHealthConnect() {
  return (
    (await AsyncStorage.getItem(
      ONBOARDING_APPLE_HEALTH_CONNECT_REQUESTED_STORAGE_KEY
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

export async function markOnboardingAppleHealthConnectRequested() {
  await AsyncStorage.setItem(
    ONBOARDING_APPLE_HEALTH_CONNECT_REQUESTED_STORAGE_KEY,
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

function appleHealthOfferedKey(userId) {
  return `${ONBOARDING_APPLE_HEALTH_OFFERED_KEY_PREFIX}:account:${userId}`;
}

// Members who went through the old onboarding on this device already had the
// Apple Health step, so they aren't asked again.
export async function hasOfferedOnboardingAppleHealth(userId) {
  if (!userId) return true;
  const [offered, legacyCompleted] = await Promise.all([
    AsyncStorage.getItem(appleHealthOfferedKey(userId)),
    AsyncStorage.getItem(ONBOARDING_APPLE_HEALTH_COMPLETED_STORAGE_KEY),
  ]);
  return offered === "true" || legacyCompleted === "true";
}

export async function markOnboardingAppleHealthOffered(userId) {
  if (userId) {
    await AsyncStorage.setItem(appleHealthOfferedKey(userId), "true");
  }
  notifyOnboardingGateChange();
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

// Signed out: the short introduction, then create an account (or log in on a
// device that has had one). Former questionnaire completion counts as having
// seen the introduction.
export function resolveLoggedOutOnboardingGateState({
  signupCompleted = false,
  hasCompletedIntro = false,
  hasCompletedQuestionnaire = false,
}) {
  if (signupCompleted) return ONBOARDING_GATE_STATES.NEEDS_LOGIN;
  if (hasCompletedIntro || hasCompletedQuestionnaire) {
    return ONBOARDING_GATE_STATES.NEEDS_SIGNUP;
  }
  return ONBOARDING_GATE_STATES.NEEDS_INTRO;
}

// Signed in with a finished account: ask only for missing profile fields, then
// offer Apple Health once on supported devices. Nothing here involves a
// purchase.
export function resolveSignedInOnboardingGateState({
  missingProfileFields = [],
  requiresAppleHealthStep = false,
  hasOfferedAppleHealth = true,
}) {
  if (missingProfileFields.length > 0) return ONBOARDING_GATE_STATES.NEEDS_PROFILE;
  if (requiresAppleHealthStep && !hasOfferedAppleHealth) {
    return ONBOARDING_GATE_STATES.NEEDS_APPLE_HEALTH;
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

      return resolveSignedInOnboardingGateState({
        missingProfileFields,
        requiresAppleHealthStep,
        hasOfferedAppleHealth: await hasOfferedOnboardingAppleHealth(userId),
      });
    }
  }

  const [signupCompleted, answers, introCompleted] = await Promise.all([
    AsyncStorage.getItem(SIGNUP_COMPLETED_STORAGE_KEY),
    getQuestionnaireAnswers(),
    hasCompletedOnboardingIntro(),
  ]);

  return resolveLoggedOutOnboardingGateState({
    signupCompleted: signupCompleted === "true",
    hasCompletedIntro: introCompleted,
    hasCompletedQuestionnaire: Boolean(answers?.completedAt),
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
