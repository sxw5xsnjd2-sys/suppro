import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import Ionicons from "@expo/vector-icons/Ionicons";
import { EvidenceStatusDot, PrimaryCard } from "@/components/common/ui";
import { STACK_ITEM_TYPES } from "@/features/stacks/stackPolicy";
import { appTheme, spacing, typography } from "@/theme";

function getItemMeta(item) {
  if (item.brand) return item.brand;
  if (item.type === STACK_ITEM_TYPES.ACTIVE_INGREDIENT) return "Active ingredient";
  if (item.type === STACK_ITEM_TYPES.CUSTOM) return "Custom supplement";
  return "";
}

export function PublicStackItemRow({ item, onPress }) {
  const [imageFailed, setImageFailed] = useState(false);
  const meta = getItemMeta(item);
  const showImage = Boolean(item.imageUrl) && !imageFailed;
  const evidenceType =
    item.type === STACK_ITEM_TYPES.ACTIVE_INGREDIENT
      ? "Active ingredient evidence"
      : "Overall evidence";
  const ratingLabel = Number.isFinite(item.evidenceScore)
    ? `${item.evidenceScore} out of 100`
    : "Not rated";

  return (
    <PrimaryCard
      accessible
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={[item.name, meta, ratingLabel].filter(Boolean).join(". ")}
      accessibilityHint={onPress ? "Opens product details" : undefined}
      onPress={onPress}
      style={styles.card}
    >
      <View style={styles.row}>
        <View style={styles.imageFrame}>
          {showImage ? (
            <Image
              source={{ uri: item.imageUrl }}
              style={styles.image}
              contentFit="contain"
              cachePolicy="memory-disk"
              recyclingKey={`${item.key}:${item.imageUrl}`}
              onError={() => setImageFailed(true)}
            />
          ) : (
            <Ionicons
              name="nutrition-outline"
              size={20}
              color={appTheme.colors.textSecondary}
            />
          )}
        </View>
        <View style={styles.copy}>
          <Text style={styles.name} numberOfLines={2}>
            {item.name}
          </Text>
          {meta ? (
            <Text style={styles.meta} numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
        </View>
        <View style={styles.evidence}>
          <EvidenceStatusDot
            score={item.evidenceScore}
            evidenceType={evidenceType}
          />
          <Text style={styles.evidenceText}>{ratingLabel}</Text>
        </View>
        {onPress ? (
          <Ionicons
            name="chevron-forward"
            size={16}
            color={appTheme.colors.textSecondary}
          />
        ) : null}
      </View>
    </PrimaryCard>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  imageFrame: {
    width: 48,
    height: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  image: {
    width: "100%",
    height: "100%",
  },
  copy: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textPrimary,
  },
  meta: {
    marginTop: 3,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  evidence: {
    alignItems: "flex-end",
    gap: spacing.xs,
  },
  evidenceText: {
    fontSize: 11,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
});
