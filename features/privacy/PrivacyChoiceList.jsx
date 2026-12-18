import React from "react";
import { StyleSheet, Switch, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { appTheme, spacing, typography } from "@/theme";
import { PRIVACY_CHOICES } from "./privacyChoices";

// The same switch colours as Settings' other switches.
const SWITCH_TRACK_COLORS = { false: "#D9D4CF", true: "#3D8CE8" };
const CHOICE_ICONS = {
  chat: "chatbubbles-outline",
  summary: "sparkles-outline",
  photo: "camera-outline",
  measurement: "stats-chart-outline",
};

// One row per optional choice: what it does, what is used and who receives
// it. values: { key: boolean }. Each switch is independent. compact is the
// onboarding step's layout: shorter wording running under the switch, so all
// four fit on one screen, with the rows sharing any spare height.
export function PrivacyChoiceList({ values, onChange, disabled = false, compact = false }) {
  const largeText = useLargeText();

  return (
    <View style={[styles.list, compact && styles.listCompact]}>
      {PRIVACY_CHOICES.map((choice, index) => {
        const { key, title, description, shortTitle, shortDescription, premium } = choice;
        const control = (
          <Switch
            accessibilityLabel={title}
            accessibilityHint={
              compact ? `${shortDescription}${premium ? " Part of Premium." : ""}` : description
            }
            value={values?.[key] === true}
            onValueChange={(value) => onChange(key, value)}
            disabled={disabled}
            trackColor={SWITCH_TRACK_COLORS}
            thumbColor="#FFFFFF"
            ios_backgroundColor={SWITCH_TRACK_COLORS.false}
          />
        );
        const icon = (
          <View style={[styles.iconShell, compact && styles.iconShellCompact]}>
            <Ionicons
              name={CHOICE_ICONS[key]}
              size={compact ? 16 : 18}
              color={appTheme.colors.accentInk}
            />
          </View>
        );

        if (largeText) {
          return (
            <View key={key} style={[styles.rowStacked, index > 0 && styles.rowBorder]}>
              <View style={styles.stackedTop}>
                {icon}
                {control}
              </View>
              <Text style={styles.title}>{(compact && shortTitle) || title}</Text>
              {compact && premium ? (
                <View style={[styles.premiumPill, styles.premiumPillStacked]}>
                  <Text style={styles.premiumPillText}>Premium</Text>
                </View>
              ) : null}
              <Text style={styles.description}>{compact ? shortDescription : description}</Text>
            </View>
          );
        }

        if (compact) {
          return (
            <View key={key} style={[styles.rowFill, index > 0 && styles.rowBorder]}>
              <View style={[styles.row, styles.rowCompact]}>
                {icon}
                <View style={styles.copyCompact}>
                  <View style={styles.titleRow}>
                    <View style={styles.titleGroup}>
                      <Text style={[styles.title, styles.titleCompact]}>{shortTitle ?? title}</Text>
                      {premium ? (
                        <View style={styles.premiumPill}>
                          <Text style={styles.premiumPillText}>Premium</Text>
                        </View>
                      ) : null}
                    </View>
                    {control}
                  </View>
                  <Text style={[styles.description, styles.descriptionCompact]}>{shortDescription}</Text>
                </View>
              </View>
            </View>
          );
        }

        return (
          <View key={key} style={[styles.row, index > 0 && styles.rowBorder]}>
            {icon}
            <View style={styles.copy}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.description}>{description}</Text>
            </View>
            {control}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    borderRadius: 22,
    backgroundColor: appTheme.colors.surface,
    borderWidth: 1,
    borderColor: appTheme.colors.borderAccentSoft,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
  // Large text: the icon and switch share a line and the words get the full
  // width below.
  rowStacked: {
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: 16,
  },
  stackedTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  rowBorder: {
    borderTopWidth: 1,
    borderTopColor: appTheme.colors.borderSubtle,
  },
  iconShell: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.accentSoft,
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  title: {
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  description: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
  listCompact: {
    flexGrow: 4,
  },
  rowFill: {
    flexGrow: 1,
    justifyContent: "center",
  },
  rowCompact: {
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  iconShellCompact: {
    width: 30,
    height: 30,
    borderRadius: 15,
  },
  copyCompact: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 31,
  },
  titleGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    rowGap: 2,
  },
  titleCompact: {
    fontSize: 15,
    lineHeight: 20,
  },
  descriptionCompact: {
    lineHeight: 17,
  },
  premiumPill: {
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
    backgroundColor: appTheme.colors.accentSoft,
  },
  premiumPillStacked: {
    alignSelf: "flex-start",
  },
  premiumPillText: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.accentInk,
  },
});
