import React from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { AppButton, PrimaryCard } from "@/components/common/ui";
import { appTheme, typography } from "@/theme";

export function PremiumLockedCard({
  body,
  onOpenPremium,
  title = "Premium required",
  actionLabel = "Open Premium",
  style,
}) {
  return (
    <PrimaryCard style={[styles.lockedCard, style]}>
      <Text style={styles.lockedTitle}>{title}</Text>
      <Text style={styles.lockedBody}>{body}</Text>
      <View style={styles.lockedActions}>
        <AppButton
          label={actionLabel}
          variant="primary"
          onPress={onOpenPremium}
        />
      </View>
    </PrimaryCard>
  );
}

const styles = StyleSheet.create({
  lockedCard: {
    paddingHorizontal: 20,
    paddingVertical: 22,
    gap: 14,
  },
  lockedTitle: {
    color: appTheme.colors.textPrimary,
    fontSize: 20,
    lineHeight: 24,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  lockedBody: {
    color: appTheme.colors.textBody,
    fontSize: 14,
    lineHeight: 21,
    fontFamily: typography.fontFamily.body,
  },
  lockedActions: {
    gap: 10,
  },
});
