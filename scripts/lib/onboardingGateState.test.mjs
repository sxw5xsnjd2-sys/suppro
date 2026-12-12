import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function createAsyncStorage(initialEntries = {}) {
  const data = new Map(Object.entries(initialEntries));

  return {
    data,
    async getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    async setItem(key, value) {
      data.set(key, value);
    },
    async removeItem(key) {
      data.delete(key);
    },
  };
}

const USER_ID = "user-1";
const REAL_SESSION = { user: { id: USER_ID, is_anonymous: false } };
const COMPLETE_PROFILE = { name: "Sam", age: 34 };
const COMPLETE_PUBLIC_PROFILE = { username: "sam_takes_zinc" };

function loadOnboardingModule({
  asyncStorage,
  session = null,
  accountSetupCompletion = null,
  profile = COMPLETE_PROFILE,
  publicProfile = COMPLETE_PUBLIC_PROFILE,
  profileError = null,
}) {
  const source = readFileSync(
    new URL("../../src/lib/onboarding.js", import.meta.url),
    "utf8"
  );

  const transformed = source
    .replace(
      /import AsyncStorage from "@react-native-async-storage\/async-storage";\n/,
      ""
    )
    .replace(/import \{ supabase \} from "\.\/supabase";\n/, "")
    .replace(
      /import \{ canEnterAuthenticatedApp, hasNonAnonymousSession \} from "\.\/authState";\n/,
      ""
    )
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ")
    .replace(/export async function /g, "async function ");

  const factory = new Function(
    "AsyncStorage",
    "supabase",
    "canEnterAuthenticatedApp",
    "hasNonAnonymousSession",
    `${transformed}
return {
  ONBOARDING_APPLE_HEALTH_COMPLETED_STORAGE_KEY,
  ONBOARDING_GATE_STATES,
  ONBOARDING_INTRO_COMPLETED_STORAGE_KEY,
  QUESTIONNAIRE_STORAGE_KEY,
  SIGNUP_COMPLETED_STORAGE_KEY,
  getAccountOnboardingStorageKeys,
  getMissingProfileFields,
  getOnboardingGateState,
  markNewAccountSetupPending,
  markOnboardingAppleHealthOffered,
  markOnboardingIntroComplete,
  markOnboardingNotificationsOffered,
  markOnboardingPremiumComplete,
  normalizeProfileAge,
  resolveLoggedOutOnboardingGateState,
  resolveSignedInOnboardingGateState,
};`
  );

  const rowsByTable = {
    account_setup_completions: { data: accountSetupCompletion, error: null },
    profiles: { data: profile, error: profileError },
    public_profiles: { data: publicProfile, error: null },
  };

  return factory(
    asyncStorage,
    {
      auth: {
        async getSession() {
          return { data: { session } };
        },
      },
      from(table) {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    return rowsByTable[table] ?? { data: null, error: null };
                  },
                };
              },
            };
          },
        };
      },
    },
    ({ session: candidateSession, hasCompletedAccountSetup }) =>
      Boolean(
        candidateSession?.user &&
          candidateSession.user.is_anonymous !== true &&
          hasCompletedAccountSetup === true
      ),
    (candidate) => Boolean(candidate?.user && candidate.user.is_anonymous !== true)
  );
}

const COMPLETED_ACCOUNT = { user_id: USER_ID, completed_at: "2026-11-01T00:00:00.000Z" };

/* ---------- Signed out ---------- */
test("a fresh install starts with the short introduction", async () => {
  const onboarding = loadOnboardingModule({ asyncStorage: createAsyncStorage() });
  assert.equal(await onboarding.getOnboardingGateState(), "needs_intro");
});

test("after the introduction comes the optional Premium offer, then creating an account", async () => {
  const asyncStorage = createAsyncStorage();
  const onboarding = loadOnboardingModule({ asyncStorage });
  await onboarding.markOnboardingIntroComplete();

  const stored = JSON.parse(asyncStorage.data.get(onboarding.ONBOARDING_INTRO_COMPLETED_STORAGE_KEY));
  assert.equal(stored.educationalNoticeAccepted, true);
  assert.equal(stored.version, 2);
  assert.equal(await onboarding.getOnboardingGateState(), "needs_paywall");

  // Closing the paywall (or buying) records it as seen; sign-up is next.
  await onboarding.markOnboardingPremiumComplete();
  assert.equal(await onboarding.getOnboardingGateState(), "needs_signup");
});

test("a device part-way through the former questionnaire flow sees the offer, then sign-up", async () => {
  const asyncStorage = createAsyncStorage({
    "suppro.onboarding.questionnaire.v1": JSON.stringify({ completedAt: "2026-10-01T00:00:00.000Z" }),
  });
  const onboarding = loadOnboardingModule({ asyncStorage });
  assert.equal(await onboarding.getOnboardingGateState(), "needs_paywall");
});

test("returning signed-out devices go to log in, never back through the introduction", async () => {
  const asyncStorage = createAsyncStorage({ "suppro.onboarding.signupCompleted.v1": "true" });
  const onboarding = loadOnboardingModule({ asyncStorage });
  assert.equal(await onboarding.getOnboardingGateState(), "needs_login");
});

test("anonymous and unfinished sessions stay outside the app", async () => {
  for (const [session, accountSetupCompletion] of [
    [{ user: { id: USER_ID, is_anonymous: true } }, COMPLETED_ACCOUNT],
    [REAL_SESSION, null],
  ]) {
    const onboarding = loadOnboardingModule({
      asyncStorage: createAsyncStorage(),
      session,
      accountSetupCompletion,
    });
    assert.notEqual(await onboarding.getOnboardingGateState(), "complete");
  }
});

/* ---------- Signed in ---------- */
test("a new account is asked only for the missing profile details", async () => {
  const onboarding = loadOnboardingModule({
    asyncStorage: createAsyncStorage(),
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
    profile: { name: "Sam", age: null },
    publicProfile: null,
  });
  assert.equal(await onboarding.getOnboardingGateState(), "needs_profile");
  assert.deepEqual(
    onboarding.getMissingProfileFields({ profile: { name: "Sam", age: null }, publicProfile: null }),
    ["age", "username"]
  );
});

test("an existing member who only lacks a username is asked for just that", () => {
  const onboarding = loadOnboardingModule({ asyncStorage: createAsyncStorage() });
  assert.deepEqual(
    onboarding.getMissingProfileFields({ profile: COMPLETE_PROFILE, publicProfile: null }),
    ["username"]
  );
});

const NEW_ACCOUNT_SETUP_KEY = `suppro.onboarding.newAccountSetup.v1:account:${USER_ID}`;
const IOS_STEPS = { requiresAppleHealthStep: true, requiresNotificationsStep: true };

test("a new iOS account is offered Apple Health, then reminders, once each, then the free app", async () => {
  const asyncStorage = createAsyncStorage({ [NEW_ACCOUNT_SETUP_KEY]: "pending" });
  const onboarding = loadOnboardingModule({
    asyncStorage,
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
  });
  assert.equal(await onboarding.getOnboardingGateState(IOS_STEPS), "needs_apple_health");
  await onboarding.markOnboardingAppleHealthOffered(USER_ID);
  assert.equal(await onboarding.getOnboardingGateState(IOS_STEPS), "needs_notifications");
  await onboarding.markOnboardingNotificationsOffered(USER_ID);
  assert.equal(await onboarding.getOnboardingGateState(IOS_STEPS), "complete");
  // Setup is finished: nothing is left pending for this account.
  assert.equal(asyncStorage.data.has(NEW_ACCOUNT_SETUP_KEY), false);
  assert.equal(await onboarding.getOnboardingGateState(IOS_STEPS), "complete");
});

test("Android never shows the Apple Health step but still offers reminders", async () => {
  const onboarding = loadOnboardingModule({
    asyncStorage: createAsyncStorage({ [NEW_ACCOUNT_SETUP_KEY]: "pending" }),
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
  });
  assert.equal(
    await onboarding.getOnboardingGateState({
      requiresAppleHealthStep: false,
      requiresNotificationsStep: true,
    }),
    "needs_notifications"
  );
});

test("a deleted account's device-wide Apple Health flag doesn't skip a recreated account's step", async () => {
  // The cause of Apple Health going missing: the old step set a device-wide
  // flag, and the gate treated it as "already offered" for every account.
  const onboarding = loadOnboardingModule({
    asyncStorage: createAsyncStorage({
      "suppro.onboarding.appleHealthCompleted.v1": "true",
      "suppro.onboarding.appleHealthOffered.v2:account:deleted-user": "true",
      "suppro.onboarding.notificationsOffered.v1:account:deleted-user": "true",
      [NEW_ACCOUNT_SETUP_KEY]: "pending",
    }),
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
  });
  assert.equal(await onboarding.getOnboardingGateState(IOS_STEPS), "needs_apple_health");
});

test("returning members who log in never repeat the optional steps", async () => {
  const onboarding = loadOnboardingModule({
    asyncStorage: createAsyncStorage(),
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
  });
  assert.equal(await onboarding.getOnboardingGateState(IOS_STEPS), "complete");
});

test("creating an account marks it for setup, unless it had already finished setup", async () => {
  const fresh = createAsyncStorage();
  await loadOnboardingModule({ asyncStorage: fresh, accountSetupCompletion: null })
    .markNewAccountSetupPending(USER_ID);
  assert.equal(fresh.data.get(NEW_ACCOUNT_SETUP_KEY), "pending");

  // "Continue with Apple" in create mode can sign in an existing account.
  const existing = createAsyncStorage();
  await loadOnboardingModule({ asyncStorage: existing, accountSetupCompletion: COMPLETED_ACCOUNT })
    .markNewAccountSetupPending(USER_ID);
  assert.equal(existing.data.has(NEW_ACCOUNT_SETUP_KEY), false);
});

test("a deleted account's own markers can all be removed", () => {
  const onboarding = loadOnboardingModule({ asyncStorage: createAsyncStorage() });
  assert.deepEqual(onboarding.getAccountOnboardingStorageKeys(USER_ID), [
    `suppro.onboarding.appleHealthOffered.v2:account:${USER_ID}`,
    `suppro.onboarding.notificationsOffered.v1:account:${USER_ID}`,
    NEW_ACCOUNT_SETUP_KEY,
    `suppro.onboarding.appleHealthConnectRequested.v1:account:${USER_ID}`,
  ]);
  assert.deepEqual(onboarding.getAccountOnboardingStorageKeys(""), []);
});

test("a profile that can't be checked doesn't lock the member out", async () => {
  const onboarding = loadOnboardingModule({
    asyncStorage: createAsyncStorage(),
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
    profileError: { code: "network" },
  });
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(
      await onboarding.getOnboardingGateState({ requiresAppleHealthStep: false }),
      "complete"
    );
  } finally {
    console.warn = originalWarn;
  }
});

test("ages follow the adults-only policy and are never guessed", () => {
  const onboarding = loadOnboardingModule({ asyncStorage: createAsyncStorage() });
  assert.equal(onboarding.normalizeProfileAge("34"), 34);
  assert.equal(onboarding.normalizeProfileAge("18"), 18);
  for (const value of ["17", "121", "25-34", "", "3a", null]) {
    assert.equal(onboarding.normalizeProfileAge(value), null, String(value));
  }
});

/* ---------- Screens and routing ---------- */
function source(path) {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

test("first-run onboarding is the slides and notice; the long questionnaire is retake-only", () => {
  const questionnaire = source("src/features/onboarding/QuestionnaireScreen.jsx");
  assert.match(
    questionnaire,
    /const SHORT_INTRO_STEP_KEYS = \[\s*"landing",\s*"insightStacks",\s*"insightSafety",\s*"consent",\s*\];/u
  );
  assert.match(questionnaire, /if \(mode === "first_run"\) return SHORT_INTRO_STEP_KEYS;/u);
  assert.match(questionnaire, /await markOnboardingIntroComplete\(\);/u);
  // The slides lead to the dismissible Premium offer, which leads to sign-up.
  assert.match(questionnaire, /"\/onboarding\?mode=first_run&step=paywall&origin=onboarding"/u);
  assert.match(questionnaire, /router\.replace\(ONBOARDING_PAYWALL_HREF\)/u);
  assert.doesNotMatch(questionnaire, /step=rating|referral-source/u);
});

test("onboarding routes have no rating, referral, book-offer or purchase steps", () => {
  const onboardingRoute = source("app/onboarding.jsx");
  assert.doesNotMatch(onboardingRoute, /OnboardingRatingScreen|OnboardingReferralSourceScreen|OnboardingBookOfferScreen/u);
  assert.match(
    onboardingRoute,
    /stepParam === "paywall" &&\s*\(originParam === "app" \|\| originParam === "onboarding"\)/u
  );
  assert.match(onboardingRoute, /if \(stepParam === "apple-health" && IS_APPLE_HEALTH_SUPPORTED_PLATFORM\)/u);
  assert.match(onboardingRoute, /if \(stepParam === "notifications" && IS_SUPPLEMENT_REMINDERS_SUPPORTED\)/u);
  assert.match(onboardingRoute, /<Redirect href="\/" \/>/u);

  const layout = source("app/_layout.jsx");
  assert.doesNotMatch(layout, /needs_rating|needs_referral_source|needs_questions/u);
  assert.match(layout, /\[ONBOARDING_GATE_STATES\.NEEDS_PROFILE\]:\s*"\/onboarding\?mode=first_run&step=profile"/u);
  assert.match(
    layout,
    /\[ONBOARDING_GATE_STATES\.NEEDS_PAYWALL\]:\s*"\/onboarding\?mode=first_run&step=paywall&origin=onboarding"/u
  );
  assert.match(
    layout,
    /\[ONBOARDING_GATE_STATES\.NEEDS_NOTIFICATIONS\]:\s*"\/onboarding\?mode=first_run&step=notifications"/u
  );

  const login = source("app/login.jsx");
  assert.doesNotMatch(login, /step=paywall|referral-source|hasCompletedOnboardingPremium/u);
});

test("the Apple Health step can be skipped, respects an earlier OS answer and hands over to the gate", () => {
  const appleHealth = source("src/features/onboarding/OnboardingAppleHealthScreen.jsx");
  assert.match(appleHealth, /accessibilityLabel="Not now"/u);
  assert.match(appleHealth, /markOnboardingAppleHealthOffered\(/u);
  assert.match(appleHealth, /getAppleHealthPermissionRequestState\(\)/u);
  assert.match(appleHealth, /syncAppleHealthAfterAuthentication\(\)/u);
  // The gate picks the next step (reminders or home); no device-wide flags.
  assert.doesNotMatch(appleHealth, /router\.replace|markOnboardingAppleHealthComplete/u);
  assert.doesNotMatch(appleHealth, /markOnboardingPremiumComplete|SIGNUP_COMPLETED/u);
});

test("the reminders step is optional and shares the one automatic notification prompt", () => {
  const notifications = source("src/features/onboarding/OnboardingNotificationsScreen.jsx");
  assert.match(notifications, /accessibilityLabel="Not now"/u);
  assert.match(notifications, /requestSupplementReminderPermission\(\)/u);
  assert.match(notifications, /markSupplementReminderPromptHandled\(\)/u);
  assert.match(notifications, /Linking\.openSettings\(\)/u);
  assert.match(notifications, /markOnboardingNotificationsOffered\(/u);
  // The per-account reminder preference isn't changed here.
  assert.doesNotMatch(notifications, /setSupplementRemindersEnabled/u);
});

test("the onboarding paywall can be closed, and closing it continues to Create account", () => {
  const paywall = source("src/features/onboarding/OnboardingPaywallScreen.jsx");
  // SUPPRO draws its own X (dashboard-designed paywalls ignore
  // displayCloseButton), on the paywall and while it loads or fails.
  assert.match(paywall, /displayCloseButton: false/u);
  assert.match(paywall, /accessibilityLabel="Close"/u);
  assert.match(paywall, /<Ionicons name="close"/u);
  assert.equal(
    (paywall.match(/<OnboardingOfferCloseButton\s+onPress=\{\(\) => continueToAccount\(\)\}/gu) ?? []).length,
    2
  );
  // Hidden mid-purchase so a payment can't be abandoned half way.
  assert.match(paywall, /disabled=\{isTransactionInProgress\}/u);
  assert.match(paywall, /onPurchaseStarted=\{\(\) => setIsTransactionInProgress\(true\)\}/u);
  assert.match(paywall, /onDismiss=\{isOnboardingOffer \? \(\) => continueToAccount\(\) : undefined\}/u);
  assert.match(paywall, /Continue without Premium/u);
  assert.match(paywall, /"\/login\?mode=create"/u);
});

test("the profile step saves the profile before claiming a username, and the photo is optional", () => {
  const profile = source("src/features/onboarding/OnboardingProfileScreen.jsx");
  const upsertIndex = profile.indexOf('.from("profiles")');
  const claimIndex = profile.indexOf("createPublicProfile(accountId");
  assert.ok(upsertIndex > 0 && claimIndex > upsertIndex);
  assert.match(profile, /Add a photo \(optional\)/u);
  assert.match(profile, /Your profile picture couldn't be uploaded/u);
  // Health questions and purchases are not part of this step.
  const code = profile
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  assert.doesNotMatch(code, /medication|pregnan|presentPremiumPaywall|purchase/iu);
});

test("root layout clears the sign-in overlay when sign-in lands on the profile step", () => {
  const layout = source("app/_layout.jsx");
  assert.match(layout, /SIGNED_IN_SETUP_GATE_STATES\.has\(effectiveGateState\) &&\s*isOnRequiredGateRoute/u);
  assert.match(layout, /const shouldShowGateOverlay = activeNavigationHandoff\?\.blocking === true;/u);
});
