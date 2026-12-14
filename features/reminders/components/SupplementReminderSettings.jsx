import React, { useEffect, useState } from "react";
import { Alert, Linking, StyleSheet, Switch, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { AppButton } from "@/components/common/ui";
import {
  IS_SUPPLEMENT_REMINDERS_SUPPORTED,
  refreshSupplementReminderPermission,
  requestSupplementReminderPermission,
  setSupplementRemindersEnabled,
  useSupplementReminderState,
} from "@/features/reminders/supplementReminders";
import { appTheme, spacing, typography } from "@/theme";

const SWITCH_TRACK_COLORS = { false: "#D9D4CF", true: "#3D8CE8" };

// What the row offers besides the switch: nothing when reminders are off or
// working, "Allow" before iOS has been asked, "Open settings" once blocked.
function getReminderStatus({ enabled, permission, permissionLoaded }) {
  if (!enabled) return "off";
  if (!permissionLoaded) return "loading";
  if (permission.status === "granted") return "on";
  if (permission.status === "undetermined" && permission.canAskAgain) {
    return "needs_permission";
  }
  return "blocked";
}

async function openPhoneSettings() {
  try {
    await Linking.openSettings();
  } catch (_error) {
    Alert.alert(
      "Settings unavailable",
      "Open your phone's Settings app and allow notifications for SUPPRO.",
    );
  }
}

export function SupplementReminderSettings() {
  const reminderState = useSupplementReminderState();
  const [isUpdating, setIsUpdating] = useState(false);

  useEffect(() => {
    refreshSupplementReminderPermission();
  }, []);

  if (!IS_SUPPLEMENT_REMINDERS_SUPPORTED) {
    return null;
  }

  const status = getReminderStatus(reminderState);
  const isReady =
    Boolean(reminderState.accountId) && reminderState.preferenceLoaded;

  const runUpdate = async (task) => {
    setIsUpdating(true);
    try {
      await task();
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <View style={styles.row}>
      <View style={styles.rowCopy}>
        <View style={styles.iconShell}>
          <Ionicons
            name="notifications-outline"
            size={18}
            color={appTheme.colors.textStrong}
          />
        </View>
        <Text style={styles.label}>Supplement reminders</Text>
      </View>
      {status === "needs_permission" ? (
        <AppButton
          label="Allow"
          variant="overlay"
          size="sm"
          onPress={() => runUpdate(requestSupplementReminderPermission)}
          disabled={isUpdating}
          accessibilityLabel="Allow notifications for supplement reminders"
          textStyle={styles.actionButtonText}
        />
      ) : null}
      {status === "blocked" ? (
        <AppButton
          label="Open settings"
          variant="overlay"
          size="sm"
          onPress={openPhoneSettings}
          accessibilityLabel="Notifications are blocked. Open settings"
          accessibilityHint="Opens SUPPRO in your phone's settings to allow notifications"
          textStyle={styles.actionButtonText}
        />
      ) : null}
      <View style={styles.switchWrap}>
        <Switch
          accessibilityLabel="Supplement reminders"
          value={reminderState.enabled}
          onValueChange={(value) =>
            runUpdate(() => setSupplementRemindersEnabled(value))
          }
          disabled={!isReady || isUpdating}
          trackColor={SWITCH_TRACK_COLORS}
          thumbColor="#FFFFFF"
          ios_backgroundColor={SWITCH_TRACK_COLORS.false}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  iconShell: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.accentSoft,
  },
  label: {
    flex: 1,
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  // Exo draws its letters a little below the centre of the line, so the
  // switch is nudged down to sit level with the label (layout unchanged). On
  // a wrapper: iOS ignores the transform on the native switch itself.
  switchWrap: {
    transform: [{ translateY: 0 }],
  },
  actionButtonText: {
    fontSize: 13,
  },
});
