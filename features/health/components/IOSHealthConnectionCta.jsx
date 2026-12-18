import React, { useEffect } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { useIsFocused } from "@react-navigation/native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { appTheme, shadows, typography } from "@/theme";
import {
  APPLE_HEALTH_PRE_PERMISSION_BODY,
  APPLE_HEALTH_PRE_PERMISSION_TITLE,
  useAppleHealthConnection,
} from "@/features/health/useAppleHealthConnection";

const AUTO_REFRESH_STALE_MS = 60 * 60 * 1000;
const APPLE_HEALTH_CONNECTED = "#2FA765";

function AppleHealthPill({ isConnected, isSyncing, onPress }) {
  let label;
  let textColor = appTheme.colors.textStrong;
  let iconColor = appTheme.colors.textStrong;

  if (isSyncing) {
    label = "Syncing";
    textColor = appTheme.colors.textSecondary;
    iconColor = appTheme.colors.textSecondary;
  } else if (isConnected) {
    label = "Apple Health";
  } else {
    label = "Connect Apple Health";
  }

  return (
    <Pressable
      onPress={onPress}
      disabled={isSyncing}
      accessibilityRole="button"
      accessibilityLabel={
        isSyncing
          ? "Syncing Apple Health"
          : isConnected
            ? "Manage Apple Health"
            : "Connect Apple Health"
      }
      accessibilityHint={
        isConnected
          ? "Open Apple Health connection settings."
          : "Connect Suppro to Apple Health."
      }
      style={({ pressed }) => [
        styles.pill,
        pressed && !isSyncing && styles.pillPressed,
      ]}
    >
      {isConnected && !isSyncing ? (
        <View style={styles.connectedDot} />
      ) : null}
      <Ionicons name="logo-apple" size={14} color={iconColor} />
      <Text style={[styles.label, { color: textColor }]}>{label}</Text>
      <Ionicons
        name="chevron-forward"
        size={14}
        color={textColor}
        style={styles.chevron}
      />
    </Pressable>
  );
}

export function IOSHealthConnectionCta() {
  const router = useRouter();
  const isFocused = useIsFocused();
  const {
    isSyncing,
    lastSyncedAt,
    isAppleHealthConnected,
    refreshAppleHealth,
    reconnectAppleHealth,
  } = useAppleHealthConnection();

  useEffect(() => {
    if (!isFocused || isSyncing) return;
    if (!isAppleHealthConnected || !lastSyncedAt) return;

    const parsed = new Date(lastSyncedAt);
    if (Number.isNaN(parsed.getTime())) return;
    if (Date.now() - parsed.getTime() <= AUTO_REFRESH_STALE_MS) return;

    refreshAppleHealth();
  }, [
    isAppleHealthConnected,
    isFocused,
    isSyncing,
    lastSyncedAt,
    refreshAppleHealth,
  ]);

  return (
    <AppleHealthPill
      isConnected={isAppleHealthConnected}
      isSyncing={isSyncing}
      onPress={() => {
        if (isAppleHealthConnected) {
          router.push("/connections");
          return;
        }

        Alert.alert(
          APPLE_HEALTH_PRE_PERMISSION_TITLE,
          APPLE_HEALTH_PRE_PERMISSION_BODY,
          [
            { text: "Not now", style: "cancel" },
            {
              text: "Continue",
              onPress: () => {
                reconnectAppleHealth();
              },
            },
          ],
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  // A floating white pill, like the tab bar and header buttons.
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    minHeight: 34,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: appTheme.colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
    ...shadows.floating,
  },
  pillPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.97 }],
  },
  connectedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: APPLE_HEALTH_CONNECTED,
  },
  label: {
    flexShrink: 1,
    fontSize: 13,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  chevron: {
    marginLeft: 2,
  },
});
