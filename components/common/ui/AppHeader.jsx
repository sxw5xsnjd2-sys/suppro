import React from "react";
import { StyleSheet, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import { appTheme, spacing, typography } from "@/theme";
import { GradientHeader } from "@/components/common/ui/GradientHeader";

export function AppHeader({
  leftSlot,
  rightSlot,
  title,
  titleAccessory,
  bottomSlot,
  insetPreset,
  topInsetOffset,
  bottomPadding,
  style,
  titleStyle,
  titleRowStyle,
  bottomSlotStyle,
  titleNumberOfLines,
  titleEllipsizeMode,
}) {
  const largeText = useLargeText();
  const hasTextTitle =
    typeof title === "string" || typeof title === "number";

  return (
    <GradientHeader
      style={style}
      insetPreset={insetPreset}
      topInsetOffset={topInsetOffset}
      bottomPadding={bottomPadding}
    >
      {(leftSlot || rightSlot) && (
        <View style={styles.topRow}>
          <View style={styles.slot}>{leftSlot}</View>
          <View style={styles.slotEnd}>{rightSlot}</View>
        </View>
      )}

      {(title || titleAccessory) && (
        <View style={[styles.titleRow, titleRowStyle, largeText && styles.titleRowLarge]}>
          {hasTextTitle ? (
            <Text
              style={[styles.title, titleStyle]}
              numberOfLines={titleNumberOfLines}
              ellipsizeMode={titleEllipsizeMode}
            >
              {title}
            </Text>
          ) : title ? (
            <View style={styles.customTitle}>{title}</View>
          ) : (
            <View />
          )}
          {titleAccessory ? <View>{titleAccessory}</View> : null}
        </View>
      )}

      {bottomSlot ? <View style={[styles.bottomSlot, bottomSlotStyle]}>{bottomSlot}</View> : null}
    </GradientHeader>
  );
}

const styles = StyleSheet.create({
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  slot: {
    minWidth: appTheme.header.iconButtonSize,
    alignItems: "flex-start",
  },
  slotEnd: {
    minWidth: appTheme.header.iconButtonSize,
    alignItems: "flex-end",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  // Large text: a title that needs the whole line moves what sits beside it
  // to the next one.
  titleRowLarge: {
    flexWrap: "wrap",
  },
  title: {
    flexShrink: 1,
    fontSize: 24,
    fontFamily: typography.fontFamily.heading,
    letterSpacing: -0.7,
    color: appTheme.colors.textPrimary,
  },
  customTitle: {
    flexShrink: 1,
    minWidth: 0,
  },
  bottomSlot: {
    marginTop: 8,
  },
});
