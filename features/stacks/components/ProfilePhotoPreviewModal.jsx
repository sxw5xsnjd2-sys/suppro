import React from "react";
import { ActivityIndicator, Modal, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import {
  AppButton,
  AppModalSurface,
  SectionTitle,
} from "@/components/common/ui";
import { ProfileAvatar } from "@/features/stacks/components/ProfileAvatar";
import { appTheme, spacing, typography } from "@/theme";

const PREVIEW_SIZE = 160;

// Shows the cropped photo as it will appear before anything is uploaded.
export function ProfilePhotoPreviewModal({
  visible,
  photoUri,
  username,
  saving = false,
  errorMessage = "",
  onSave,
  onChooseAnother,
  onCancel,
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={saving ? undefined : onCancel}
    >
      <AppModalSurface cardStyle={styles.card} contentStyle={styles.content}>
        <SectionTitle
          title="Profile picture"
          subtitle="This is how your photo will appear."
          titleStyle={styles.title}
          subtitleStyle={styles.subtitle}
        />

        <View style={styles.previewWrap}>
          <ProfileAvatar username={username} imageUrl={photoUri} size={PREVIEW_SIZE} />
        </View>

        <Text style={styles.note}>
          Premium members can see it while your profile is public. Please follow
          the Community Guidelines.
        </Text>

        {errorMessage ? (
          <Text style={styles.error} accessibilityRole="alert">
            {errorMessage}
          </Text>
        ) : null}

        <View style={styles.actions}>
          <AppButton
            variant="accent"
            disabled={saving}
            onPress={onSave}
            accessibilityLabel={saving ? "Saving profile picture" : "Save photo"}
            accessibilityState={{ disabled: saving, busy: saving }}
            style={styles.actionButton}
          >
            {saving ? (
              <View style={styles.savingRow}>
                <ActivityIndicator color={appTheme.colors.textStrong} />
                <Text style={styles.actionText}>Saving…</Text>
              </View>
            ) : (
              <Text style={styles.actionText}>Save photo</Text>
            )}
          </AppButton>
          <View style={styles.secondaryRow}>
            <AppButton
              label="Choose another"
              variant="overlay"
              disabled={saving}
              onPress={onChooseAnother}
              style={[styles.actionButton, styles.secondaryButton]}
              textStyle={styles.actionText}
            />
            <AppButton
              label="Cancel"
              variant="overlay"
              disabled={saving}
              onPress={onCancel}
              style={[styles.actionButton, styles.secondaryButton]}
              textStyle={styles.cancelText}
            />
          </View>
        </View>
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
  },
  title: {
    fontSize: 26,
    fontFamily: typography.fontFamily.heading,
    letterSpacing: -0.7,
    color: appTheme.colors.textPrimary,
  },
  subtitle: {
    marginTop: 4,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  previewWrap: {
    alignItems: "center",
    marginTop: spacing.lg,
  },
  note: {
    marginTop: spacing.md,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
    textAlign: "center",
  },
  error: {
    marginTop: spacing.sm,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.colors.danger,
    textAlign: "center",
  },
  actions: {
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  actionButton: {
    minHeight: 48,
    borderRadius: 24,
  },
  secondaryRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  secondaryButton: {
    flex: 1,
    paddingHorizontal: spacing.sm,
    borderWidth: 1,
    borderColor: appTheme.colors.borderSubtle,
  },
  savingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  actionText: {
    color: appTheme.colors.textStrong,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  cancelText: {
    color: appTheme.colors.textSecondary,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
});
