import React from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  AppButton,
  AppModalSurface,
  SectionTitle,
} from "@/components/common/ui";
import { appTheme, spacing, typography } from "@/theme";

// A list rather than an Alert: Android alerts show at most three buttons.
export function ReportReasonSheet({ visible, title, reasons, onSelect, onCancel }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <AppModalSurface cardStyle={styles.card} contentStyle={styles.content}>
        <SectionTitle
          title={title}
          subtitle="What's wrong with this profile? Reports are private."
          titleStyle={styles.title}
          subtitleStyle={styles.subtitle}
        />

        <View style={styles.list}>
          {reasons.map((reason, index) => (
            <Pressable
              key={reason.value}
              accessibilityRole="button"
              accessibilityLabel={reason.label}
              onPress={() => onSelect(reason.value)}
              style={({ pressed }) => [
                styles.row,
                index < reasons.length - 1 && styles.rowBorder,
                pressed && styles.rowPressed,
              ]}
            >
              <Text style={styles.rowLabel}>{reason.label}</Text>
              <Ionicons
                name="chevron-forward"
                size={18}
                color={appTheme.colors.textSecondary}
              />
            </Pressable>
          ))}
        </View>

        <AppButton
          label="Cancel"
          variant="overlay"
          onPress={onCancel}
          style={styles.cancelButton}
          textStyle={styles.cancelText}
        />
      </AppModalSurface>
    </Modal>
  );
}

const styles = StyleSheet.create({
  content: {
    maxWidth: 460,
  },
  card: {
    width: "100%",
    paddingBottom: spacing.lg,
  },
  title: {
    fontSize: 24,
    fontFamily: typography.fontFamily.heading,
    letterSpacing: -0.6,
    color: appTheme.colors.textPrimary,
  },
  subtitle: {
    marginTop: 4,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  list: {
    marginTop: spacing.md,
    borderRadius: appTheme.card.radius,
    borderWidth: 1,
    borderColor: appTheme.colors.borderSubtle,
    overflow: "hidden",
  },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  rowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: appTheme.colors.borderSubtle,
  },
  rowPressed: {
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  rowLabel: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  cancelButton: {
    minHeight: 48,
    borderRadius: 18,
    marginTop: spacing.lg,
    borderWidth: 1,
    borderColor: appTheme.colors.borderSubtle,
  },
  cancelText: {
    color: appTheme.colors.textStrong,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
});
