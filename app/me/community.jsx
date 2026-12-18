import React from "react";
import { Alert, Linking, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { AppButton, PrimaryCard } from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import {
  COMMUNITY_TERMS_VERSION,
  SUPPORT_EMAIL,
} from "@/features/stacks/stackPolicy";
import { ME_ROUTES } from "@src/lib/routeCompatibility";
import { appTheme, spacing, typography } from "@/theme";

const GUIDELINES = [
  {
    title: "Be respectful",
    body: "No hateful, harassing, sexual, violent or otherwise offensive usernames, profile pictures or supplement names.",
  },
  {
    title: "Be yourself",
    body: "Don't pretend to be SUPPRO, our team, a brand or another person.",
  },
  {
    title: "Share supplements, not advice",
    body: "A Stack is shared supplement information, not medical advice, and may not be up to date. Don't use your profile to sell, promote or spam.",
  },
  {
    title: "Keep personal details private",
    body: "Don't put your own or anyone else's personal information in your username, profile picture or custom supplement names.",
  },
  {
    title: "Report and block",
    body: "Use Report profile or Block user on any profile. Reports are private and reviewed by the SUPPRO team.",
  },
  {
    title: "Enforcement",
    body: "We may remove profile pictures, or hide profiles or Stacks, that break these guidelines. Clearly offensive names are filtered automatically.",
  },
];

async function contactSupport() {
  try {
    await Linking.openURL(`mailto:${SUPPORT_EMAIL}`);
  } catch {
    Alert.alert("Contact SUPPRO", `Email us at ${SUPPORT_EMAIL}.`);
  }
}

export default function CommunityGuidelinesScreen() {
  return (
    <BackdropScreen
      contentStyle={styles.content}
      header={
        <MeSubpageHeader
          title="COMMUNITY GUIDELINES"
          subtitle="What you agree to when you share your profile or Stack"
          fallbackHref={ME_ROUTES.PRIVACY}
          backLabel="Go back"
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      <PrimaryCard style={styles.card}>
        {GUIDELINES.map((item) => (
          <View key={item.title} style={styles.item}>
            <Text style={styles.itemTitle} accessibilityRole="header">
              {item.title}
            </Text>
            <Text style={styles.itemBody}>{item.body}</Text>
          </View>
        ))}
      </PrimaryCard>

      <PrimaryCard style={styles.card}>
        <Text style={styles.itemTitle} accessibilityRole="header">
          Need help?
        </Text>
        <Text style={styles.itemBody}>
          To report something urgent or ask about a decision, email{" "}
          {SUPPORT_EMAIL}.
        </Text>
        <AppButton
          label="Contact support"
          variant="accent"
          onPress={contactSupport}
          accessibilityLabel={`Email SUPPRO support at ${SUPPORT_EMAIL}`}
          style={styles.button}
          textStyle={styles.buttonText}
        />
      </PrimaryCard>

      <Text style={styles.version}>Version {COMMUNITY_TERMS_VERSION}</Text>
    </BackdropScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  card: {
    gap: spacing.md,
  },
  item: {
    gap: 4,
  },
  itemTitle: {
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  itemBody: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
  button: {
    minHeight: 48,
    borderRadius: 18,
  },
  buttonText: {
    color: appTheme.colors.textStrong,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  version: {
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
});
