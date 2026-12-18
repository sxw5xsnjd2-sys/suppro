import React from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { appTheme, colors, typography } from "@/theme";

export function formatDisplayDate(isoDate) {
  const [year, month, day] = String(isoDate || "").split("-").map(Number);
  const d = new Date(year || 1970, (month || 1) - 1, day || 1);
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

function CloseIcon({ size = 14, color: c = colors.text.primary }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 14 14" fill="none">
      <Path
        d="M1 1l12 12M13 1L1 13"
        stroke={c}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </Svg>
  );
}

// The bottom sheet every health entry form opens in.
export function EntrySheet({ visible, title, subtitle, onClose, children }) {
  const insets = useSafeAreaInsets();
  const largeText = useLargeText();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Pressable accessible={false} style={styles.backdrop} onPress={onClose} />

        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom + 16, 28) }]}>
          <View style={styles.handle} />

          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={styles.metricLabel} numberOfLines={largeText ? undefined : 1}>{title}</Text>
              <Text style={styles.dateLabel}>{subtitle}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.7 }]}
              accessibilityLabel="Close"
            >
              <CloseIcon />
            </Pressable>
          </View>

          <View style={styles.divider} />

          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.body}
          >
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export const entrySheetStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: appTheme.modal.scrim,
  },
  sheet: {
    backgroundColor: appTheme.colors.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: "92%",
    paddingTop: 12,
    paddingHorizontal: 20,
    shadowColor: "#1E2C4A",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 16,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: appTheme.colors.borderSubtle,
    alignSelf: "center",
    marginBottom: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  headerText: {
    flex: 1,
    marginRight: 12,
  },
  metricLabel: {
    fontFamily: typography.fontFamily.headingBlack,
    fontSize: 24,
    color: colors.text.primary,
    letterSpacing: -0.6,
    lineHeight: 28,
  },
  dateLabel: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    color: colors.text.secondary,
    marginTop: 3,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: appTheme.colors.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border.subtle,
    marginBottom: 18,
  },
  body: {
    gap: 18,
    paddingBottom: 8,
  },
  section: {
    gap: 8,
  },
  inputLabel: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 13,
    color: colors.text.secondary,
    letterSpacing: -0.1,
  },
  scoreHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  scoreBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1.5,
  },
  scoreBadgeText: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 13,
  },
  scoreGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  scoreBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: appTheme.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border.subtle,
    alignItems: "center",
    justifyContent: "center",
  },
  scoreBtnText: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 15,
    color: colors.text.primary,
  },
  scoreBtnTextActive: {
    color: "#FFFFFF",
  },
  scoreRangeLabels: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 2,
  },
  scoreRangeLabel: {
    fontFamily: typography.fontFamily.body,
    fontSize: 11,
    color: colors.text.muted,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  inputFlex: {
    flex: 1,
  },
  input: {
    backgroundColor: appTheme.colors.surfaceMuted,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontFamily: typography.fontFamily.body,
    fontSize: 15,
    color: colors.text.primary,
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  textarea: {
    minHeight: 100,
    textAlignVertical: "top",
    paddingTop: 12,
  },
  noteArea: {
    minHeight: 72,
    textAlignVertical: "top",
    paddingTop: 12,
  },
  bpSlash: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 18,
    color: colors.text.muted,
  },
  unitPill: {
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: appTheme.colors.surfaceAccent,
    borderWidth: 1,
    borderColor: colors.border.subtle,
    justifyContent: "center",
  },
  unitPillText: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 13,
    color: colors.text.secondary,
  },
  errorText: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    color: "#C0392B",
    marginTop: -6,
  },
  saveBtn: {
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  saveBtnText: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 15,
    letterSpacing: -0.2,
  },
});

const styles = entrySheetStyles;
