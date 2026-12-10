import { useEffect } from "react";
import { BackHandler } from "react-native";
import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { IS_APPLE_HEALTH_SUPPORTED_PLATFORM } from "@/features/health/platform";
import QuestionnaireScreen from "@src/features/onboarding/QuestionnaireScreen";

// Short onboarding steps (see getOnboardingGateState in src/lib/onboarding.js):
//   (no step)      the slides explaining SUPPRO and the educational notice
//   profile        name, age, username and an optional photo (signed in)
//   apple-health   optional Apple Health connection (iOS, signed in)
// step=paywall&origin=app is the in-app paywall fallback for builds without
// the native paywall UI. Former steps (rating, referral source, book offer,
// the purchase step and account) are retired: links to them go to the root,
// where the gate sends the member to whichever step applies.

function OnboardingPaywallStep() {
  const OnboardingPaywallScreen =
    require("@src/features/onboarding/OnboardingPaywallScreen").default;

  return <OnboardingPaywallScreen />;
}

function OnboardingProfileStep() {
  const OnboardingProfileScreen =
    require("@src/features/onboarding/OnboardingProfileScreen").default;

  return <OnboardingProfileScreen />;
}

export default function OnboardingScreen() {
  const params = useLocalSearchParams();
  const modeParam = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const stepParam = Array.isArray(params.step) ? params.step[0] : params.step;
  const originParam = Array.isArray(params.origin)
    ? params.origin[0]
    : params.origin;
  const mode = modeParam === "retake" ? "retake" : "first_run";
  const isStrictFirstRun = mode === "first_run";
  const locksHardwareBack =
    isStrictFirstRun && (stepParam === "profile" || stepParam === "apple-health");

  useEffect(() => {
    if (!locksHardwareBack) return undefined;

    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => true
    );

    return () => {
      subscription.remove();
    };
  }, [locksHardwareBack]);

  const screenOptions = (
    <Stack.Screen
      options={{ headerShown: false, gestureEnabled: !isStrictFirstRun }}
    />
  );

  if (stepParam === "paywall" && originParam === "app") {
    return (
      <>
        {screenOptions}
        <OnboardingPaywallStep />
      </>
    );
  }

  if (stepParam === "profile") {
    return (
      <>
        {screenOptions}
        <OnboardingProfileStep />
      </>
    );
  }

  if (stepParam === "apple-health" && IS_APPLE_HEALTH_SUPPORTED_PLATFORM) {
    const OnboardingAppleHealthScreen =
      require("@src/features/onboarding/OnboardingAppleHealthScreen").default;

    return (
      <>
        {screenOptions}
        <OnboardingAppleHealthScreen />
      </>
    );
  }

  // "building" is the retake questionnaire's own loading step.
  if (stepParam && stepParam !== "building") {
    return (
      <>
        {screenOptions}
        <Redirect href="/" />
      </>
    );
  }

  return (
    <>
      {screenOptions}
      <QuestionnaireScreen standalone />
    </>
  );
}
