import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { appTheme, shadows } from "@/theme";

// variant="accent" is a highlight card on the brand gradient (the AI summary's
// look); default and muted are the everyday cards.
export function PrimaryCard({
  children,
  style,
  onPress,
  onLongPress,
  pressedStyle,
  variant = "default",
  accessibilityRole,
  ...rest
}) {
  const cardStyles = [styles.card, variantStyles[variant], style];
  const fill =
    variant === "accent" ? (
      <LinearGradient
        pointerEvents="none"
        colors={appTheme.gradients.accent}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[
          styles.accentFill,
          {
            borderRadius:
              StyleSheet.flatten(style)?.borderRadius ?? appTheme.card.radius,
          },
        ]}
      />
    ) : null;

  if (onPress || onLongPress) {
    return (
      <Pressable
        accessibilityRole={accessibilityRole || "button"}
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={400}
        {...rest}
        style={({ pressed }) => [
          ...cardStyles,
          pressed && styles.pressed,
          pressed && pressedStyle,
        ]}
      >
        {fill}
        {children}
      </Pressable>
    );
  }

  return (
    <View {...rest} style={cardStyles}>
      {fill}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: appTheme.colors.surface,
    borderRadius: appTheme.card.radius,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccentSoft,
    paddingHorizontal: appTheme.card.padding,
    paddingVertical: appTheme.card.padding,
    ...shadows.card,
  },
  pressed: {
    opacity: appTheme.card.pressedOpacity,
    transform: [{ scale: 0.985 }],
  },
  accentFill: {
    ...StyleSheet.absoluteFillObject,
  },
});

const variantStyles = StyleSheet.create({
  default: {},
  muted: {
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  accent: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: appTheme.colors.borderAccent,
    ...shadows.accent,
  },
});
