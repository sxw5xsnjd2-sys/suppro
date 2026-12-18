import React, { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import { useIsFocused } from "@react-navigation/native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { LinearGradient } from "expo-linear-gradient";
import Svg, {
  Circle,
  Defs,
  LinearGradient as SvgLinearGradient,
  Stop,
} from "react-native-svg";
import {
  PrimaryCard,
  SectionTitle,
  SegmentedControl,
} from "@/components/common/ui";
import { appTheme, shadows, spacing, typography } from "@/theme";
import { useSupplementsStore } from "@/features/supplements/store";
import { useHealthStore } from "@/features/health/store";
import { getEffectiveEntries } from "@/features/health/selectors";
import { getTrackedSupplementEvidenceScores } from "@/features/supplements/getTrackedSupplementEvidenceScores";
import { isSupplementScheduledOnDate } from "@/features/supplements/schedule";
import { computeMetricImprovement } from "@/features/health/metricTrends";
import { pluralise } from "@src/lib/pluralise";

const PERIOD_FILTERS = [
  { key: "daily", label: "Daily", days: 1 },
  { key: "weekly", label: "Weekly", days: 7 },
  { key: "monthly", label: "Monthly", days: 30 },
];

const PERIOD_OPTIONS = PERIOD_FILTERS.map((filter) => ({
  key: filter.key,
  label: filter.label,
  accessibilityLabel: `Show ${filter.label.toLowerCase()} stats`,
}));

const ADHERENCE_ARC_SIZE = 148;
const ADHERENCE_ARC_STROKE = 12;
const ADHERENCE_ARC_RADIUS =
  (ADHERENCE_ARC_SIZE - ADHERENCE_ARC_STROKE) / 2;
const ADHERENCE_ARC_CIRCUMFERENCE = 2 * Math.PI * ADHERENCE_ARC_RADIUS;

// Evidence tiers wear the medal finishes used across the app; health trends
// use the soft positive and caution tones.
const tierToneConfig = {
  high: { metal: "gold" },
  good: { metal: "silver" },
  poor: { metal: "bronze" },
  up: appTheme.tones.positive,
  down: appTheme.tones.caution,
};

function toISODate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseISODate(value) {
  const [year, month, day] = String(value || "")
    .split("-")
    .map(Number);
  return new Date(year || 1970, (month || 1) - 1, day || 1);
}

function addDays(isoDate, amount) {
  const parsed = parseISODate(isoDate);
  parsed.setDate(parsed.getDate() + amount);
  return toISODate(parsed);
}

function listDatesBetween(startDate, endDate) {
  const dates = [];
  let cursor = startDate;
  while (cursor <= endDate) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return dates;
}

function toPercent(taken, planned) {
  if (!planned) return 0;
  return Math.round((taken / planned) * 100);
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function evidenceBucketForScore(score) {
  if (!Number.isFinite(score)) return "poor";
  if (score >= 75) return "high";
  if (score >= 50) return "good";
  return "poor";
}

function AdherenceArc({ score, taken, planned }) {
  const progress = Math.min(Math.max(score, 0), 100) / 100;
  const strokeDashoffset =
    ADHERENCE_ARC_CIRCUMFERENCE * (1 - progress);
  const doseCaption = `${taken}/${pluralise(planned || 0, "dose")}`;
  const center = ADHERENCE_ARC_SIZE / 2;
  const [startColor, midColor, endColor] = appTheme.ring.colors;

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${score}% adherence, ${taken} of ${pluralise(planned, "dose")} taken`}
      style={styles.adherenceArcWrap}
    >
      <Svg
        width={ADHERENCE_ARC_SIZE}
        height={ADHERENCE_ARC_SIZE}
        viewBox={`0 0 ${ADHERENCE_ARC_SIZE} ${ADHERENCE_ARC_SIZE}`}
      >
        <Defs>
          <SvgLinearGradient id="adherenceRing" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={startColor} />
            <Stop offset="0.55" stopColor={midColor} />
            <Stop offset="1" stopColor={endColor} />
          </SvgLinearGradient>
        </Defs>
        <Circle
          cx={center}
          cy={center}
          r={ADHERENCE_ARC_RADIUS}
          fill="rgba(255,255,255,0.55)"
          stroke="rgba(255,255,255,0.85)"
          strokeWidth={ADHERENCE_ARC_STROKE}
        />
        {progress > 0 ? (
          <Circle
            cx={center}
            cy={center}
            r={ADHERENCE_ARC_RADIUS}
            fill="none"
            stroke="url(#adherenceRing)"
            strokeWidth={ADHERENCE_ARC_STROKE}
            strokeLinecap="round"
            strokeDasharray={`${ADHERENCE_ARC_CIRCUMFERENCE} ${ADHERENCE_ARC_CIRCUMFERENCE}`}
            strokeDashoffset={strokeDashoffset}
            transform={`rotate(-90 ${center} ${center})`}
          />
        ) : null}
      </Svg>
      <View pointerEvents="none" style={styles.adherenceArcCenter}>
        <Text maxFontSizeMultiplier={1.1} style={styles.adherenceArcValue}>
          {score}
          <Text maxFontSizeMultiplier={1.1} style={styles.adherenceArcPercent}>%</Text>
        </Text>
        <Text maxFontSizeMultiplier={1.3} style={styles.adherenceArcCaption}>{doseCaption}</Text>
      </View>
    </View>
  );
}

function AdherenceMiniMetric({
  label,
  value,
  meta,
  metaStyle,
  iconName,
}) {
  return (
    <View style={styles.adherenceMetricRow}>
      <View style={styles.adherenceMetricCopy}>
        <Text style={styles.adherenceMetricLabel}>{label}</Text>
        <Text style={styles.adherenceMetricValue}>{value}</Text>
        {meta ? (
          <Text style={[styles.adherenceMetricMeta, metaStyle]}>{meta}</Text>
        ) : null}
      </View>
      {iconName ? (
        <View style={styles.adherenceGlyphChip}>
          <Ionicons name={iconName} size={15} color={appTheme.colors.accentInk} />
        </View>
      ) : null}
    </View>
  );
}

function DensityCapsules({ count, color }) {
  const filledCount = Math.min(Math.max(count, 0), 5);

  return (
    <View style={styles.densityCapsules}>
      {Array.from({ length: 5 }).map((_, index) => (
        <View
          key={index}
          style={[
            styles.densityCapsule,
            index < filledCount
              ? { backgroundColor: color }
              : styles.densityCapsuleInactive,
          ]}
        />
      ))}
    </View>
  );
}

// A count on a medal (evidence tiers) or a soft tone circle (trends).
function TierBadge({ count, tone }) {
  const metal = tone.metal ? appTheme.metals[tone.metal] : null;

  if (metal) {
    return (
      <View style={[styles.tierBadgeShell, { shadowColor: metal.shadow }]}>
        <LinearGradient
          colors={metal.gradient}
          locations={appTheme.metals.locations}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.tierBadge, styles.tierBadgeMetal, { borderColor: metal.rim }]}
        >
          <Text maxFontSizeMultiplier={1.4} style={[styles.tierBadgeValue, { color: metal.ink }]}>{count}</Text>
        </LinearGradient>
      </View>
    );
  }

  return (
    <View style={[styles.tierBadge, { backgroundColor: tone.soft }]}>
      <Text maxFontSizeMultiplier={1.4} style={[styles.tierBadgeValue, { color: tone.ink }]}>{count}</Text>
    </View>
  );
}

function QualitativeTierRow({
  title,
  detail,
  count,
  tone,
  empty = false,
  detailNumberOfLines,
}) {
  const largeText = useLargeText();
  const toneConfig = tierToneConfig[tone];
  const markColor = toneConfig.metal
    ? appTheme.metals[toneConfig.metal].solid
    : toneConfig.ink;

  return (
    <View style={[styles.qualitativeRow, largeText && styles.qualitativeRowTop]}>
      <TierBadge count={count} tone={toneConfig} />

      <View style={styles.qualitativeCopy}>
        <Text style={styles.qualitativeTitle}>{title}</Text>
        <Text
          numberOfLines={largeText ? undefined : detailNumberOfLines}
          style={[
            styles.qualitativeDetail,
            empty && styles.qualitativeDetailEmpty,
          ]}
        >
          {detail}
        </Text>
      </View>

      {largeText ? null : <DensityCapsules count={count} color={markColor} />}
    </View>
  );
}

function InsetDivider() {
  return <View style={styles.insetDivider} />;
}

function TrendStatCell({ label, value, arrow, tone }) {
  const largeText = useLargeText();

  return (
    <View
      style={[
        styles.trendStatCell,
        largeText && styles.trendStatCellRow,
        { backgroundColor: tone.soft },
      ]}
    >
      <View style={[styles.trendStatIcon, largeText && styles.trendStatIconRow]}>
        <Text maxFontSizeMultiplier={1.4} style={[styles.trendStatArrow, { color: tone.ink }]}>{arrow}</Text>
      </View>
      <Text style={styles.trendStatValue}>{value}</Text>
      <Text style={[styles.trendStatLabel, { color: tone.ink }]}>{label}</Text>
    </View>
  );
}

export function StatsContent() {
  const isFocused = useIsFocused();
  const { width } = useWindowDimensions();
  const largeText = useLargeText();
  const supplements = useSupplementsStore((s) => s.supplements);
  const takenTimesByDate = useSupplementsStore((s) => s.takenTimesByDate);
  const healthEntries = useHealthStore((s) => getEffectiveEntries(s));
  const healthMetrics = useHealthStore((s) => s.metrics);

  const [period, setPeriod] = useState("weekly");
  const [today, setToday] = useState(() => toISODate(new Date()));
  const [ratingBySupplementId, setRatingBySupplementId] = useState({});

  useEffect(() => {
    if (!isFocused) return;
    setToday(toISODate(new Date()));
  }, [isFocused]);

  useEffect(() => {
    let active = true;
    if (!supplements?.length) {
      setRatingBySupplementId({});
      return undefined;
    }
    getTrackedSupplementEvidenceScores(supplements)
      .then((map) => {
        if (!active) return;
        setRatingBySupplementId(map);
      })
      .catch(() => {
        if (!active) return;
        setRatingBySupplementId({});
      });
    return () => {
      active = false;
    };
  }, [supplements]);

  const currentPeriod = PERIOD_FILTERS.find((item) => item.key === period);
  const periodDays = currentPeriod?.days ?? 7;

  const analysisStart = useMemo(() => {
    const dateCandidates = [today];
    (supplements ?? []).forEach((supplement) => {
      if (typeof supplement?.startDate === "string" && supplement.startDate) {
        dateCandidates.push(supplement.startDate);
      }
    });
    Object.keys(takenTimesByDate ?? {}).forEach((date) =>
      dateCandidates.push(date)
    );
    (healthEntries ?? []).forEach((entry) => {
      if (typeof entry?.date === "string" && entry.date) {
        dateCandidates.push(entry.date);
      }
    });
    return dateCandidates.sort()[0] ?? today;
  }, [supplements, takenTimesByDate, healthEntries, today]);

  const allDates = useMemo(
    () => listDatesBetween(analysisStart, today),
    [analysisStart, today]
  );

  const dayStatsByDate = useMemo(() => {
    const map = {};
    allDates.forEach((date) => {
      const dayOfWeek = parseISODate(date).getDay();
      const dayTakenMap = takenTimesByDate?.[date] ?? {};
      const plannedSupplements = (supplements ?? []).filter((supplement) =>
        isSupplementScheduledOnDate(supplement, date)
      );
      const takenCount = plannedSupplements.reduce(
        (count, supplement) => (dayTakenMap[supplement.id] ? count + 1 : count),
        0
      );
      map[date] = {
        date,
        dayOfWeek,
        plannedSupplements,
        plannedCount: plannedSupplements.length,
        takenCount,
        missedCount: Math.max(plannedSupplements.length - takenCount, 0),
        takenLookup: dayTakenMap,
      };
    });
    return map;
  }, [allDates, supplements, takenTimesByDate]);

  const periodDates = useMemo(() => {
    const start = addDays(today, -(periodDays - 1));
    return listDatesBetween(start, today);
  }, [today, periodDays]);

  const previousPeriodDates = useMemo(() => {
    const end = addDays(today, -periodDays);
    const start = addDays(end, -(periodDays - 1));
    return listDatesBetween(start, end);
  }, [today, periodDays]);

  const summarizeDates = useCallback(
    (dates) => {
      const summary = {
        planned: 0,
        taken: 0,
        missed: 0,
      };

      dates.forEach((date) => {
        const day = dayStatsByDate[date];
        if (!day) return;

        summary.planned += day.plannedCount;
        summary.taken += day.takenCount;
        summary.missed += day.missedCount;
      });

      return summary;
    },
    [dayStatsByDate]
  );

  const currentSummary = useMemo(
    () => summarizeDates(periodDates),
    [periodDates, summarizeDates]
  );
  const previousSummary = useMemo(
    () => summarizeDates(previousPeriodDates),
    [previousPeriodDates, summarizeDates]
  );

  const adherenceScore = toPercent(
    currentSummary.taken,
    currentSummary.planned
  );

  const missedDelta = currentSummary.missed - previousSummary.missed;
  const missedTrendText =
    missedDelta === 0
      ? "No change vs previous period"
      : missedDelta < 0
      ? `${Math.abs(missedDelta)} fewer than previous period`
      : `${missedDelta} more than previous period`;
  // Fewer missed doses than before is good news; more needs attention.
  const missedTrendStyle =
    missedDelta < 0
      ? { color: appTheme.tones.positive.ink }
      : missedDelta > 0
      ? { color: appTheme.tones.caution.ink }
      : null;
  const stacksAdherenceCard = largeText || width < 360;

  const streakStats = useMemo(() => {
    let longestStreak = 0;
    let runningStreak = 0;
    for (const date of allDates) {
      const day = dayStatsByDate[date];
      if (!day || day.plannedCount === 0) continue;
      if (day.takenCount >= day.plannedCount) {
        runningStreak += 1;
        longestStreak = Math.max(longestStreak, runningStreak);
      } else {
        runningStreak = 0;
      }
    }

    let currentStreak = 0;
    for (let index = allDates.length - 1; index >= 0; index -= 1) {
      const day = dayStatsByDate[allDates[index]];
      if (!day || day.plannedCount === 0) continue;
      if (day.takenCount >= day.plannedCount) currentStreak += 1;
      else break;
    }

    return { currentStreak, longestStreak };
  }, [allDates, dayStatsByDate]);

  const metricImprovement = useMemo(
    () =>
      computeMetricImprovement(
        healthMetrics,
        healthEntries,
        periodDates[0] ?? today,
        today,
        {
          previousPeriodStart: previousPeriodDates[0],
          previousPeriodEnd: previousPeriodDates[previousPeriodDates.length - 1],
        }
      ),
    [healthMetrics, healthEntries, periodDates, previousPeriodDates, today]
  );

  const activeSupplements = useMemo(
    () =>
      (supplements ?? [])
        .filter((supplement) => {
          if (supplement?.startDate && today < supplement.startDate) return false;
          if (supplement?.endDate && today > supplement.endDate) return false;
          return true;
        })
        .sort((a, b) =>
          String(a?.name ?? "").localeCompare(String(b?.name ?? ""))
        ),
    [supplements, today]
  );

  const evidenceGroups = useMemo(() => {
    const groups = { high: [], good: [], poor: [] };
    activeSupplements.forEach((supplement) => {
      const score = Number.isFinite(ratingBySupplementId[supplement.id])
        ? ratingBySupplementId[supplement.id]
        : null;
      const bucket = evidenceBucketForScore(score);
      groups[bucket].push({
        id: supplement.id,
        name: supplement.name,
        score,
      });
    });
    return groups;
  }, [activeSupplements, ratingBySupplementId]);

  const topImprovingMetrics = useMemo(
    () =>
      metricImprovement.items
        .filter((item) => item.kind === "numeric" && item.trend === "improved")
        .sort((a, b) => b.directionDelta - a.directionDelta)
        .slice(0, 2)
        .map((item) => ({
          key: item.key,
          label: item.label,
          summary: `${item.delta > 0 ? "+" : ""}${formatNumber(item.delta)}${
            item.metric?.unit ? ` ${item.metric.unit}` : ""
          } over ${pluralise(item.sampleSize, "entry", "entries")}`,
        })),
    [metricImprovement]
  );

  const topDecliningMetrics = useMemo(
    () =>
      metricImprovement.items
        .filter((item) => item.kind === "numeric" && item.trend === "declined")
        .sort((a, b) => a.directionDelta - b.directionDelta)
        .slice(0, 2)
        .map((item) => ({
          key: item.key,
          label: item.label,
          summary: `${item.delta > 0 ? "+" : ""}${formatNumber(item.delta)}${
            item.metric?.unit ? ` ${item.metric.unit}` : ""
          } over ${pluralise(item.sampleSize, "entry", "entries")}`,
        })),
    [metricImprovement]
  );

  const content = (
    <>
      <SegmentedControl
        options={PERIOD_OPTIONS}
        value={period}
        onChange={setPeriod}
        accessibilityLabel="Stats period"
      />

      <View style={styles.sectionBlock}>
        <SectionTitle
          title="Adherence Overview"
          subtitle="How consistently you followed your routine in this period."
        />

        <PrimaryCard
          variant="accent"
          style={[
            styles.adherenceHeroCard,
            stacksAdherenceCard && styles.adherenceHeroCardStacked,
          ]}
        >
          <View
            style={[
              styles.adherenceArcColumn,
              stacksAdherenceCard && styles.adherenceArcColumnStacked,
            ]}
          >
            <Text style={styles.adherenceMetricLabel}>Adherence score</Text>
            <AdherenceArc
              score={adherenceScore}
              taken={currentSummary.taken}
              planned={currentSummary.planned}
            />
          </View>

          <View style={styles.adherenceMetricStack}>
            <AdherenceMiniMetric
              label="Missed doses"
              value={String(currentSummary.missed)}
              meta={missedTrendText}
              metaStyle={missedTrendStyle}
            />
            <View style={styles.adherenceMetricDivider} />
            <AdherenceMiniMetric
              label="Current streak"
              value={pluralise(streakStats.currentStreak, "day")}
              iconName="flame"
            />
            <View style={styles.adherenceMetricDivider} />
            <AdherenceMiniMetric
              label="Longest streak"
              value={pluralise(streakStats.longestStreak, "day")}
              iconName="sparkles"
            />
          </View>
        </PrimaryCard>
      </View>

      <View style={styles.sectionBlock}>
        <SectionTitle
          title="Supplement Evidence"
          subtitle="How much of your active stack is backed by stronger evidence."
        />

        <PrimaryCard style={styles.listCard}>
          <QualitativeTierRow
            title="High Evidence"
            detail={
              evidenceGroups.high.length
                ? evidenceGroups.high.map((item) => item.name).join(", ")
                : "None right now"
            }
            count={evidenceGroups.high.length}
            tone="high"
            empty={evidenceGroups.high.length === 0}
            detailNumberOfLines={evidenceGroups.high.length ? 2 : undefined}
          />
          <InsetDivider />
          <QualitativeTierRow
            title="Good Evidence"
            detail={
              evidenceGroups.good.length
                ? evidenceGroups.good.map((item) => item.name).join(", ")
                : "None right now"
            }
            count={evidenceGroups.good.length}
            tone="good"
            empty={evidenceGroups.good.length === 0}
            detailNumberOfLines={evidenceGroups.good.length ? 2 : undefined}
          />
          <InsetDivider />
          <QualitativeTierRow
            title="Poor or Unrated"
            detail={
              evidenceGroups.poor.length
                ? evidenceGroups.poor.map((item) => item.name).join(", ")
                : "None right now"
            }
            count={evidenceGroups.poor.length}
            tone="poor"
            empty={evidenceGroups.poor.length === 0}
            detailNumberOfLines={evidenceGroups.poor.length ? 2 : undefined}
          />
        </PrimaryCard>
      </View>

      <View style={styles.sectionBlock}>
        <SectionTitle
          title="Health Metrics"
          subtitle="Trend direction across tracked metrics in this period."
        />

        <PrimaryCard style={styles.listCard}>
          <View style={[styles.metricCountsGrid, largeText && styles.metricCountsStacked]}>
            <TrendStatCell
              label="Improved"
              value={String(metricImprovement.improvedCount)}
              arrow="↗"
              tone={appTheme.tones.positive}
            />
            <TrendStatCell
              label="Stable"
              value={String(metricImprovement.stableCount)}
              arrow="→"
              tone={appTheme.tones.neutral}
            />
            <TrendStatCell
              label="Declined"
              value={String(metricImprovement.declinedCount)}
              arrow="↘"
              tone={appTheme.tones.caution}
            />
          </View>

          <InsetDivider />
          <QualitativeTierRow
            title="Improving"
            detail={
              topImprovingMetrics.length
                ? topImprovingMetrics.map((item) => item.summary).join(" • ")
                : "No clear improving metrics yet in this period."
            }
            count={metricImprovement.improvedCount}
            tone="up"
            empty={topImprovingMetrics.length === 0}
            detailNumberOfLines={topImprovingMetrics.length ? 3 : undefined}
          />
          <InsetDivider />
          <QualitativeTierRow
            title="Needs attention"
            detail={
              topDecliningMetrics.length
                ? topDecliningMetrics.map((item) => item.summary).join(" • ")
                : "No clear declining metrics in this period."
            }
            count={metricImprovement.declinedCount}
            tone="down"
            empty={topDecliningMetrics.length === 0}
            detailNumberOfLines={topDecliningMetrics.length ? 3 : undefined}
          />
        </PrimaryCard>

        {metricImprovement.textCount > 0 ? (
          <Text style={styles.helperText}>
            {metricImprovement.textCount} text-based metric(s) were also
            tracked.
          </Text>
        ) : null}
        {metricImprovement.insufficientCount > 0 ? (
          <Text style={styles.helperText}>
            {metricImprovement.insufficientCount} metric(s) need another entry
            before a trend can be classified.
          </Text>
        ) : null}
      </View>
    </>
  );

  return content;
}

const styles = StyleSheet.create({
  sectionBlock: {
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  adherenceHeroCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  adherenceHeroCardStacked: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  adherenceArcColumn: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  adherenceArcColumnStacked: {
    alignSelf: "center",
  },
  adherenceArcWrap: {
    width: ADHERENCE_ARC_SIZE,
    height: ADHERENCE_ARC_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  adherenceArcCenter: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  adherenceArcValue: {
    fontSize: 40,
    lineHeight: 44,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.textPrimary,
    letterSpacing: -1.4,
  },
  adherenceArcPercent: {
    fontSize: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textSecondary,
    letterSpacing: 0,
  },
  adherenceArcCaption: {
    marginTop: 2,
    textAlign: "center",
    fontSize: 11,
    lineHeight: 14,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.textSecondary,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  adherenceMetricStack: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
    gap: spacing.sm,
  },
  adherenceMetricDivider: {
    height: 1,
    backgroundColor: "rgba(255,255,255,0.75)",
  },
  adherenceMetricRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  adherenceMetricCopy: {
    flex: 1,
    minWidth: 0,
  },
  adherenceMetricLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.accentInk,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  adherenceMetricValue: {
    marginTop: 3,
    fontSize: 20,
    lineHeight: 25,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.4,
  },
  adherenceMetricMeta: {
    marginTop: 2,
    fontSize: 11.5,
    lineHeight: 15,
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.colors.textSecondary,
  },
  adherenceGlyphChip: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.surface,
    ...shadows.floating,
  },
  listCard: {
    paddingHorizontal: 0,
    paddingVertical: 0,
    overflow: "hidden",
  },
  insetDivider: {
    height: 1,
    marginHorizontal: spacing.md,
    backgroundColor: appTheme.colors.borderSubtle,
  },
  qualitativeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
  qualitativeRowTop: {
    alignItems: "flex-start",
  },
  tierBadgeShell: {
    borderRadius: 20,
    shadowOpacity: 0.3,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  tierBadge: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  tierBadgeMetal: {
    borderWidth: 1,
  },
  tierBadgeValue: {
    fontSize: 17,
    lineHeight: 20,
    fontFamily: typography.fontFamily.heading,
  },
  qualitativeCopy: {
    flex: 1,
    minWidth: 0,
  },
  qualitativeTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  qualitativeDetail: {
    marginTop: 2,
    fontSize: 12.5,
    lineHeight: 17,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
  qualitativeDetailEmpty: {
    color: appTheme.colors.textMuted,
  },
  densityCapsules: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    marginLeft: spacing.xs,
  },
  densityCapsule: {
    width: 4,
    height: 14,
    borderRadius: 999,
  },
  densityCapsuleInactive: {
    backgroundColor: appTheme.colors.borderAccentSoft,
  },
  metricCountsGrid: {
    flexDirection: "row",
    gap: spacing.sm,
    padding: spacing.md,
  },
  metricCountsStacked: {
    flexDirection: "column",
  },
  trendStatCell: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 112,
    paddingHorizontal: 8,
    paddingVertical: 12,
    borderRadius: 16,
  },
  // Large text: one line each (arrow, number, label) down the card.
  trendStatCellRow: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: "auto",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    columnGap: 12,
    minHeight: 0,
    paddingHorizontal: 14,
  },
  trendStatIconRow: {
    marginBottom: 0,
  },
  trendStatIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.surface,
    marginBottom: 8,
  },
  trendStatArrow: {
    fontSize: 14,
    lineHeight: 16,
    fontFamily: typography.fontFamily.bodySemiBold,
  },
  trendStatValue: {
    fontSize: 28,
    lineHeight: 32,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.8,
  },
  trendStatLabel: {
    marginTop: 4,
    fontSize: 11,
    lineHeight: 14,
    fontFamily: typography.fontFamily.heading,
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  helperText: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
});
