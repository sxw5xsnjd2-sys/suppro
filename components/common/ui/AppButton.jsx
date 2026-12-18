import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { LinearGradient } from "expo-linear-gradient";
import { appTheme, shadows, typography } from "@/theme";

export function AppButton({
  label,
  children,
  variant = "ghost",
  size = "md",
  style,
  textStyle,
  maxFontSizeMultiplier,
  contentStyle,
  accessibilityLabel,
  ...props
}) {
  // The gradient follows the button's own corner radius, so a custom radius
  // doesn't leave the border showing around a pill-shaped fill.
  const accentRadius = StyleSheet.flatten(style)?.borderRadius ?? 999;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || label}
      {...props}
      style={({ pressed }) => [
        styles.base,
        variantStyles[variant],
        sizeStyles[size],
        pressed && styles.pressed,
        style,
      ]}
    >
      {variant === "accent" ? (
        <LinearGradient
          pointerEvents="none"
          colors={appTheme.tabBar.fabGradient}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={[styles.accentFill, { borderRadius: accentRadius }]}
        />
      ) : null}
      <View style={[styles.content, contentStyle]}>
        {children || (
          <Text
            maxFontSizeMultiplier={maxFontSizeMultiplier}
            style={[styles.text, textVariantStyles[variant], textStyle]}
          >
            {label}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    maxWidth: "100%",
    minHeight: 44,
    minWidth: 44,
    borderRadius: 999,
    justifyContent: "center",
  },
  pressed: {
    opacity: 0.86,
    transform: [{ scale: 0.97 }],
  },
  content: {
    position: "relative",
    zIndex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  accentFill: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 999,
  },
  text: {
    fontSize: 16,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textStrong,
    textAlign: "center",
  },
});

const variantStyles = StyleSheet.create({
  ghost: {
    backgroundColor: "transparent",
  },
  // White floating controls, like the tab bar pill and header buttons.
  overlay: {
    backgroundColor: appTheme.colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
    ...shadows.floating,
  },
  accent: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: appTheme.colors.borderAccent,
    ...shadows.floating,
  },
  primary: {
    backgroundColor: appTheme.colors.textPrimary,
    ...shadows.floating,
  },
  danger: {
    backgroundColor: appTheme.colors.danger,
  },
});

const sizeStyles = StyleSheet.create({
  sm: {
    minHeight: 32,
    minWidth: 32,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  md: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  icon: {
    width: appTheme.header.iconButtonSize,
    height: appTheme.header.iconButtonSize,
    minHeight: appTheme.header.iconButtonSize,
    minWidth: appTheme.header.iconButtonSize,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: appTheme.header.iconButtonSize / 2,
  },
});

const textVariantStyles = StyleSheet.create({
  ghost: {
    color: appTheme.colors.textStrong,
  },
  overlay: {
    color: appTheme.colors.textStrong,
  },
  accent: {
    color: appTheme.colors.textStrong,
  },
  primary: {
    color: "#FFFFFF",
  },
  danger: {
    color: "#FFFFFF",
  },
});
