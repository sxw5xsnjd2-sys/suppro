import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useLocalSearchParams } from "expo-router";
import Svg, { Path } from "react-native-svg";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import {
  AppButton,
  EmptyStateCard,
  PrimaryCard,
  SectionTitle,
  SegmentedControl,
} from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import { appTheme, spacing, typography } from "@/theme";
import {
  BLOOD_PRESSURE_METRIC_KEY,
  INPUT_ARCHETYPES,
  MANUAL_ENTRY_SOURCE,
  PRESET_METRICS_BY_KEY,
  formatMetricValue,
  normalizeBloodPressureValue,
  normalizeMetric,
} from "@/features/health/metricDefinitions";
import { useHealthStore } from "@/features/health/store";
import { getEffectiveEntries } from "@/features/health/selectors";
import { accentForMetric } from "@/features/health/groupAccents";
import { InlineScoreSlider } from "@/features/health/components/InlineScoreSlider";
import { MetricDetailChart } from "@/features/health/components/MetricDetailChart";
import { HealthEntryModal } from "@/features/health/components/HealthEntryModal";

const HEALTH_HREF = "/me/health";
const CHART_CARD_PADDING = spacing.md;

const PERIODS = ["D", "W", "M", "6M", "Y"];
const PERIOD_DAYS = { D: 1, W: 7, M: 30, "6M": 180, Y: 365 };
const PERIOD_OPTIONS = PERIODS.map((p) => ({
  key: p,
  label: p,
  accessibilityLabel: `Show ${p} period`,
}));

function todayYYYYMMDD() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatHeaderDate(entries, period) {
  if (!entries.length) return "";
  const slice = entries.slice(-(PERIOD_DAYS[period] ?? 7));
  if (!slice.length) return "";
  const first = slice[0].date;
  const last = slice[slice.length - 1].date;
  if (first === last) return formatDate(first);
  return `${formatShortDate(first)} – ${formatShortDate(last)}`;
}

function formatDate(isoDate) {
  try {
    return new Date(isoDate + "T00:00:00").toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return isoDate;
  }
}

function formatShortDate(isoDate) {
  try {
    return new Date(isoDate + "T00:00:00").toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
    });
  } catch {
    return isoDate;
  }
}

function computeAvgStat(metric, slice) {
  if (!slice.length) return { label: "No data", value: "—", range: "" };
  const isBP = metric.key === BLOOD_PRESSURE_METRIC_KEY;

  if (isBP) {
    const sysAvg =
      slice.reduce((a, e) => {
        const bp = normalizeBloodPressureValue(e.value);
        return a + (bp?.systolic ?? 0);
      }, 0) / slice.length;
    const diaAvg =
      slice.reduce((a, e) => {
        const bp = normalizeBloodPressureValue(e.value);
        return a + (bp?.diastolic ?? 0);
      }, 0) / slice.length;
    return {
      label: "AVERAGE",
      value: `${Math.round(sysAvg)}/${Math.round(diaAvg)} mmHg`,
    };
  }

  const nums = slice
    .map((e) => Number(e.value))
    .filter((v) => Number.isFinite(v));
  if (!nums.length) return { label: "No data", value: "—" };
  const avg = nums.reduce((a, b) => a + b, 0) / nums.length;

  if (metric.inputArchetype === INPUT_ARCHETYPES.DURATION) {
    const hrs = Math.floor(avg);
    const mins = Math.round((avg - hrs) * 60);
    const unit = metric.unit === "hours" ? (mins ? `hr ${mins} min` : "hr") : "min";
    return { label: "AVG TIME ASLEEP", value: `${metric.unit === "hours" ? hrs : Math.round(avg)} ${unit}` };
  }

  if (
    metric.inputArchetype === INPUT_ARCHETYPES.SCORE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.PRESSURE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.SEVERITY_0_10
  ) {
    return {
      label: "AVERAGE",
      value: `${avg.toFixed(1)} /${metric.max ?? 10}`,
    };
  }

  return {
    label: "AVERAGE",
    value: `${avg.toFixed(1)}${metric.unit ? ` ${metric.unit}` : ""}`,
  };
}

function isScoreMetric(metric) {
  return (
    metric.inputArchetype === INPUT_ARCHETYPES.SCORE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.PRESSURE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.SEVERITY_0_10
  );
}

function formatEntryValue(metric, entry) {
  if (!entry) return "—";
  if (metric.key === BLOOD_PRESSURE_METRIC_KEY) {
    const bp = normalizeBloodPressureValue(entry.value);
    return bp ? `${bp.systolic}/${bp.diastolic} mmHg` : "—";
  }
  if (metric.inputArchetype === INPUT_ARCHETYPES.DURATION) {
    const v = Number(entry.value);
    if (!Number.isFinite(v)) return "—";
    if (metric.unit === "hours") {
      const hrs = Math.floor(v);
      const mins = Math.round((v - hrs) * 60);
      return mins ? `${hrs}h ${mins}m` : `${hrs}h`;
    }
    return `${Math.round(v)}m`;
  }
  return formatMetricValue(metric, entry.value);
}

// ─── Icons ────────────────────────────────────────────────────────────────────

function PlusIcon({ size = 16, color: c = appTheme.colors.textStrong }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path
        d="M8 3v10M3 8h10"
        stroke={c}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </Svg>
  );
}

function TrashIcon({ size = 15, color: c = appTheme.colors.textTertiary }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path
        d="M2 4h12M5 4V3a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1M6 7v5M10 7v5M3 4l1 9a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-9"
        stroke={c}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function MetricDetailScreen() {
  const {
    hasActiveAccess,
    isResolved,
    openSubscriptionPaywall,
    requireSubscriptionAccess,
  } = useSubscriptionAccess();
  const { metric: metricKey } = useLocalSearchParams();
  const { width: windowWidth } = useWindowDimensions();
  const [period, setPeriod] = useState("W");
  const [addOpen, setAddOpen] = useState(false);
  const chartWidth =
    windowWidth - appTheme.screen.sidePadding * 2 - CHART_CARD_PADDING * 2;

  useEffect(() => {
    if (hasActiveAccess || !isResolved) {
      return;
    }

    openSubscriptionPaywall({ replace: true });
  }, [hasActiveAccess, isResolved, openSubscriptionPaywall]);

  const rawMetric = PRESET_METRICS_BY_KEY[metricKey];
  const metric = useMemo(() => (rawMetric ? normalizeMetric(rawMetric) : null), [rawMetric]);

  const effectiveEntries = useHealthStore((state) => getEffectiveEntries(state));
  const addEntry = useHealthStore((state) => state.addEntry);
  const deleteEntry = useHealthStore((state) => state.deleteEntry);

  const metricEntries = useMemo(
    () =>
      (effectiveEntries ?? [])
        .filter((e) => e.type === metricKey)
        .sort((a, b) => a.date.localeCompare(b.date)),
    [effectiveEntries, metricKey]
  );

  const today = useMemo(() => todayYYYYMMDD(), []);
  const todayEntry = useMemo(
    () => metricEntries.filter((e) => e.date === today).slice(-1)[0] ?? null,
    [metricEntries, today]
  );

  const sliceEntries = useMemo(() => {
    const days = PERIOD_DAYS[period] ?? 7;
    return metricEntries.slice(-days);
  }, [metricEntries, period]);

  const stat = useMemo(() => computeAvgStat(metric ?? {}, sliceEntries), [metric, sliceEntries]);
  const dateRange = useMemo(() => formatHeaderDate(sliceEntries, period), [sliceEntries, period]);

  const accent = useMemo(() => accentForMetric(metric ?? {}), [metric]);

  const [scoreValue, setScoreValue] = useState(
    () => Number(todayEntry?.value) || metric?.defaultValue || 5
  );

  const commitScore = (v) => {
    if (!requireSubscriptionAccess("health_metric_entry")) {
      return;
    }

    setScoreValue(v);
    addEntry({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      type: metricKey,
      value: v,
      date: today,
      source: MANUAL_ENTRY_SOURCE,
    });
  };

  const metricLabel = metric ? metric.shortLabel || metric.label : "";

  if (!metric) {
    return (
      <BackdropScreen
        header={
          <MeSubpageHeader
            title="HEALTH"
            fallbackHref={HEALTH_HREF}
            backLabel="Go back to Health"
          />
        }
        bottomInsetOffset={40}
        minBottomPadding={40}
      >
        <EmptyStateCard
          title="Metric not found"
          description="This metric isn't available. Go back to Health to pick another."
        />
      </BackdropScreen>
    );
  }

  if (!hasActiveAccess) {
    return <BackdropScreen scrollable={false} />;
  }

  const recentEntries = metricEntries.slice(-5).reverse();

  return (
    <>
      <BackdropScreen
        contentStyle={styles.content}
        header={
          <MeSubpageHeader
            title={metricLabel.toUpperCase()}
            subtitle={metric.group}
            fallbackHref={HEALTH_HREF}
            backLabel="Go back to Health"
            rightSlot={
              <AppButton
                onPress={() => {
                  if (!requireSubscriptionAccess("health_metrics")) {
                    return;
                  }

                  setAddOpen(true);
                }}
                variant="overlay"
                size="icon"
                accessibilityLabel={`Add ${metricLabel} entry`}
              >
                <PlusIcon />
              </AppButton>
            }
          />
        }
        bottomInsetOffset={40}
        minBottomPadding={40}
      >
        <SegmentedControl
          options={PERIOD_OPTIONS}
          value={period}
          onChange={setPeriod}
          accessibilityLabel="Chart period"
        />

        {/* Stat + chart */}
        <PrimaryCard style={styles.chartCard}>
          <View style={styles.statHeader}>
            <View style={styles.statEyebrow}>
              <View style={[styles.statDot, { backgroundColor: accent.tint }]} />
              <Text style={styles.statEyebrowText}>{stat.label}</Text>
            </View>
            <Text style={styles.statValue}>{stat.value}</Text>
            {dateRange ? <Text style={styles.statRange}>{dateRange}</Text> : null}
          </View>
          <MetricDetailChart
            metric={metric}
            entries={sliceEntries}
            period={period}
            width={chartWidth}
          />
        </PrimaryCard>

        {/* Inline log card (score metrics only) */}
        {isScoreMetric(metric) && (
          <PrimaryCard style={styles.logCard}>
            <Text style={styles.logTitle}>Log today</Text>
            <InlineScoreSlider
              metric={metric}
              value={scoreValue}
              onChange={commitScore}
              color={accent.tint}
              compact={false}
            />
          </PrimaryCard>
        )}

        {/* About section */}
        <View style={styles.section}>
          <SectionTitle title={`About ${metricLabel}`} />
          <PrimaryCard style={styles.aboutCard}>
            <Text style={styles.aboutText}>
              {metric.description
                ? `${metric.description} Your tracked entries appear in the chart above and contribute to the supplement-effect comparisons in your routine.`
                : "Your tracked entries appear in the chart above and contribute to the supplement-effect comparisons in your routine."}
            </Text>
          </PrimaryCard>
        </View>

        {/* Recent entries */}
        <View style={styles.section}>
          <SectionTitle title="Recent entries" />
          {recentEntries.length === 0 ? (
            <PrimaryCard style={styles.emptyEntries}>
              <Text style={styles.emptyEntriesText}>No entries yet</Text>
            </PrimaryCard>
          ) : (
            <PrimaryCard style={styles.entriesCard}>
              {recentEntries.map((entry, i) => (
                <View
                  key={entry.id ?? i}
                  style={[
                    styles.entryRow,
                    i < recentEntries.length - 1 && styles.entryRowBorder,
                  ]}
                >
                  <Text style={styles.entryDate}>{formatShortDate(entry.date)}</Text>
                  <View style={styles.entryRight}>
                    <Text style={styles.entryValue}>
                      {formatEntryValue(metric, entry)}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Delete ${formatShortDate(entry.date)} entry`}
                      onPress={() =>
                        Alert.alert(
                          "Delete entry",
                          "Remove this logged score?",
                          [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: "Delete",
                              style: "destructive",
                              onPress: () => deleteEntry(entry.id),
                            },
                          ]
                        )
                      }
                      style={({ pressed }) => [
                        styles.deleteBtn,
                        pressed && styles.deleteBtnPressed,
                      ]}
                      hitSlop={8}
                    >
                      <TrashIcon />
                    </Pressable>
                  </View>
                </View>
              ))}
            </PrimaryCard>
          )}
        </View>
      </BackdropScreen>

      <HealthEntryModal
        visible={addOpen}
        metric={typeof metricKey === "string" ? metricKey : null}
        onClose={() => setAddOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  section: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  chartCard: {
    paddingHorizontal: CHART_CARD_PADDING,
    paddingTop: CHART_CARD_PADDING,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  statHeader: {
    gap: 2,
  },
  statEyebrow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  statDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  statEyebrowText: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 11,
    color: appTheme.colors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  statValue: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 30,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.8,
    lineHeight: 36,
  },
  statRange: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    color: appTheme.colors.textSecondary,
  },
  logCard: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  logTitle: {
    fontFamily: typography.fontFamily.headingSemiBold,
    fontSize: 16,
    color: appTheme.colors.textPrimary,
    marginBottom: 12,
  },
  aboutCard: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  aboutText: {
    fontFamily: typography.fontFamily.body,
    fontSize: 14,
    color: appTheme.colors.textBody,
    lineHeight: 21,
  },
  entriesCard: {
    paddingHorizontal: 0,
    paddingVertical: 0,
    overflow: "hidden",
  },
  entryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 52,
    paddingVertical: 12,
    paddingHorizontal: spacing.md,
  },
  entryRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: appTheme.colors.borderSubtle,
  },
  entryDate: {
    fontFamily: typography.fontFamily.body,
    fontSize: 14,
    color: appTheme.colors.textSecondary,
  },
  entryRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  entryValue: {
    fontFamily: typography.fontFamily.bodySemiBold,
    fontSize: 15,
    color: appTheme.colors.textStrong,
  },
  deleteBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  deleteBtnPressed: {
    opacity: 0.6,
  },
  emptyEntries: {
    paddingVertical: spacing.lg,
    alignItems: "center",
  },
  emptyEntriesText: {
    fontFamily: typography.fontFamily.body,
    fontSize: 14,
    color: appTheme.colors.textMuted,
  },
});
