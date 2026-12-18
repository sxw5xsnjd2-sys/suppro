import React, { useEffect, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import {
  OnboardingCTA,
  OnboardingShell,
  QuestionHero,
  onboardingV6,
} from "./v6Primitives";
import AppleHealthLogoAsset from "@/assets/icons/apple-health-logo-1.png";
import {
  markOnboardingAppleHealthConnectRequested,
  markOnboardingAppleHealthOffered,
} from "@src/lib/onboarding";
import { supabase } from "@src/lib/supabase";
import { getAppleHealthPermissionRequestState } from "@/features/health/appleHealth";
import { requestOnboardingAppleHealthPermissions } from "@/features/health/onboardingAppleHealth";
import { syncAppleHealthAfterAuthentication } from "@/features/health/useAppleHealthConnection";
import { typography } from "@/theme";

async function getSignedInUserId() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id ?? null;
}

// Offered once per new account: connecting, denying and "Not now" all
// continue. The root gate then opens the next step (reminders) or the free
// home screen. A finished permission sheet doesn't mean every read permission
// was granted (HealthKit doesn't say), so nothing here assumes it was.
async function goToNextStep() {
  await markOnboardingAppleHealthOffered(await getSignedInUserId());
}

export default function OnboardingAppleHealthScreen() {
  const [isSubmitting, setIsSubmitting] = useState(false);
  // "checking" until HealthKit says whether this iPhone has answered the
  // permission sheet before (for SUPPRO, possibly for another account).
  const [permissionState, setPermissionState] = useState("checking");

  useEffect(() => {
    let active = true;
    getAppleHealthPermissionRequestState()
      .catch(() => "unknown")
      .then((state) => {
        if (!active) return;
        if (state === "unavailable") {
          // No Health app here (e.g. some iPads): nothing to offer.
          goToNextStep().catch(() => setPermissionState("unknown"));
          return;
        }
        setPermissionState(state);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleConnectAppleHealth() {
    if (isSubmitting) {
      return;
    }

    setIsSubmitting(true);

    try {
      const userId = await getSignedInUserId();
      try {
        await markOnboardingAppleHealthConnectRequested(userId);
      } catch {
        // The onboarding step can still continue if this local marker fails.
      }

      try {
        // If this iPhone already answered, iOS doesn't ask again; the
        // existing choice in the Health app applies.
        await requestOnboardingAppleHealthPermissions();
        // Links Apple Health to this account and imports recent data.
        await syncAppleHealthAfterAuthentication();
      } catch {
        // Permission denial, cancellation, or availability issues still advance onboarding.
      }

      await goToNextStep();
    } catch {
      setIsSubmitting(false);
    }
  }

  async function handleSkip() {
    if (isSubmitting) {
      return;
    }

    setIsSubmitting(true);

    try {
      await goToNextStep();
    } catch {
      setIsSubmitting(false);
    }
  }

  if (permissionState === "checking") {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={onboardingV6.primaryDk} />
      </View>
    );
  }

  const alreadyAnswered = permissionState === "requested";

  return (
    <OnboardingShell
      progress={0.98}
      showBack={false}
      contentContainerStyle={styles.content}
      footer={
        <View style={styles.footer}>
          <OnboardingCTA
            label={isSubmitting ? "Connecting..." : "Connect Apple Health"}
            disabled={isSubmitting}
            onPress={() => {
              void handleConnectAppleHealth();
            }}
          />

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Not now"
            disabled={isSubmitting}
            onPress={() => {
              void handleSkip();
            }}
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
        <View style={styles.logoTile}>
          <Image
            source={AppleHealthLogoAsset}
            style={styles.logoImage}
            resizeMode="contain"
          />
        </View>
        <QuestionHero
          centered
          title="Connect Apple Health"
          subtitle="Suppro can use selected Apple Health data, such as activity and body measurements, to help personalise your supplement insights."
        />

        <Text style={styles.reassuranceText}>
          {alreadyAnswered
            ? "This iPhone already has Health permissions for SUPPRO. Connecting uses them as they are; you can change them anytime in the Health app."
            : "You choose what to share and can change permissions anytime in the Health app."}
        </Text>
      </View>
    </OnboardingShell>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    justifyContent: "center",
  },
  loadingScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: onboardingV6.paper,
  },
  heroWrap: {
    alignItems: "center",
    paddingHorizontal: onboardingV6.sidePadding,
  },
  logoTile: {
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
  logoImage: {
    width: 56,
    height: 56,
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
    minHeight: 32,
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
