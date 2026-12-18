import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import { appTheme, shadows, typography } from "@/theme";

// A floating white pill of options, styled like the tab bar: the selected
// option sits on the pale violet accent.
export function SegmentedControl({
  options,
  value,
  onChange,
  accessibilityLabel,
  style,
}) {
  const largeText = useLargeText();

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      style={[styles.track, largeText && styles.trackLarge, style]}
    >
      {options.map((option) => {
        const active = option.key === value;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={option.accessibilityLabel || option.label}
            onPress={() => onChange(option.key)}
            style={({ pressed }) => [
              styles.segment,
              largeText && styles.segmentLarge,
              active && styles.segmentActive,
              pressed && !active && styles.segmentPressed,
            ]}
          >
            <Text style={[styles.label, active && styles.labelActive]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    padding: 4,
    gap: 4,
    borderRadius: 999,
    backgroundColor: appTheme.colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
    ...shadows.floating,
  },
  segment: {
    flex: 1,
    minHeight: 38,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
  },
  // Large text: each option is as wide as its label and the rest move to the
  // next line.
  trackLarge: {
    flexWrap: "wrap",
    borderRadius: 24,
  },
  segmentLarge: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    maxWidth: "100%",
  },
  segmentActive: {
    backgroundColor: appTheme.colors.accentSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
  },
  segmentPressed: {
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  label: {
    fontSize: 14,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textSecondary,
  },
  labelActive: {
    color: appTheme.colors.accentInk,
  },
});
