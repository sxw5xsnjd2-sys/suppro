import React, { useMemo, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text, TextInput } from "@/components/common/ui/AppText";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Circle } from "react-native-svg";
import {
  AppBackdrop,
  AppButton,
  PrimaryCard,
} from "@/components/common/ui";
import { appTheme, shadows, spacing, typography } from "@/theme";
import { useHealthStore } from "@/features/health/store";
import {
  INPUT_ARCHETYPES,
  PRESET_METRICS,
  normalizeMetric,
} from "@/features/health/metricDefinitions";
import { GROUP_ACCENTS } from "@/features/health/groupAccents";
import { IS_APPLE_HEALTH_SUPPORTED_PLATFORM } from "@/features/health/platform";
import { MetricGlyph } from "./MetricGlyph";

const GROUP_ORDER = [
  "Recovery",
  "Training",
  "Daily wellbeing",
  "Cognition",
  "Load",
  "Symptoms",
  "Hormones",
  "Measurements",
];

function archetypeLabel(inputArchetype) {
  if (inputArchetype === INPUT_ARCHETYPES.DURATION) return "Duration";
  if (inputArchetype === INPUT_ARCHETYPES.SCORE_1_10) return "Score";
  if (inputArchetype === INPUT_ARCHETYPES.PRESSURE_1_10) return "Pressure";
  if (inputArchetype === INPUT_ARCHETYPES.SEVERITY_0_10) return "Severity";
  if (inputArchetype === INPUT_ARCHETYPES.NUMERIC_FREE) return "Measurement";
  return "Metric";
}

function AppleHealthBadge() {
  return (
    <View style={styles.healthBadge}>
      <Svg width={9} height={9} viewBox="0 0 16 16">
        <Path
          d="M8 14S2 10 2 6.5C2 4.6 3.4 3 5.2 3 6.4 3 7.4 3.6 8 4.6 8.6 3.6 9.6 3 10.8 3 12.6 3 14 4.6 14 6.5 14 10 8 14 8 14z"
          fill="#E83E5C"
        />
      </Svg>
      <Text style={styles.healthBadgeText}>HEALTH</Text>
    </View>
  );
}

function SearchIcon() {
  return (
    <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
      <Circle cx="7" cy="7" r="4.5" stroke={appTheme.input.icon} strokeWidth={1.8} />
      <Path d="M10.5 10.5L13.5 13.5" stroke={appTheme.input.icon} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

function GroupHeader({ name, on, total }) {
  const largeText = useLargeText();
  const accent = GROUP_ACCENTS[name] ?? GROUP_ACCENTS.Measurements;
  return (
    <View style={[styles.groupHeader, largeText && styles.groupHeaderLarge]}>
      <View style={styles.groupHeaderLeft}>
        <View style={[styles.groupDot, { backgroundColor: accent.tint }]} />
        <Text style={styles.groupName}>{name}</Text>
      </View>
      <View style={[styles.groupCountPill, on > 0 && styles.groupCountPillActive]}>
        <Text style={[styles.groupCount, on > 0 && styles.groupCountActive]}>
          {on}/{total}
        </Text>
      </View>
    </View>
  );
}

function MetricPill({ enabled }) {
  return (
    <View style={[styles.pill, enabled ? styles.pillEnabled : styles.pillDisabled]}>
      {enabled ? (
        <Svg width={11} height={11} viewBox="0 0 16 16" fill="none">
          <Path
            d="M3 8.5l3 3 7-7"
            stroke="#fff"
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      ) : null}
      <Text style={[styles.pillText, enabled ? styles.pillTextEnabled : styles.pillTextDisabled]}>
        {enabled ? "Added" : "Add"}
      </Text>
    </View>
  );
}

function MetricRow({ metric, enabled, onToggle, showBorder }) {
  const largeText = useLargeText();
  const accent = GROUP_ACCENTS[metric.group] ?? GROUP_ACCENTS.Measurements;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${metric.label}. ${metric.description ?? ""}`}
      accessibilityHint={
        enabled ? "Removes this metric from Health" : "Adds this metric to Health"
      }
      accessibilityState={{ selected: enabled }}
      onPress={onToggle}
      style={({ pressed }) => [
        styles.metricRow,
        largeText && styles.metricRowStacked,
        showBorder && styles.metricRowBorder,
        pressed && styles.metricRowPressed,
      ]}
    >
      <View style={[styles.iconCircle, { backgroundColor: accent.soft }]}>
        <MetricGlyph metricKey={metric.key} size={18} color={accent.tint} />
      </View>

      <View style={[styles.metricCopy, largeText && styles.metricCopyStacked]}>
        <View style={styles.labelRow}>
          <Text style={styles.metricLabel}>{metric.label}</Text>
          {IS_APPLE_HEALTH_SUPPORTED_PLATFORM && metric.appleHealthSupported ? (
            <AppleHealthBadge />
          ) : null}
        </View>
        <Text numberOfLines={largeText ? undefined : 2} style={styles.metricDescription}>
          {metric.description}
        </Text>
        <Text style={[styles.archetypeLabel, { color: accent.tint }]}>
          {archetypeLabel(metric.inputArchetype)}
        </Text>
      </View>

      <MetricPill enabled={enabled} />
    </Pressable>
  );
}

export function AddMetricModal({ visible, onClose }) {
  const insets = useSafeAreaInsets();
  const addMetric = useHealthStore((s) => s.addMetric);
  const enableMetric = useHealthStore((s) => s.enableMetric);
  const disableMetric = useHealthStore((s) => s.disableMetric);
  const metrics = useHealthStore((s) => s.metrics);

  const [query, setQuery] = useState("");
  const existingByKey = useMemo(() => {
    const map = new Map();
    (metrics ?? [])
      .map((m) => normalizeMetric(m))
      .filter(Boolean)
      .forEach((m) => map.set(m.key, m));
    return map;
  }, [metrics]);

  const enabledCount = useMemo(
    () => Array.from(existingByKey.values()).filter((x) => x.enabled).length,
    [existingByKey]
  );

  const groupStats = useMemo(() => {
    const map = new Map();
    PRESET_METRICS.forEach((m) => {
      const e = map.get(m.group) ?? { on: 0, total: 0 };
      e.total += 1;
      if (existingByKey.get(m.key)?.enabled) e.on += 1;
      map.set(m.group, e);
    });
    return map;
  }, [existingByKey]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PRESET_METRICS.filter((m) => {
      if (!q) return true;
      return [m.label, m.shortLabel, m.description, m.group, archetypeLabel(m.inputArchetype)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [query]);

  const grouped = useMemo(() => {
    const map = new Map(GROUP_ORDER.map((g) => [g, []]));
    filtered.forEach((m) => {
      if (!map.has(m.group)) map.set(m.group, []);
      map.get(m.group).push(m);
    });
    return Array.from(map.entries()).filter(([, items]) => items.length > 0);
  }, [filtered]);

  const toggleMetric = (metric) => {
    const existing = existingByKey.get(metric.key);
    if (existing?.enabled) return disableMetric(metric.key);
    if (existing) return enableMetric(metric.key);
    addMetric({ ...metric, enabled: true });
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.container}>
        <AppBackdrop />
        <View style={[styles.inner, { paddingTop: insets.top + appTheme.header.topInsetOffset }]}>
          {/* Header */}
          <View style={styles.headerTopRow}>
            <AppButton
              onPress={onClose}
              variant="overlay"
              size="icon"
              accessibilityLabel="Close metric picker"
            >
              <Svg width={14} height={14} viewBox="0 0 16 16" fill="none">
                <Path d="M4 4l8 8M12 4l-8 8" stroke={appTheme.colors.textStrong} strokeWidth={2} strokeLinecap="round" />
              </Svg>
            </AppButton>
          </View>
          <Text style={styles.title}>PICK METRICS</Text>
          <Text style={styles.subtitle}>Choose the daily inputs you log on Health.</Text>

          {/* Summary */}
          <PrimaryCard variant="accent" style={styles.summaryCard}>
            <View style={styles.summaryCountCircle}>
              <Text style={styles.summaryCount}>{enabledCount}</Text>
            </View>
            <View style={styles.summaryCopy}>
              <Text style={styles.summaryTitle}>
                {enabledCount === 1 ? "Metric on Health" : "Metrics on Health"}
              </Text>
              <Text style={styles.summaryBody}>
                Tap any metric to add or remove it.
              </Text>
            </View>
          </PrimaryCard>

          {/* Search */}
          <View style={styles.searchField}>
            <SearchIcon />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search metrics"
              placeholderTextColor={appTheme.input.placeholder}
              accessibilityLabel="Search metrics"
              style={styles.searchInput}
            />
            {query.length > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear metric search"
                onPress={() => setQuery("")}
                style={styles.searchClear}
                hitSlop={12}
              >
                <Text style={styles.searchClearText}>×</Text>
              </Pressable>
            )}
          </View>

          {/* Grouped list */}
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            style={styles.scroll}
            contentContainerStyle={[
              styles.scrollContent,
              { paddingBottom: insets.bottom + spacing.xl },
            ]}
          >
            {grouped.map(([groupName, items]) => {
              const stats = groupStats.get(groupName) ?? { on: 0, total: 0 };
              return (
                <View key={groupName} style={styles.group}>
                  <GroupHeader name={groupName} on={stats.on} total={stats.total} />
                  <PrimaryCard style={styles.groupCard}>
                    {items.map((m, index) => (
                      <MetricRow
                        key={m.key}
                        metric={m}
                        enabled={existingByKey.get(m.key)?.enabled === true}
                        onToggle={() => toggleMetric(m)}
                        showBorder={index < items.length - 1}
                      />
                    ))}
                  </PrimaryCard>
                </View>
              );
            })}

            {grouped.length === 0 && (
              <PrimaryCard style={styles.emptyState}>
                <Text style={styles.emptyTitle}>No metrics found</Text>
                <Text style={styles.emptyBody}>Try a symptom, score, or measurement.</Text>
              </PrimaryCard>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: appTheme.screen.background,
  },
  inner: {
    flex: 1,
    paddingHorizontal: appTheme.screen.sidePadding,
  },
  // Header: the same layout as the Me sub-pages.
  headerTopRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginBottom: 10,
  },
  title: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 24,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.7,
  },
  subtitle: {
    fontFamily: typography.fontFamily.body,
    fontSize: 14,
    color: appTheme.colors.textBody,
    marginTop: 6,
    marginBottom: spacing.md,
  },
  // Summary
  summaryCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    marginBottom: 12,
  },
  summaryCountCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.surface,
    ...shadows.floating,
  },
  summaryCount: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 20,
    color: appTheme.colors.accentInk,
    letterSpacing: -0.4,
  },
  summaryCopy: {
    flex: 1,
    minWidth: 0,
  },
  summaryTitle: {
    fontFamily: typography.fontFamily.headingSemiBold,
    fontSize: 15,
    color: appTheme.colors.textPrimary,
  },
  summaryBody: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    color: appTheme.colors.textBody,
    lineHeight: 18,
    marginTop: 1,
  },
  // Search: the floating white pill from the Search tab.
  searchField: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: 999,
    backgroundColor: appTheme.colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
    ...shadows.floating,
    marginBottom: 4,
  },
  searchInput: {
    flex: 1,
    fontFamily: typography.fontFamily.body,
    fontSize: 15,
    lineHeight: 20,
    color: appTheme.colors.textPrimary,
    paddingVertical: 0,
  },
  searchClear: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: appTheme.colors.iconSurfaceMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  searchClearText: {
    color: appTheme.colors.textStrong,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 15,
    marginTop: -1,
  },
  // Scroll content
  scroll: {
    flex: 1,
    marginHorizontal: -appTheme.screen.sidePadding,
  },
  scrollContent: {
    paddingHorizontal: appTheme.screen.sidePadding,
    paddingTop: spacing.md,
  },
  // Group
  group: {
    marginBottom: spacing.lg,
  },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    marginBottom: 10,
  },
  groupHeaderLarge: {
    flexWrap: "wrap",
    gap: 4,
  },
  groupHeaderLeft: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  groupDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  groupName: {
    flexShrink: 1,
    fontFamily: typography.fontFamily.heading,
    fontSize: 13,
    color: appTheme.colors.textPrimary,
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  groupCountPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: appTheme.colors.surfaceOverlay,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccentSoft,
  },
  groupCountPillActive: {
    backgroundColor: appTheme.colors.accentSoft,
    borderColor: appTheme.colors.borderAccent,
  },
  groupCount: {
    fontFamily: typography.fontFamily.monoMedium,
    fontSize: 11,
    color: appTheme.colors.textSecondary,
    letterSpacing: 0.4,
  },
  groupCountActive: {
    color: appTheme.colors.accentInk,
  },
  groupCard: {
    paddingHorizontal: 0,
    paddingVertical: 0,
    overflow: "hidden",
  },
  // Metric row
  metricRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
  // Large text: the icon, words and button stack.
  metricRowStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  metricCopyStacked: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: "auto",
    alignSelf: "stretch",
  },
  metricRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: appTheme.colors.borderSubtle,
  },
  metricRowPressed: {
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  metricCopy: {
    flex: 1,
    minWidth: 0,
  },
  labelRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginBottom: 2,
  },
  metricLabel: {
    flexShrink: 1,
    fontFamily: typography.fontFamily.bodySemiBold,
    fontSize: 15,
    color: appTheme.colors.textStrong,
    lineHeight: 20,
  },
  metricDescription: {
    fontFamily: typography.fontFamily.body,
    fontSize: 12.5,
    color: appTheme.colors.textSecondary,
    lineHeight: 17,
  },
  archetypeLabel: {
    marginTop: 5,
    fontFamily: typography.fontFamily.heading,
    fontSize: 10,
    textTransform: "uppercase",
    letterSpacing: 0.8,
  },
  // Pill
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minWidth: 72,
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  pillEnabled: {
    backgroundColor: appTheme.colors.accentInk,
    ...shadows.floating,
  },
  pillDisabled: {
    backgroundColor: appTheme.colors.accentSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
  },
  pillText: {
    fontFamily: typography.fontFamily.headingSemiBold,
    fontSize: 12.5,
  },
  pillTextEnabled: {
    color: "#FFFFFF",
  },
  pillTextDisabled: {
    color: appTheme.colors.accentInk,
  },
  // Apple Health badge
  healthBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "#FDEBEF",
  },
  healthBadgeText: {
    fontFamily: typography.fontFamily.monoMedium,
    fontSize: 9,
    fontWeight: "600",
    letterSpacing: 0.4,
    color: "#B83A53",
    lineHeight: 12,
  },
  // Empty state
  emptyState: {
    alignItems: "center",
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
  },
  emptyTitle: {
    fontFamily: typography.fontFamily.headingSemiBold,
    fontSize: 17,
    color: appTheme.colors.textPrimary,
  },
  emptyBody: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    color: appTheme.colors.textBody,
    marginTop: 4,
  },
});
