import React, { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { AppButton } from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { useAccountAccessStore } from "@/features/subscriptions/accountAccessStore";
import { appTheme, spacing, typography } from "@/theme";
import { notifyPrivacyChange } from "./aiPermissions";
import { PrivacyChoiceList } from "./PrivacyChoiceList";
import {
  PRIVACY_CHOICE_KEYS,
  PRIVACY_POLICY_URL,
  allChoicesOff,
  choicesWithDefaults,
  loadPrivacyChoices,
  savePrivacyChoices,
} from "./privacyChoices";

// Settings -> Privacy: every optional choice, each saved as soon as it is
// changed (and put back if the save fails), plus one action to turn them all
// off. Keyed by account so one account's answer can never show or change
// another's.
export default function PrivacySettingsScreen() {
  const accountId = useAccountAccessStore((state) => state.accountId);
  const scrollViewRef = useRef(null);
  return (
    <BackdropScreen
      scrollViewRef={scrollViewRef}
      header={
        <MeSubpageHeader
          title="PRIVACY"
          subtitle="Choose which optional features use your information"
          fallbackHref="/settings"
          backLabel="Go back to Settings"
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      {accountId ? (
        <PrivacyChoicesPanel
          key={accountId}
          userId={accountId}
          onError={() => scrollViewRef.current?.scrollTo?.({ y: 0, animated: true })}
        />
      ) : <SignedOut />}
    </BackdropScreen>
  );
}

function SignedOut() {
  return (
    <View style={styles.section}>
      <Text style={styles.body}>Sign in to choose your privacy settings.</Text>
    </View>
  );
}

async function openPrivacyPolicy() {
  try {
    await Linking.openURL(PRIVACY_POLICY_URL);
  } catch {
    Alert.alert("Link unavailable", "Unable to open that link right now.");
  }
}

export function PrivacyChoicesPanel({ userId, onError }) {
  const [values, setValues] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [refresh, setRefresh] = useState(0);
  // What the server has recorded, what is waiting to be sent, and whether a
  // save is running. Not state: none of it changes what is drawn, so saving
  // one choice never touches the other switches.
  const recorded = useRef(null);
  const waiting = useRef({});
  const saving = useRef(false);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    setValues(null);
    loadPrivacyChoices(userId).then(
      (loaded) => {
        if (!active) return;
        recorded.current = choicesWithDefaults(loaded.recorded);
        setValues(recorded.current);
      },
      (error) => { if (active) setLoadError(error?.message || "We couldn't load your privacy settings. Try again."); }
    );
    return () => { active = false; };
  }, [userId, refresh]);

  // The tapped switch moves at once and the others stay as they are. Choices
  // made while a save is running are sent together when it finishes.
  function change(next) {
    if (!values) return;
    setSaveError(null);
    setNotice(null);
    setValues((current) => ({ ...current, ...next }));
    waiting.current = { ...waiting.current, ...next };
    sendWaiting();
  }

  async function sendWaiting() {
    if (saving.current) return;
    saving.current = true;
    while (Object.keys(waiting.current).length > 0) {
      const batch = waiting.current;
      waiting.current = {};
      let failed = new Set();
      try {
        await savePrivacyChoices(userId, batch, { onSaved: notifyPrivacyChange });
      } catch (error) {
        failed = new Set(error?.failed?.length ? error.failed : Object.keys(batch));
        const message = error?.message || "We couldn't save that change. Try again.";
        setSaveError(message);
        AccessibilityInfo.announceForAccessibility?.(message);
        onError?.();
      }
      for (const key of Object.keys(batch)) {
        if (!failed.has(key)) recorded.current = { ...recorded.current, [key]: batch[key] };
      }
      // Show what is actually saved, unless it has been changed again since.
      const putBack = [...failed].filter((key) => !(key in waiting.current));
      if (putBack.length > 0) {
        setValues((current) => ({
          ...current,
          ...Object.fromEntries(putBack.map((key) => [key, recorded.current[key]])),
        }));
      } else if (
        failed.size === 0 &&
        Object.keys(batch).length === PRIVACY_CHOICE_KEYS.length &&
        PRIVACY_CHOICE_KEYS.every((key) => recorded.current[key] === false)
      ) {
        setNotice("Your optional privacy settings are turned off.");
      }
    }
    saving.current = false;
  }

  if (loadError) {
    return (
      <View style={styles.section}>
        <Text accessibilityLiveRegion="polite" style={styles.body}>{loadError}</Text>
        <AppButton label="Try again" variant="overlay" onPress={() => setRefresh((n) => n + 1)} />
      </View>
    );
  }
  if (!values) {
    return (
      <View style={[styles.section, styles.loading]}>
        <ActivityIndicator accessibilityLabel="Loading privacy settings" color={appTheme.colors.accentInk} />
      </View>
    );
  }

  const anyOn = PRIVACY_CHOICE_KEYS.some((key) => values[key]);
  return (
    <View style={styles.section}>
      <Text style={styles.intro}>
        {"You're in control of how SUPPRO uses your information. These features are optional and off unless you turn them on. Changes apply straight away."}
      </Text>
      {saveError ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.error}>
          {saveError}
        </Text>
      ) : null}
      <PrivacyChoiceList values={values} onChange={(key, value) => change({ [key]: value })} />
      {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
      <AppButton
        label="Turn off all optional features"
        variant="overlay"
        disabled={!anyOn}
        accessibilityState={{ disabled: !anyOn }}
        style={!anyOn ? styles.disabledButton : null}
        accessibilityHint="Turns off AI Chat, personalised AI summaries, AI-powered label scanning and service measurement"
        onPress={() => change(allChoicesOff())}
      />
      <Text style={styles.footnote}>
        {"Apple Health data always stays on your phone. Your public profile and Stack sharing are set in Profile & Privacy, and your phone's own permissions in its Settings app."}
      </Text>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel="Privacy Policy"
        onPress={openPrivacyPolicy}
        style={({ pressed }) => [styles.link, pressed && styles.linkPressed]}
      >
        <Text style={styles.linkText}>Read the full Privacy Policy</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    gap: spacing.md,
  },
  loading: {
    paddingVertical: spacing.xl,
    alignItems: "center",
  },
  intro: {
    fontSize: 15,
    lineHeight: 21,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
  body: {
    fontSize: 15,
    lineHeight: 21,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
  error: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: "#B4233A",
  },
  notice: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.accentInk,
  },
  footnote: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  link: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
  },
  linkPressed: {
    opacity: 0.6,
  },
  disabledButton: {
    opacity: 0.5,
  },
  linkText: {
    fontSize: 15,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.accentInk,
    textDecorationLine: "underline",
  },
});
