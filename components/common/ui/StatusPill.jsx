import React from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { LinearGradient } from "expo-linear-gradient";
import { appTheme, typography } from "@/theme";

export function StatusPill({
  label,
  tone = "highlight",
  style,
  textStyle,
}) {
  if (tone === "highlight") {
    return (
      <LinearGradient
        colors={appTheme.gradients.evidenceBadge}
        locations={[0.30985, 0.47574, 0.63187, 0.7392, 0.81727]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={[styles.base, style]}
      >
        <Text style={[styles.label, textToneStyles[tone], textStyle]}>{label}</Text>
      </LinearGradient>
    );
  }

  return (
    <View style={[styles.base, toneStyles[tone], style]}>
      <Text style={[styles.label, textToneStyles[tone], textStyle]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    alignSelf: "flex-start",
    minHeight: 24,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  label: {
    fontSize: 12,
    fontFamily: typography.fontFamily.heading,
    // Close to the letters' own height: iOS puts spare line height above the
    // text, which left the label sitting low in the badge.
    lineHeight: 16,
    letterSpacing: -0.43,
    textAlign: "center",
    includeFontPadding: false,
    textAlignVertical: "center",
  },
});

const toneStyles = StyleSheet.create({
  neutral: {
    backgroundColor: appTheme.colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
  },
  success: {
    backgroundColor: appTheme.colors.success,
  },
  evidenceGood: {
    backgroundColor: appTheme.colors.evidenceStrong,
  },
  evidenceAverage: {
    backgroundColor: appTheme.colors.evidenceModerate,
  },
  evidencePoor: {
    backgroundColor: appTheme.colors.evidenceLow,
  },
});

const textToneStyles = StyleSheet.create({
  highlight: {
    color: appTheme.colors.evidenceBadgeText,
  },
  neutral: {
    color: appTheme.colors.textStrong,
  },
  success: {
    color: "#FFFFFF",
  },
  evidenceGood: {
    color: "#FFFFFF",
  },
  evidenceAverage: {
    color: appTheme.colors.evidenceBadgeText,
  },
  evidencePoor: {
    color: "#FFFFFF",
  },
});
