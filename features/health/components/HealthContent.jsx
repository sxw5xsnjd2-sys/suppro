import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import { useRouter } from "expo-router";
import {
  EmptyStateCard,
  PrimaryCard,
  SectionTitle,
} from "@/components/common/ui";
import { appTheme, spacing, typography } from "@/theme";
import {
  INPUT_ARCHETYPES,
  PRESET_METRICS_BY_KEY,
  isPresetMetricKey,
  normalizeMetric,
} from "@/features/health/metricDefinitions";
import { useHealthStore } from "@/features/health/store";
import { getEffectiveEntries } from "@/features/health/selectors";
import { getCalculationEntries, todayDateKey } from "@/features/health/entries";
import {
  AddMetricPlaceholder,
  FullMetricCard,
  HalfMetricCard,
} from "@/features/health/components/HealthInlineMetricCard";
import { IS_APPLE_HEALTH_SUPPORTED_PLATFORM } from "@/features/health/platform";

function formatHeaderDate() {
  return new Date().toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

function latestEntryForDate(entries, date) {
  const filtered = (entries ?? []).filter((e) => e.date === date);
  return filtered.sort((a, b) => String(a.id).localeCompare(String(b.id))).pop() ?? null;
}

function isScaleArchetype(metric) {
  return (
    metric.inputArchetype === INPUT_ARCHETYPES.SCORE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.PRESSURE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.SEVERITY_0_10
  );
}

function buildDisplayRows(enabledMetrics) {
  const rows = [];
  let halfBuffer = [];

  for (const metric of enabledMetrics) {
    if (isScaleArchetype(metric)) {
      halfBuffer.push(metric);
      if (halfBuffer.length === 2) {
        rows.push({ type: "halves", metrics: [...halfBuffer], showAdd: false });
        halfBuffer = [];
      }
    } else {
      if (halfBuffer.length > 0) {
        rows.push({ type: "halves", metrics: [...halfBuffer], showAdd: false });
        halfBuffer = [];
      }
      rows.push({ type: "full", metric });
    }
  }

  if (halfBuffer.length === 1) {
    rows.push({ type: "halves", metrics: halfBuffer, showAdd: true });
  } else if (halfBuffer.length === 0) {
    rows.push({ type: "halves", metrics: [], showAdd: true });
  } else {
    rows.push({ type: "halves", metrics: halfBuffer, showAdd: false });
    rows.push({ type: "halves", metrics: [], showAdd: true });
  }

  return rows;
}

function IOSHealthConnectionCtaSlot() {
  const { IOSHealthConnectionCta } = require(
    "@/features/health/components/IOSHealthConnectionCta"
  );

  return <IOSHealthConnectionCta />;
}

// The day's highlight, on the brand gradient like Home's AI summary.
function TodayCard({ loggedCount, totalCount }) {
  const largeText = useLargeText();
  const progress = totalCount ? Math.min(loggedCount / totalCount, 1) : 0;
  const summary =
    loggedCount === totalCount
      ? "Everything logged for today"
      : `${loggedCount} of ${totalCount} metrics logged`;

  return (
    <PrimaryCard variant="accent" style={styles.todayCard}>
      <Text style={styles.todayEyebrow}>{formatHeaderDate()}</Text>
      <View style={[styles.todayHeadline, largeText && styles.wrappedRow]}>
        <Text style={styles.todayTitle}>Today</Text>
        <Text
          style={styles.todayCount}
          accessibilityLabel={`${loggedCount} of ${totalCount} metrics logged today`}
        >
          {loggedCount}
          <Text style={styles.todayCountTotal}>/{totalCount}</Text>
        </Text>
      </View>
      <View
        style={styles.progressTrack}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
      </View>
      <View style={[styles.todayFooter, largeText && styles.stacked]}>
        <Text
          style={[styles.todaySummary, largeText && styles.ownLine]}
          numberOfLines={largeText ? undefined : 1}
        >
          {summary}
        </Text>
        {IS_APPLE_HEALTH_SUPPORTED_PLATFORM ? (
          <IOSHealthConnectionCtaSlot />
        ) : (
          <Text style={styles.manualOnlyLabel}>Manual tracking</Text>
        )}
      </View>
    </PrimaryCard>
  );
}

export function HealthContent({ requireSubscriptionAccess, onAddMetric }) {
  const router = useRouter();
  const largeText = useLargeText();

  const effectiveEntries = useHealthStore((state) => getEffectiveEntries(state));
  const metrics = useHealthStore((state) => state.metrics);
  const setLatestScore = useHealthStore((state) => state.setLatestScore);

  const today = todayDateKey();

  const normalizedMetrics = useMemo(() => {
    const currentMetrics = new Map(
      (metrics ?? [])
        .map((m) => normalizeMetric(m))
        .filter(Boolean)
        .map((m) => [m.key, m])
    );
    Object.values(PRESET_METRICS_BY_KEY).forEach((preset) => {
      if (!currentMetrics.has(preset.key)) return;
      currentMetrics.set(preset.key, {
        ...preset,
        ...currentMetrics.get(preset.key),
      });
    });
    return Array.from(currentMetrics.values());
  }, [metrics]);

  const enabledMetrics = useMemo(
    () =>
      normalizedMetrics
        .filter((m) => m.enabled && isPresetMetricKey(m.key))
        .sort((a, b) => {
          if (a.key === "sleep") return -1;
          if (b.key === "sleep") return 1;
          return String(a.group || "").localeCompare(String(b.group || ""));
        }),
    [normalizedMetrics]
  );

  const entriesByMetric = useMemo(() => {
    const next = new Map();
    enabledMetrics.forEach((m) => {
      const metricEntries = (effectiveEntries ?? [])
        .filter((e) => e.type === m.key)
        .sort((a, b) => a.date.localeCompare(b.date));
      next.set(m.key, metricEntries);
    });
    return next;
  }, [effectiveEntries, enabledMetrics]);

  const loggedTodayCount = useMemo(
    () =>
      enabledMetrics.filter((m) =>
        (entriesByMetric.get(m.key) ?? []).some((e) => e.date === today)
      ).length,
    [enabledMetrics, entriesByMetric, today]
  );

  const displayRows = useMemo(() => buildDisplayRows(enabledMetrics), [enabledMetrics]);

  const getScoreValue = (metric) => {
    const todayEntry = latestEntryForDate(entriesByMetric.get(metric.key), today);
    const logged = todayEntry ? Number(todayEntry.value) : NaN;
    return Number.isFinite(logged) ? logged : metric.defaultValue ?? metric.min ?? 0;
  };

  const handleScoreChange = (metric, value) => {
    if (!requireSubscriptionAccess("health_metric_entry")) {
      return;
    }

    setLatestScore({ type: metric.key, value, date: todayDateKey() });
  };

  const openMetricDetail = (metric) => {
    if (!requireSubscriptionAccess("health_metric_detail")) {
      return;
    }

    router.push(`/health/${metric.key}`);
  };

  if (enabledMetrics.length === 0) {
    return (
      <EmptyStateCard
        title="Track what your stack changes"
        description="Pick a few daily metrics, then log them here alongside your supplement routine."
        actionLabel="Pick metrics to track"
        onActionPress={onAddMetric}
      />
    );
  }

  return (
    <>
      <TodayCard loggedCount={loggedTodayCount} totalCount={enabledMetrics.length} />

      <SectionTitle
        title="Your metrics"
        subtitle="Tap any metric for trends and history"
        style={styles.sectionTitle}
      />

      <View style={styles.feed}>
        {displayRows.map((row, rowIndex) => {
          if (row.type === "full") {
            const m = row.metric;
            const entries = getCalculationEntries(m, entriesByMetric.get(m.key));
            const todayEntry = latestEntryForDate(entries, today);
            return (
              <FullMetricCard
                key={m.key}
                metric={m}
                todayEntry={todayEntry}
                entries={entries}
                onPress={() => openMetricDetail(m)}
              />
            );
          }

          if (row.type === "halves") {
            const key = `halves-${rowIndex}`;
            return (
              <View key={key} style={[styles.halfRow, largeText && styles.stackedCards]}>
                {row.metrics.map((m) => {
                  const entries = entriesByMetric.get(m.key) ?? [];
                  return (
                    <HalfMetricCard
                      key={m.key}
                      metric={m}
                      entries={entries}
                      value={getScoreValue(m)}
                      onValueChange={(v) => handleScoreChange(m, v)}
                      onPress={() => openMetricDetail(m)}
                    />
                  );
                })}
                {row.showAdd && <AddMetricPlaceholder onPress={onAddMetric} />}
              </View>
            );
          }

          return null;
        })}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  todayCard: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.sm,
  },
  todayEyebrow: {
    fontSize: 12,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.accentInk,
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  todayHeadline: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  todayTitle: {
    fontSize: 26,
    lineHeight: 32,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.6,
  },
  todayCount: {
    fontSize: 26,
    lineHeight: 32,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.6,
  },
  todayCountTotal: {
    fontSize: 16,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textSecondary,
    letterSpacing: 0,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: "rgba(255,255,255,0.7)",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: appTheme.colors.accentInk,
  },
  todayFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    marginTop: 2,
  },
  todaySummary: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.colors.textBody,
  },
  manualOnlyLabel: {
    fontFamily: typography.fontFamily.bodyMedium,
    fontSize: 12,
    color: appTheme.colors.textSecondary,
  },
  sectionTitle: {
    marginTop: spacing.xs,
  },
  feed: {
    gap: 12,
  },
  halfRow: {
    flexDirection: "row",
    gap: 12,
  },
  // Large text sizes: one under the other instead of side by side.
  wrappedRow: {
    flexWrap: "wrap",
  },
  stacked: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  stackedCards: {
    flexDirection: "column",
  },
  ownLine: {
    flex: undefined,
  },
});
