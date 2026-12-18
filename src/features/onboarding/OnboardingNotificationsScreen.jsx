import React, { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  markSupplementReminderPromptHandled,
  refreshSupplementReminderPermission,
  requestSupplementReminderPermission,
} from "@/features/reminders/supplementReminders";
import { typography } from "@/theme";
import { markOnboardingNotificationsOffered } from "@src/lib/onboarding";
import { supabase } from "@src/lib/supabase";
import {
  OnboardingCTA,
  OnboardingShell,
  QuestionHero,
  onboardingV6,
} from "./v6Primitives";

// "granted" | "ask" | "blocked" (denied, or the OS won't ask again)
export function resolveReminderOfferState(permission) {
  if (permission?.status === "granted") return "granted";
  if (permission?.status === "undetermined" && permission?.canAskAgain !== false) {
    return "ask";
  }
  return "blocked";
}

// Whatever happens here, the home screen's one automatic notification prompt
// is spent, so the member is never asked twice in a row. The gate then opens
// the free home screen.
async function finishNotificationsStep() {
  await markSupplementReminderPromptHandled();
  const { data } = await supabase.auth.getSession();
  await markOnboardingNotificationsOffered(data?.session?.user?.id ?? null);
}

// The optional reminders step after creating an account. Reminders stay on by
// default in SUPPRO (Settings > Reminders); this only decides whether iOS or
// Android may show them. Already allowed: the step is skipped. Denied: the
// member can open the system settings or continue. Nothing here blocks
// onboarding, and the per-account reminder preference isn't changed.
export default function OnboardingNotificationsScreen() {
  const [offerState, setOfferState] = useState("checking");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    refreshSupplementReminderPermission()
      .catch(() => null)
      .then((permission) => {
        if (!active) return;
        const nextState = resolveReminderOfferState(permission);
        if (nextState === "granted") {
          finishNotificationsStep().catch(() => setOfferState("ask"));
          return;
        }
        setOfferState(nextState);
      });
    return () => {
      active = false;
    };
  }, []);

  const run = async (action) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await action();
      await finishNotificationsStep();
    } catch {
      setIsSubmitting(false);
    }
  };

  const handleAllow = () =>
    run(async () => {
      if (offerState === "ask") {
        await requestSupplementReminderPermission();
      } else {
        await Linking.openSettings().catch(() => {});
      }
    });

  const handleSkip = () => run(async () => {});

  if (offerState === "checking" || offerState === "granted") {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={onboardingV6.primaryDk} />
      </View>
    );
  }

  const isBlocked = offerState === "blocked";

  return (
    <OnboardingShell
      progress={0.99}
      showBack={false}
      contentContainerStyle={styles.content}
      footer={
        <View style={styles.footer}>
          <OnboardingCTA
            label={
              isSubmitting
                ? "One moment..."
                : isBlocked
                  ? "Open Settings"
                  : "Turn on reminders"
            }
            disabled={isSubmitting}
            onPress={handleAllow}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Not now"
            disabled={isSubmitting}
            onPress={handleSkip}
            style={({ pressed }) => [
              styles.secondaryButton,
              (pressed || isSubmitting) && styles.secondaryButtonPressed,
            ]}
          >
            <Text style={styles.secondaryButtonText}>Not now</Text>
          </Pressable>
        </View>
      }
    >
      <View style={styles.heroWrap}>
        <View style={styles.iconTile}>
          <Ionicons
            name="notifications-outline"
            size={34}
            color={onboardingV6.primaryDk}
          />
        </View>
        <QuestionHero
          centered
          title="Get supplement reminders?"
          subtitle="SUPPRO can remind you when it's time to take the supplements in your Tracker."
        />
        <Text style={styles.reassuranceText}>
          {isBlocked
            ? "Notifications are turned off for SUPPRO. You can allow them in Settings, or carry on and decide later."
            : "Optional. You can change this anytime in Settings."}
        </Text>
      </View>
    </OnboardingShell>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: onboardingV6.paper,
  },
  content: {
    flexGrow: 1,
    justifyContent: "center",
  },
  heroWrap: {
    alignItems: "center",
    paddingHorizontal: onboardingV6.sidePadding,
  },
  iconTile: {
    width: 72,
    height: 72,
    marginBottom: 18,
    borderRadius: 20,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "rgba(20,20,20,0.06)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#141414",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  reassuranceText: {
    marginTop: 16,
    maxWidth: 320,
    fontSize: 14,
    lineHeight: 21,
    fontFamily: typography.fontFamily.body,
    color: onboardingV6.muted,
    textAlign: "center",
  },
  footer: {
    gap: 14,
  },
  secondaryButton: {
    alignSelf: "center",
    minHeight: 44,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryButtonPressed: {
    opacity: 0.7,
  },
  secondaryButtonText: {
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.muted,
  },
});
