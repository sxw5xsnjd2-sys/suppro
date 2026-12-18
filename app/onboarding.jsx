import { useEffect } from "react";
import { BackHandler } from "react-native";
import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { IS_APPLE_HEALTH_SUPPORTED_PLATFORM } from "@/features/health/platform";
import { IS_SUPPLEMENT_REMINDERS_SUPPORTED } from "@/features/reminders/supplementReminders";
import QuestionnaireScreen from "@src/features/onboarding/QuestionnaireScreen";

// Short onboarding steps (see getOnboardingGateState in src/lib/onboarding.js):
//   (no step)      the slides explaining SUPPRO and the educational notice
//   paywall        origin=onboarding: the Premium offer before Create account.
//                  Purchasing is optional; closing it continues to sign-up.
//   privacy        "Your privacy, your choice": the optional privacy choices,
//                  right after Create account (and once for existing accounts
//                  that haven't made them). Every choice starts off.
//   profile        name, age, username and an optional photo (signed in)
//   apple-health   optional Apple Health connection (iOS, new accounts)
//   notifications  optional reminders (iOS and Android, new accounts)
// step=paywall&origin=app is the in-app paywall fallback for builds without
// the native paywall UI; closing it returns to the screen underneath. Former
// steps (rating, referral source, book offer and account) are retired: links
// to them go to the root, where the gate sends the member to whichever step
// applies.

function OnboardingPaywallStep() {
  const OnboardingPaywallScreen =
    require("@src/features/onboarding/OnboardingPaywallScreen").default;

  return <OnboardingPaywallScreen />;
}

function OnboardingNotificationsStep() {
  const OnboardingNotificationsScreen =
    require("@src/features/onboarding/OnboardingNotificationsScreen").default;

  return <OnboardingNotificationsScreen />;
}

function OnboardingPrivacyStep() {
  const OnboardingPrivacyScreen =
    require("@src/features/onboarding/OnboardingPrivacyScreen").default;

  return <OnboardingPrivacyScreen />;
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
  // The long questionnaire is retired. An old link or saved route to it goes
  // to the root, where the gate sends the member to wherever they should be.
  const isRetiredQuestionnaire =
    modeParam === "retake" || stepParam === "building";
  const locksHardwareBack =
    !isRetiredQuestionnaire &&
    (stepParam === "privacy" ||
      stepParam === "profile" ||
      stepParam === "apple-health" ||
      stepParam === "notifications" ||
      (stepParam === "paywall" && originParam === "onboarding"));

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
      options={{ headerShown: false, gestureEnabled: false }}
    />
  );

  if (isRetiredQuestionnaire) {
    return (
      <>
        {screenOptions}
        <Redirect href="/" />
      </>
    );
  }

  if (
    stepParam === "paywall" &&
    (originParam === "app" || originParam === "onboarding")
  ) {
    return (
      <>
        {screenOptions}
        <OnboardingPaywallStep />
      </>
    );
  }

  if (stepParam === "privacy") {
    return (
      <>
        {screenOptions}
        <OnboardingPrivacyStep />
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

  if (stepParam === "notifications" && IS_SUPPLEMENT_REMINDERS_SUPPORTED) {
    return (
      <>
        {screenOptions}
        <OnboardingNotificationsStep />
      </>
    );
  }

  if (stepParam) {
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
