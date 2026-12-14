import React from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { appTheme } from "@/theme";

// The page background: a diagonal lavender-to-peach gradient with a glow
// behind the header. The gradient is always the window's size from the top,
// so a copy clipped to a header (BackdropScreen) lines up with the page.
export function AppBackdrop() {
  const { width, height } = useWindowDimensions();

  return (
    <View pointerEvents="none" style={styles.backdrop}>
      <LinearGradient
        colors={appTheme.backdrop.pageColors}
        locations={appTheme.backdrop.pageLocations}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.page, { width, height }]}
      />
      <LinearGradient
        colors={appTheme.backdrop.auraColors}
        locations={appTheme.backdrop.auraLocations}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={styles.aura}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  page: {
    position: "absolute",
    top: 0,
    left: 0,
  },
  aura: {
    position: "absolute",
    top: -120,
    left: -32,
    right: -32,
    height: 460,
    borderBottomLeftRadius: 180,
    borderBottomRightRadius: 180,
    transform: [{ scaleX: 1.08 }],
  },
});
