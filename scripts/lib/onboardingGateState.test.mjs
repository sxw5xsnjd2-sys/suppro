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
  // The account's privacy choices on the server: every choice recorded by
  // default, so only the privacy tests see the privacy step.
  privacyChoices = { recorded: { chat: false, summary: false, photo: false, measurement: false }, measurementAvailable: true },
  privacyError = null,
  privacyReads = [],
  privacyVersion = 1,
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
    .replace(/import \{[^}]*\} from "@\/features\/privacy\/privacyChoices";\n/, "")
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ")
    .replace(/export async function /g, "async function ");

  const factory = new Function(
    "AsyncStorage",
    "supabase",
    "canEnterAuthenticatedApp",
    "hasNonAnonymousSession",
    "loadPrivacyChoices",
    "hasRecordedEveryChoice",
    "PRIVACY_CHOICES_VERSION",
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
  isSignedOutOnboardingRouteAllowed,
  markNewAccountSetupPending,
  markOnboardingAppleHealthOffered,
  markOnboardingIntroComplete,
  markOnboardingNotificationsOffered,
  markOnboardingPremiumComplete,
  markOnboardingPrivacyOffered,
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
    (candidate) => Boolean(candidate?.user && candidate.user.is_anonymous !== true),
    async (userId) => {
      assert.equal(userId, session?.user?.id, "privacy choices are read for the signed-in account");
      privacyReads.push(userId);
      if (privacyError) throw privacyError;
      return privacyChoices;
    },
    // Same rule as features/privacy/privacyChoices.js (tested there).
    ({ recorded, measurementAvailable }) =>
      ["chat", "summary", "photo", "measurement"].every((key) =>
        (key === "measurement" && !measurementAvailable) || typeof recorded[key] === "boolean"),
    privacyVersion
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

// Signing out keeps "has had an account" but clears "has seen the introduction".
// Create account on the login screen then asks for the introduction, and the
// root gate used to send the member straight back to log in, forever.
test("after signing out, Create account reaches the slides, the offer and the form without bouncing to log in", async () => {
  const { getSignOutCleanupStorageKeys } = await import("../../src/lib/localDataCleanup.js");
  const asyncStorage = createAsyncStorage();
  const onboarding = loadOnboardingModule({ asyncStorage });
  const INTRO = onboarding.ONBOARDING_INTRO_COMPLETED_STORAGE_KEY;
  const SIGNUP = onboarding.SIGNUP_COMPLETED_STORAGE_KEY;
  await asyncStorage.setItem(SIGNUP, "true");
  await onboarding.markOnboardingIntroComplete();
  for (const key of getSignOutCleanupStorageKeys({
    storageKeys: [...asyncStorage.data.keys()],
    onboardingStorageKeys: [INTRO, SIGNUP],
    accountScopedUserId: USER_ID,
    excludeStorageKeys: [SIGNUP],
  })) await asyncStorage.removeItem(key);
  assert.equal(await asyncStorage.getItem(INTRO), null, "sign-out clears the introduction");
  assert.equal(await asyncStorage.getItem(SIGNUP), "true", "sign-out keeps the log-in gate");

  const stays = async (href) => {
    const params = new URL(href, "https://app.test").searchParams;
    return onboarding.isSignedOutOnboardingRouteAllowed({
      gateState: await onboarding.getOnboardingGateState(),
      stepParam: params.get("step") ?? undefined,
      originParam: params.get("origin") ?? undefined,
    });
  };
  const hrefIn = (file, pattern) => source(file).match(pattern)?.[1];

  // Where the login screen, then the slides, really send the member.
  const slides = hrefIn("app/login.jsx", /redirectToOnboarding = \(\) => \{\s*router\.replace\("([^"]+)"\)/u);
  const offer = hrefIn("src/features/onboarding/QuestionnaireScreen.jsx", /ONBOARDING_PAYWALL_HREF =\s*"([^"]+)"/u);
  assert.ok(slides && offer);
  assert.equal(await onboarding.getOnboardingGateState(), "needs_login");
  assert.equal(await stays(slides), true, "the slides");
  await onboarding.markOnboardingIntroComplete();
  assert.equal(await stays(offer), true, "the Premium offer");
  await onboarding.markOnboardingPremiumComplete();
  assert.equal(await stays(offer), true, "the offer while it closes");
});

test("signed-out devices can't open account setup steps or skip ahead in first-run onboarding", () => {
  const { isSignedOutOnboardingRouteAllowed: allowed } = loadOnboardingModule({ asyncStorage: createAsyncStorage() });
  for (const gateState of ["needs_intro", "needs_paywall", "needs_signup", "needs_login"]) {
    for (const stepParam of ["privacy", "profile", "apple-health", "notifications", "rating", "referral-source"]) {
      assert.equal(allowed({ gateState, stepParam }), false, `${gateState} ${stepParam}`);
    }
    assert.equal(allowed({ gateState, stepParam: "paywall", originParam: "app" }), false);
  }
  assert.equal(allowed({ gateState: "needs_intro", stepParam: "paywall", originParam: "onboarding" }), false);
  assert.equal(allowed({ gateState: "needs_paywall" }), false);
  for (const gateState of ["needs_privacy", "needs_profile", "complete", null]) assert.equal(allowed({ gateState }), false);
});

test("the root gate decides signed-out onboarding screens with the shared rule", () => {
  const layout = source("app/_layout.jsx");
  assert.match(
    layout,
    /isOnboardingRoute &&\s*!isRetakeOnboarding &&\s*isSignedOutOnboardingRouteAllowed\(\{\s*gateState: effectiveGateState,\s*stepParam,\s*originParam,/u
  );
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
    `suppro.onboarding.privacyChoicesOffered.v1:account:${USER_ID}`,
    `suppro.onboarding.appleHealthOffered.v2:account:${USER_ID}`,
    `suppro.onboarding.notificationsOffered.v1:account:${USER_ID}`,
    NEW_ACCOUNT_SETUP_KEY,
    `suppro.onboarding.appleHealthConnectRequested.v1:account:${USER_ID}`,
    `suppro.onboarding.profileDraft.v1:account:${USER_ID}`,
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

// What the profile screens do is tested in onboardingProfile.test.mjs.
test("the profile step asks nothing about health and offers no purchase", () => {
  const code = [
    "src/features/onboarding/OnboardingProfileScreen.jsx",
    "src/features/onboarding/profile/ProfileStepViews.jsx",
    "src/features/onboarding/profile/AgeWheel.jsx",
    "src/features/onboarding/profile/profileSteps.js",
  ]
    .flatMap((file) => source(file).split("\n"))
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  assert.doesNotMatch(code, /medication|pregnan|presentPremiumPaywall|purchase/iu);
});

test("root layout clears the sign-in overlay when sign-in lands on the profile step", () => {
  const layout = source("app/_layout.jsx");
  assert.match(layout, /SIGNED_IN_SETUP_GATE_STATES\.has\(effectiveGateState\) &&\s*isOnRequiredGateRoute/u);
  assert.match(layout, /const shouldShowGateOverlay = activeNavigationHandoff\?\.blocking === true;/u);
});

/* ---------- Privacy choices ---------- */
const NO_CHOICES = { recorded: { chat: null, summary: null, photo: null, measurement: null }, measurementAvailable: true };

test("right after Create account, the privacy step comes first, before the profile details", async () => {
  const asyncStorage = createAsyncStorage();
  const onboarding = loadOnboardingModule({
    asyncStorage, session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT,
    profile: null, publicProfile: null, privacyChoices: NO_CHOICES,
  });
  await onboarding.markNewAccountSetupPending(USER_ID);
  assert.equal(await onboarding.getOnboardingGateState({ requiresAppleHealthStep: true, requiresNotificationsStep: true }), "needs_privacy");
  await onboarding.markOnboardingPrivacyOffered(USER_ID);
  assert.equal(await onboarding.getOnboardingGateState({ requiresAppleHealthStep: true, requiresNotificationsStep: true }), "needs_profile");
});

test("an existing account without recorded choices sees the step once; with every choice recorded, never", async () => {
  const asyncStorage = createAsyncStorage();
  const onboarding = loadOnboardingModule({ asyncStorage, session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT, privacyChoices: NO_CHOICES });
  assert.equal(await onboarding.getOnboardingGateState(), "needs_privacy");
  await onboarding.markOnboardingPrivacyOffered(USER_ID);
  assert.equal(await onboarding.getOnboardingGateState(), "complete");

  const decided = loadOnboardingModule({ asyncStorage: createAsyncStorage(), session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT });
  assert.equal(await decided.getOnboardingGateState(), "complete", "a reinstall never asks again once choices are saved");

  const partly = loadOnboardingModule({
    asyncStorage: createAsyncStorage(), session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT,
    privacyChoices: { recorded: { chat: true, summary: null, photo: false, measurement: null }, measurementAvailable: true },
  });
  assert.equal(await partly.getOnboardingGateState(), "needs_privacy", "a member with some choices missing is asked once");
});

test("the privacy step is per account: another account on the device is still asked", async () => {
  const asyncStorage = createAsyncStorage();
  const first = loadOnboardingModule({ asyncStorage, session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT, privacyChoices: NO_CHOICES });
  await first.markOnboardingPrivacyOffered(USER_ID);
  const other = { user: { id: "user-2", is_anonymous: false } };
  const second = loadOnboardingModule({
    asyncStorage, session: other, accountSetupCompletion: { user_id: "user-2", completed_at: "2026-11-01T00:00:00.000Z" },
    privacyChoices: NO_CHOICES,
  });
  assert.equal(await second.getOnboardingGateState(), "needs_privacy");
});

test("privacy choices that can't be read (offline) never lock the member out; the measurement table is optional", async () => {
  const offline = loadOnboardingModule({
    asyncStorage: createAsyncStorage(), session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT,
    privacyError: new Error("offline"),
  });
  assert.equal(await offline.getOnboardingGateState(), "complete");
  const withoutMeasurement = loadOnboardingModule({
    asyncStorage: createAsyncStorage(), session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT,
    privacyChoices: { recorded: { chat: false, summary: false, photo: false, measurement: null }, measurementAvailable: false },
  });
  assert.equal(await withoutMeasurement.getOnboardingGateState(), "complete");
});

test("signed-out devices never reach the privacy step", async () => {
  const onboarding = loadOnboardingModule({ asyncStorage: createAsyncStorage(), privacyChoices: NO_CHOICES });
  assert.equal(await onboarding.getOnboardingGateState(), "needs_intro");
});

/* ---------- Privacy choices follow the account across devices ---------- */
const privacyMarker = (storage) =>
  storage.data.get(`suppro.onboarding.privacyChoicesOffered.v1:account:${USER_ID}`) ?? undefined;
const ALL_DECLINED = { recorded: { chat: false, summary: false, photo: false, measurement: false }, measurementAvailable: true };
const SAVED_SOME = { recorded: { chat: true, summary: false, photo: true, measurement: false }, measurementAvailable: true };

test("choices saved or declined on one device are never asked for again on another or after a reinstall", async () => {
  for (const privacyChoices of [ALL_DECLINED, SAVED_SOME]) {
    const reads = [];
    const newDevice = loadOnboardingModule({
      asyncStorage: createAsyncStorage(), session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT,
      privacyChoices, privacyReads: reads,
    });
    assert.equal(await newDevice.getOnboardingGateState(), "complete");
    // Remembered on this device after one server read.
    assert.equal(await newDevice.getOnboardingGateState(), "complete");
    assert.equal(reads.length, 1);
  }
  // Even a brand-new account flow on a second device skips straight past it.
  const second = loadOnboardingModule({
    asyncStorage: createAsyncStorage(), session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT,
    profile: null, publicProfile: null, privacyChoices: ALL_DECLINED,
  });
  await second.markNewAccountSetupPending(USER_ID);
  assert.equal(await second.getOnboardingGateState({ requiresAppleHealthStep: true }), "needs_profile");
});

test("offline or partly saved choices never count as decided, so the step comes back when it can be answered", async () => {
  const asyncStorage = createAsyncStorage();
  const offline = loadOnboardingModule({
    asyncStorage, session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT, privacyError: new Error("offline"),
  });
  assert.equal(await offline.getOnboardingGateState(), "complete", "offline never blocks the app");
  assert.equal(privacyMarker(asyncStorage), undefined, "nothing is remembered from a failed read");
  const online = loadOnboardingModule({
    asyncStorage, session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT,
    privacyChoices: { recorded: { chat: false, summary: false, photo: null, measurement: null }, measurementAvailable: true },
  });
  assert.equal(await online.getOnboardingGateState(), "needs_privacy");
});

test("new privacy wording asks every member again, even on a device that was already asked", async () => {
  const asyncStorage = createAsyncStorage();
  const v1 = loadOnboardingModule({ asyncStorage, session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT });
  assert.equal(await v1.getOnboardingGateState(), "complete");
  assert.equal(privacyMarker(asyncStorage), "1", "the marker records the wording version");
  const v2 = loadOnboardingModule({
    asyncStorage, session: REAL_SESSION, accountSetupCompletion: COMPLETED_ACCOUNT, privacyVersion: 2,
    // Choices recorded under version 1 don't count for version 2.
    privacyChoices: { recorded: { chat: null, summary: null, photo: null, measurement: null }, measurementAvailable: true },
  });
  assert.equal(await v2.getOnboardingGateState(), "needs_privacy");
});

