import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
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
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      style={[styles.track, style]}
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
