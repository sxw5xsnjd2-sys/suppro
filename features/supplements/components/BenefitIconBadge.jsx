import React from "react";
import { View, StyleSheet } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { appTheme } from "@/theme";
import { BENEFIT_ICON_NUDGE } from "@/features/supplements/benefits";

export function BenefitIconBadge({
  label,
  color,
  tone,
  Icon,
  size = 20,
  containerSize = 40,
  borderRadius,
  iconOffsetX = 0,
}) {
  const nudge = (BENEFIT_ICON_NUDGE[label] ?? 0) + iconOffsetX;
  const resolvedRadius =
    typeof borderRadius === "number" ? borderRadius : containerSize / 2;
  const metal = tone ? appTheme.metals[tone] : null;
  const iconColor = metal?.ink;
  const iconNode = (
    <Icon
      width={size}
      height={size}
      {...(iconColor ? { color: iconColor, fill: iconColor } : null)}
      style={nudge ? { transform: [{ translateX: nudge }] } : undefined}
    />
  );

  // A medal: metal lit from the top left, a bright rim, a soft gloss on the
  // upper half, the icon in the metal's own ink and a shadow of its colour.
  if (metal) {
    const shape = {
      width: containerSize,
      height: containerSize,
      borderRadius: resolvedRadius,
    };
    return (
      <View
        style={[
          styles.medal,
          shape,
          {
            shadowColor: metal.shadow,
            shadowRadius: Math.max(3, containerSize / 8),
            shadowOffset: { width: 0, height: Math.max(1, containerSize / 16) },
          },
        ]}
      >
        <LinearGradient
          colors={metal.gradient}
          locations={appTheme.metals.locations}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.badge, shape, styles.medalFace, { borderColor: metal.rim }]}
        >
          <LinearGradient
            pointerEvents="none"
            colors={["rgba(255,255,255,0.55)", "rgba(255,255,255,0)"]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={[
              styles.gloss,
              {
                borderTopLeftRadius: resolvedRadius,
                borderTopRightRadius: resolvedRadius,
              },
            ]}
          />
          {iconNode}
        </LinearGradient>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.badge,
        {
          width: containerSize,
          height: containerSize,
          borderRadius: resolvedRadius,
          backgroundColor: color,
        },
      ]}
    >
      {iconNode}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: "center",
    justifyContent: "center",
  },
  medal: {
    shadowOpacity: 0.35,
    elevation: 3,
  },
  medalFace: {
    borderWidth: 1,
    overflow: "hidden",
  },
  gloss: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: "52%",
  },
});
