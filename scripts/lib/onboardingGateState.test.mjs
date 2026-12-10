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
  getMissingProfileFields,
  getOnboardingGateState,
  markOnboardingAppleHealthOffered,
  markOnboardingIntroComplete,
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

test("after the introduction the next step is creating an account, with no purchase step", async () => {
  const asyncStorage = createAsyncStorage();
  const onboarding = loadOnboardingModule({ asyncStorage });
  await onboarding.markOnboardingIntroComplete();

  const stored = JSON.parse(asyncStorage.data.get(onboarding.ONBOARDING_INTRO_COMPLETED_STORAGE_KEY));
  assert.equal(stored.educationalNoticeAccepted, true);
  assert.equal(stored.version, 2);
  assert.equal(await onboarding.getOnboardingGateState(), "needs_signup");
});

test("a device part-way through the former questionnaire flow goes straight to sign-up", async () => {
  const asyncStorage = createAsyncStorage({
    "suppro.onboarding.questionnaire.v1": JSON.stringify({ completedAt: "2026-10-01T00:00:00.000Z" }),
  });
  const onboarding = loadOnboardingModule({ asyncStorage });
  assert.equal(await onboarding.getOnboardingGateState(), "needs_signup");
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

test("iOS offers Apple Health once per account, then opens the free app", async () => {
  const asyncStorage = createAsyncStorage();
  const onboarding = loadOnboardingModule({
    asyncStorage,
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
  });
  assert.equal(
    await onboarding.getOnboardingGateState({ requiresAppleHealthStep: true }),
    "needs_apple_health"
  );
  await onboarding.markOnboardingAppleHealthOffered(USER_ID);
  assert.equal(
    await onboarding.getOnboardingGateState({ requiresAppleHealthStep: true }),
    "complete"
  );
});

test("Android never shows the Apple Health step", async () => {
  const onboarding = loadOnboardingModule({
    asyncStorage: createAsyncStorage(),
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
  });
  assert.equal(
    await onboarding.getOnboardingGateState({ requiresAppleHealthStep: false }),
    "complete"
  );
});

test("members who already finished the old onboarding on this device aren't asked about Apple Health again", async () => {
  const onboarding = loadOnboardingModule({
    asyncStorage: createAsyncStorage({ "suppro.onboarding.appleHealthCompleted.v1": "true" }),
    session: REAL_SESSION,
    accountSetupCompletion: COMPLETED_ACCOUNT,
  });
  assert.equal(
    await onboarding.getOnboardingGateState({ requiresAppleHealthStep: true }),
    "complete"
  );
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
  assert.doesNotMatch(questionnaire, /step=paywall|step=rating|referral-source/u);
});

test("onboarding routes have no rating, referral, book-offer or purchase steps", () => {
  const onboardingRoute = source("app/onboarding.jsx");
  assert.doesNotMatch(onboardingRoute, /OnboardingRatingScreen|OnboardingReferralSourceScreen|OnboardingBookOfferScreen/u);
  assert.match(onboardingRoute, /if \(stepParam === "paywall" && originParam === "app"\)/u);
  assert.match(onboardingRoute, /if \(stepParam === "apple-health" && IS_APPLE_HEALTH_SUPPORTED_PLATFORM\)/u);
  assert.match(onboardingRoute, /<Redirect href="\/" \/>/u);

  const layout = source("app/_layout.jsx");
  assert.doesNotMatch(layout, /needs_paywall|needs_rating|needs_referral_source|needs_questions/u);
  assert.match(layout, /\[ONBOARDING_GATE_STATES\.NEEDS_PROFILE\]:\s*"\/onboarding\?mode=first_run&step=profile"/u);

  const login = source("app/login.jsx");
  assert.doesNotMatch(login, /step=paywall|referral-source|hasCompletedOnboardingPremium/u);
});

test("the Apple Health step can be skipped and finishes onboarding either way", () => {
  const appleHealth = source("src/features/onboarding/OnboardingAppleHealthScreen.jsx");
  assert.match(appleHealth, /accessibilityLabel="Not now"/u);
  assert.match(appleHealth, /markOnboardingAppleHealthOffered\(/u);
  assert.match(appleHealth, /router\.replace\("\/"\)/u);
  assert.doesNotMatch(appleHealth, /markOnboardingPremiumComplete|SIGNUP_COMPLETED/u);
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
