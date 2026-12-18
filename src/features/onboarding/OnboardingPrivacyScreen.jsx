import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { notifyPrivacyChange } from "@/features/privacy/aiPermissions";
import { PrivacyChoiceList } from "@/features/privacy/PrivacyChoiceList";
import {
  PRIVACY_POLICY_URL,
  PRIVACY_SETTINGS_LOCATION,
  allChoicesOff,
  allChoicesOn,
  choicesWithDefaults,
  loadPrivacyChoices,
  savePrivacyChoices,
} from "@/features/privacy/privacyChoices";
import { typography } from "@/theme";
import { markOnboardingPrivacyOffered } from "@src/lib/onboarding";
import { supabase } from "@src/lib/supabase";
import { OnboardingCTA, OnboardingShell, onboardingV6 } from "./v6Primitives";
import { LARGE_TEXT_SCALE } from "@/components/common/layout/useLargeText";

async function currentUserId() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id ?? null;
}

async function finishPrivacyStep(userId) {
  await markOnboardingPrivacyOffered(userId);
}

async function openPrivacyPolicy() {
  try {
    await Linking.openURL(PRIVACY_POLICY_URL);
  } catch {
    Alert.alert("Link unavailable", "Unable to open that link right now.");
  }
}

// Narrower than the other steps, so each description fits on two lines.
const SCREEN_PADDING = 18;

// The secondary, outlined button: "Decline all" and "Save preferences".
// "Allow all" is the filled primary button. "Decline all" sits beside it at
// the same size, so declining is just as easy.
function OutlinedButton({ label, hint, disabled, onPress, style }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.outlinedButton,
        style,
        (pressed || disabled) && styles.pressed,
      ]}
    >
      <Text style={styles.outlinedButtonText}>{label}</Text>
    </Pressable>
  );
}

// "Your privacy, your choice": the one privacy step, right after Create
// account (and once for an existing account that hasn't made its choices).
// Every optional feature starts off and each switch is independent. Only the
// member's tap on "Allow all", "Decline all" or "Save preferences" records
// anything; there is no way to leave this screen that counts as agreeing
// (hardware back is locked in app/onboarding.jsx). A failed save can be
// retried, or skipped with every feature left off.
export default function OnboardingPrivacyScreen() {
  const [values, setValues] = useState(allChoicesOff);
  const [status, setStatus] = useState("choosing"); // choosing | saving | failed | declined
  const [error, setError] = useState(null);
  const touched = useRef(false);
  // The account whose saved choices were shown. Choices shown for one
  // account are never saved to another.
  const prefilledFor = useRef(null);
  // Set as soon as a save starts, so two quick taps can't both be saved.
  const busy = useRef(false);
  // The account for which a save that turned something on got at least part
  // way. "Continue with everything off" must then turn it off again.
  const mayBeOnFor = useRef(null);
  const { fontScale = 1 } = useWindowDimensions();

  // An existing account keeps any choice it has already made; anything not
  // decided starts off. If the choices can't be read, everything starts off.
  useEffect(() => {
    let active = true;
    currentUserId()
      .then(async (userId) =>
        userId ? { userId, loaded: await loadPrivacyChoices(userId) } : null,
      )
      .then((result) => {
        if (active && result && !touched.current) {
          prefilledFor.current = result.userId;
          setValues(choicesWithDefaults(result.loaded.recorded));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const submit = async (choices, { declining = false } = {}) => {
    if (busy.current) return;
    busy.current = true;
    setStatus("saving");
    setError(null);
    const userId = await currentUserId().catch(() => null);
    try {
      if (!userId)
        throw new Error("Sign in again to save your privacy choices.");
      if (
        !declining &&
        prefilledFor.current &&
        prefilledFor.current !== userId
      ) {
        prefilledFor.current = null;
        touched.current = true;
        setValues(allChoicesOff());
        throw new Error(
          "You're signed in to a different account. Check your choices and save again.",
        );
      }
      await savePrivacyChoices(userId, choices, {
        onSaved: () => {
          if (Object.values(choices).includes(true))
            mayBeOnFor.current = userId;
          notifyPrivacyChange();
        },
      });
      mayBeOnFor.current = null;
      if (declining) {
        setStatus("declined");
        return;
      }
      await finishPrivacyStep(userId);
    } catch (failure) {
      setError(
        failure?.message || "We couldn't save your privacy choices. Try again.",
      );
      setStatus("failed");
    } finally {
      busy.current = false;
    }
  };

  // One tap on "Allow all" is the member's agreement to all four choices
  // shown above it. The switches move too, so they can see what was chosen.
  const allowAll = () => {
    if (busy.current) return;
    touched.current = true;
    setValues(allChoicesOn());
    submit(allChoicesOn());
  };

  const declineAll = () => {
    if (busy.current) return;
    touched.current = true;
    setValues(allChoicesOff());
    submit(allChoicesOff(), { declining: true });
  };

  const continueWithoutSaving = async () => {
    if (busy.current) return;
    const userId = await currentUserId().catch(() => null);
    // Usually nothing was recorded, so every optional feature is still off.
    // If part of a save did get through, turn it off before moving on.
    if (userId && mayBeOnFor.current === userId) {
      busy.current = true;
      setStatus("saving");
      setError(null);
      try {
        await savePrivacyChoices(userId, allChoicesOff(), {
          onSaved: notifyPrivacyChange,
        });
        mayBeOnFor.current = null;
      } catch {
        setValues(allChoicesOff());
        setError(
          "We couldn't turn everything off yet. Check your connection and try again.",
        );
        setStatus("failed");
        return;
      } finally {
        busy.current = false;
      }
    }
    await finishPrivacyStep(userId);
  };

  const finishDeclined = async () => {
    const userId = await currentUserId().catch(() => null);
    await finishPrivacyStep(userId);
  };

  if (status === "declined") {
    return (
      <OnboardingShell
        progress={0.64}
        showBack={false}
        contentContainerStyle={styles.centered}
        footer={<OnboardingCTA label="Continue" onPress={finishDeclined} />}
      >
        <View style={styles.heroWrap}>
          <View style={styles.iconTile}>
            <Ionicons
              name="checkmark-circle-outline"
              size={34}
              color={onboardingV6.primaryDk}
            />
          </View>
          <Text
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
            style={styles.confirmation}
          >
            Your optional privacy settings are turned off. You can enable them
            at any time in {PRIVACY_SETTINGS_LOCATION}.
          </Text>
        </View>
      </OnboardingShell>
    );
  }

  const saving = status === "saving";
  // At large text sizes the buttons stack and scroll with the page, so a tall
  // fixed footer never covers the choices.
  const largeText = fontScale > LARGE_TEXT_SCALE;
  // Every button is the same height, with room for larger text.
  const buttonSize = {
    height: Math.max(
      52,
      Math.round(20 * fontScale * (fontScale > 2 ? 2 : 1)) + 24,
    ),
  };
  const actions = (
    <View style={[styles.actions, largeText && styles.actionsInline]}>
      {error ? (
        <Text accessibilityLiveRegion="polite" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {status === "failed" ? (
        <>
          <OnboardingCTA
            label="Try again"
            onPress={() => submit(values)}
            style={buttonSize}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Continue with everything off"
            onPress={continueWithoutSaving}
            style={({ pressed }) => [
              styles.secondaryButton,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.secondaryButtonText}>
              Continue with everything off
            </Text>
          </Pressable>
        </>
      ) : (
        <>
          <View
            style={[styles.allButtons, largeText && styles.allButtonsStacked]}
          >
            <OutlinedButton
              label="Decline all"
              hint="Keeps all four optional features off"
              disabled={saving}
              onPress={declineAll}
              style={[buttonSize, !largeText && styles.halfWidth]}
            />
            <OnboardingCTA
              label="Allow all"
              accessibilityHint="Turns on all four optional features described above"
              disabled={saving}
              onPress={allowAll}
              style={[buttonSize, !largeText && styles.halfWidth]}
            />
          </View>
          <OutlinedButton
            label={saving ? "Saving..." : "Save preferences"}
            disabled={saving}
            onPress={() => submit(values)}
            style={buttonSize}
          />
        </>
      )}
    </View>
  );

  return (
    <OnboardingShell
      progress={0.6}
      showBack={false}
      contentContainerStyle={styles.scrollContent}
      footer={largeText ? null : actions}
    >
      {/* Spare height is shared between the gaps and the four rows, so the page
          fills any screen. With none to spare it keeps the minimums and scrolls. */}
      <View style={styles.content}>
        <View style={styles.gapAboveTitle} />
        <View>
          <Text accessibilityRole="header" style={styles.title}>
            Your privacy, your choice
          </Text>
          <Text style={styles.subtitle}>
            Choose which features you&apos;d like to use. You can change your
            preferences at any time in Settings.
          </Text>
        </View>
        <View style={styles.gapBelowIntro} />
        <PrivacyChoiceList
          compact
          values={values}
          disabled={saving}
          onChange={(key, value) => {
            touched.current = true;
            setValues((current) => ({ ...current, [key]: value }));
          }}
        />
        <View style={styles.gapAroundLink} />
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Privacy Policy"
          onPress={openPrivacyPolicy}
          hitSlop={8}
          style={({ pressed }) => [styles.link, pressed && styles.pressed]}
        >
          <Text style={styles.linkText}>Read the full Privacy Policy</Text>
        </Pressable>
        <View style={styles.gapAroundLink} />
        {largeText ? actions : null}
      </View>
    </OnboardingShell>
  );
}

const styles = StyleSheet.create({
  centered: {
    flexGrow: 1,
    justifyContent: "center",
  },
  scrollContent: {
    paddingTop: 0,
    paddingBottom: 0,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: SCREEN_PADDING,
  },
  gapAboveTitle: {
    flexGrow: 1,
    minHeight: 12,
    maxHeight: 40,
  },
  gapBelowIntro: {
    flexGrow: 1,
    minHeight: 12,
    maxHeight: 36,
  },
  gapAroundLink: {
    flexGrow: 0.5,
    minHeight: 6,
    maxHeight: 24,
  },
  title: {
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: -0.3,
    fontFamily: typography.fontFamily.heading,
    color: onboardingV6.ink,
    textAlign: "center",
  },
  subtitle: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: onboardingV6.muted,
    textAlign: "center",
  },
  heroWrap: {
    alignItems: "center",
    paddingHorizontal: onboardingV6.sidePadding,
  },
  iconTile: {
    alignSelf: "center",
    width: 72,
    height: 72,
    marginBottom: 2,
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
  confirmation: {
    marginTop: 16,
    maxWidth: 320,
    fontSize: 18,
    lineHeight: 26,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.ink,
    textAlign: "center",
  },
  error: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.danger,
    textAlign: "center",
  },
  link: {
    alignSelf: "center",
    minHeight: 30,
    justifyContent: "center",
  },
  linkText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.primaryDk,
    textDecorationLine: "underline",
  },
  // The shared footer is inset by sidePadding: line up with the list instead.
  actions: {
    gap: 12,
    marginHorizontal: SCREEN_PADDING - onboardingV6.sidePadding,
  },
  actionsInline: {
    marginHorizontal: 0,
    paddingBottom: 32,
  },
  allButtons: {
    flexDirection: "row",
    gap: 12,
  },
  allButtonsStacked: {
    flexDirection: "column",
  },
  outlinedButton: {
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#CFC6DE",
    backgroundColor: onboardingV6.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  // A basis, not flex: 1, which would add the outlined button's padding to its
  // width and make the two buttons unequal.
  halfWidth: {
    flexGrow: 1,
    flexBasis: "45%",
  },
  outlinedButtonText: {
    fontSize: 16,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.ink,
    textAlign: "center",
  },
  secondaryButton: {
    alignSelf: "center",
    minHeight: 44,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.7,
  },
  secondaryButtonText: {
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.muted,
  },
});
