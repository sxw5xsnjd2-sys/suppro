import React, { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import Svg, {
  Circle,
  Defs,
  LinearGradient as SvgLinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";
import { PrimaryCard } from "@/components/common/ui";
import { appTheme, spacing, typography } from "@/theme";
import {
  BLOOD_PRESSURE_METRIC_KEY,
  INPUT_ARCHETYPES,
  normalizeBloodPressureValue,
  splitHours,
} from "@/features/health/metricDefinitions";
import { getCalculationEntries } from "@/features/health/entries";
import { accentForMetric } from "@/features/health/groupAccents";
import { MetricGlyph } from "./MetricGlyph";
import { InlineScoreSlider } from "./InlineScoreSlider";

// ─── Sparkline SVG ────────────────────────────────────────────────────────────

function CardSparkline({ id, values, color, kind = "bars", width = 76, height = 38 }) {
  if (!values || !values.length) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;

  if (kind === "bars") {
    const n = values.length;
    const gap = 3;
    const bw = (width - gap * (n - 1)) / n;
    return (
      <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {values.map((v, i) => {
          const h = Math.max(3, ((v - min) / range) * (height - 4));
          const x = i * (bw + gap);
          const y = height - h;
          const isLast = i === n - 1;
          return (
            <Rect
              key={i}
              x={x}
              y={y}
              width={bw}
              height={h}
              rx={Math.min(bw / 2, 3)}
              fill={color}
              opacity={isLast ? 1 : 0.22}
            />
          );
        })}
      </Svg>
    );
  }

  if (kind === "line") {
    const pts = values.map((v, i) => {
      const x = (i / (values.length - 1 || 1)) * (width - 4) + 2;
      const y = height - ((v - min) / range) * (height - 8) - 4;
      return [x, y];
    });
    const d = pts
      .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(" ");
    const area = `${d} L${pts[pts.length - 1][0].toFixed(1)},${height} L${pts[0][0].toFixed(1)},${height} Z`;
    const lastPt = pts[pts.length - 1];
    const gradientId = `spark-${id}`;
    return (
      <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <Defs>
          <SvgLinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={color} stopOpacity="0.22" />
            <Stop offset="1" stopColor={color} stopOpacity="0" />
          </SvgLinearGradient>
        </Defs>
        {pts.length > 1 ? <Path d={area} fill={`url(#${gradientId})`} /> : null}
        <Path
          d={d}
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <Circle
          cx={lastPt[0]}
          cy={lastPt[1]}
          r="3.5"
          fill={appTheme.colors.surface}
          stroke={color}
          strokeWidth="2"
        />
      </Svg>
    );
  }

  return null;
}

// ─── Chevron ──────────────────────────────────────────────────────────────────

function ChevronRight({ size = 12, color: c = appTheme.colors.textSecondary }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path
        d="M6 3l5 5-5 5"
        stroke={c}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function MetricIconCircle({ metric, accent, size = 32, glyphSize = 16 }) {
  return (
    <View
      style={[
        styles.iconCircle,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: accent.soft,
        },
      ]}
    >
      <MetricGlyph metricKey={metric.key} size={glyphSize} color={accent.tint} />
    </View>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isScaleArchetype(metric) {
  return (
    metric.inputArchetype === INPUT_ARCHETYPES.SCORE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.PRESSURE_1_10 ||
    metric.inputArchetype === INPUT_ARCHETYPES.SEVERITY_0_10
  );
}

function getDurationParts(rawValue) {
  const value = Number(rawValue);
  if (!Number.isFinite(value)) return { hours: "—", unit: "hr" };
  const { hours, minutes } = splitHours(value);
  return { hours: String(hours), unit: minutes ? `hr ${minutes}min` : "hr" };
}

function getSeriesValues(entries, metric) {
  return getCalculationEntries(metric, entries)
    .slice(-7)
    .map((e) => {
      if (metric.key === BLOOD_PRESSURE_METRIC_KEY) {
        const bp = normalizeBloodPressureValue(e.value);
        return bp?.systolic ?? null;
      }
      return Number(e.value);
    })
    .filter((v) => Number.isFinite(v));
}

function formatTimestamp(entry) {
  if (!entry) return "";
  const today = new Date().toISOString().slice(0, 10);
  if (entry.date === today) return "Today";
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (entry.date === yesterday) return "Yesterday";
  try {
    const d = new Date(entry.date + "T00:00:00");
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  } catch {
    return entry.date;
  }
}

// ─── FullMetricCard ───────────────────────────────────────────────────────────

export function FullMetricCard({ metric, todayEntry, entries = [], onPress }) {
  const largeText = useLargeText();
  const accent = accentForMetric(metric);
  const displayEntry = todayEntry ?? entries[entries.length - 1] ?? null;
  const raw = displayEntry?.value ?? metric.defaultValue;
  const series = useMemo(() => getSeriesValues(entries, metric), [entries, metric]);
  const timeLabel = formatTimestamp(displayEntry);

  let primaryValue, primaryUnit, sublabel, sparkKind;

  if (metric.inputArchetype === INPUT_ARCHETYPES.DURATION) {
    const parts = getDurationParts(raw);
    primaryValue = parts.hours;
    primaryUnit = parts.unit;
    sublabel = metric.key === "sleep" ? "Time Asleep" : "Latest";
    sparkKind = "bars";
  } else if (metric.key === BLOOD_PRESSURE_METRIC_KEY) {
    const bp = normalizeBloodPressureValue(raw) ?? { systolic: "—", diastolic: "—" };
    primaryValue = `${bp.systolic}/${bp.diastolic}`;
    primaryUnit = "mmHg";
    sublabel = "Latest reading";
    sparkKind = "bars";
  } else {
    const numVal = Number(raw);
    primaryValue = Number.isFinite(numVal) ? String(numVal % 1 === 0 ? numVal : numVal.toFixed(1)) : "—";
    primaryUnit = metric.unit ?? "";
    sublabel = "Latest";
    sparkKind = "line";
  }

  return (
    <PrimaryCard
      accessibilityLabel={`${metric.shortLabel || metric.label}, ${primaryValue}${
        primaryUnit ? ` ${primaryUnit}` : ""
      }. Open details`}
      onPress={onPress}
      style={styles.card}
    >
      {/* Header row */}
      <View style={styles.cardHeader}>
        <View style={styles.cardHeaderLeft}>
          <MetricIconCircle metric={metric} accent={accent} />
          <Text style={styles.cardLabel} numberOfLines={largeText ? undefined : 1}>
            {metric.shortLabel || metric.label}
          </Text>
        </View>
        <View style={styles.cardHeaderRight}>
          {timeLabel && !largeText ? (
            <Text style={styles.cardTime}>{timeLabel}</Text>
          ) : null}
          <ChevronRight size={12} />
        </View>
      </View>

      {/* Body row */}
      <View style={[styles.cardBody, largeText && styles.stackedBody]}>
        <View style={largeText ? undefined : styles.cardBodyLeft}>
          <Text style={styles.sublabel}>{sublabel}</Text>
          {timeLabel && largeText ? (
            <Text style={styles.cardTime}>{timeLabel}</Text>
          ) : null}
          <View style={[styles.valueRow, largeText && styles.wrappedRow]}>
            <Text style={styles.bigNumber}>{primaryValue}</Text>
            <Text style={styles.unitText}>{primaryUnit}</Text>
          </View>
        </View>
        <CardSparkline
          id={metric.key}
          values={series}
          color={accent.tint}
          kind={sparkKind}
          width={88}
          height={42}
        />
      </View>
    </PrimaryCard>
  );
}

// ─── HalfMetricCard ───────────────────────────────────────────────────────────

export function HalfMetricCard({ metric, entries = [], value, onValueChange, onPress }) {
  const largeText = useLargeText();
  const accent = accentForMetric(metric);
  const displayValue = value ?? metric.defaultValue ?? metric.min ?? 0;
  const series = useMemo(() => getSeriesValues(entries, metric), [entries, metric]);

  return (
    <PrimaryCard style={[styles.halfCard, largeText && styles.ownLine]}>
      {/* Tappable header area */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${metric.shortLabel || metric.label}, ${displayValue} out of ${
          metric.max ?? 10
        }. Open details`}
        onPress={onPress}
        style={({ pressed }) => [pressed && styles.halfHeaderPressed]}
      >
        <View style={styles.halfHeader}>
          <View style={styles.cardHeaderLeft}>
            <MetricIconCircle metric={metric} accent={accent} size={26} glyphSize={13} />
            <Text style={styles.halfLabel} numberOfLines={largeText ? undefined : 1}>
              {metric.shortLabel || metric.label}
            </Text>
          </View>
          <ChevronRight size={11} />
        </View>

        <View style={[styles.halfBody, largeText && styles.wrappedRow]}>
          <View style={styles.halfValueRow}>
            <Text style={styles.halfBigNumber}>{displayValue}</Text>
            <Text style={styles.halfUnit}>/{metric.max ?? 10}</Text>
          </View>
          <CardSparkline
            id={metric.key}
            values={series}
            color={accent.tint}
            kind="bars"
            width={56}
            height={26}
          />
        </View>
      </Pressable>

      {/* Inline slider */}
      <InlineScoreSlider
        metric={metric}
        value={displayValue}
        onChange={onValueChange}
        color={accent.tint}
        compact
      />
    </PrimaryCard>
  );
}

// ─── Add Metric placeholder ───────────────────────────────────────────────────

export function AddMetricPlaceholder({ onPress }) {
  const largeText = useLargeText();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Add health metric"
      onPress={onPress}
      style={({ pressed }) => [
        styles.addPlaceholder,
        largeText && styles.ownLine,
        pressed && styles.addPlaceholderPressed,
      ]}
    >
      <View style={styles.addIconCircle}>
        <Text style={styles.addPlus}>+</Text>
      </View>
      <Text style={styles.addLabel}>Add metric</Text>
    </Pressable>
  );
}

// ─── Legacy exports (kept for backward compatibility) ─────────────────────────

export { isScaleArchetype };

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
    gap: 12,
  },
  iconCircle: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  cardHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  cardHeaderRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  cardLabel: {
    fontFamily: typography.fontFamily.bodySemiBold,
    fontSize: 15,
    color: appTheme.colors.textStrong,
    flexShrink: 1,
  },
  cardTime: {
    fontFamily: typography.fontFamily.body,
    fontSize: 12,
    color: appTheme.colors.textSecondary,
  },
  cardBody: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
  },
  cardBodyLeft: {
    flex: 1,
    minWidth: 0,
  },
  // At large text sizes the chart moves under the number.
  stackedBody: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  wrappedRow: {
    flexWrap: "wrap",
  },
  ownLine: {
    flex: undefined,
  },
  sublabel: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 11,
    color: appTheme.colors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginBottom: 2,
  },
  valueRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 5,
  },
  bigNumber: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 34,
    color: appTheme.colors.textPrimary,
    letterSpacing: -1,
    lineHeight: 40,
  },
  unitText: {
    fontFamily: typography.fontFamily.bodyMedium,
    fontSize: 14,
    color: appTheme.colors.textSecondary,
  },

  // Half card
  halfCard: {
    flex: 1,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 10,
    minHeight: 128,
  },
  halfHeaderPressed: {
    opacity: 0.8,
  },
  halfHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  halfLabel: {
    fontFamily: typography.fontFamily.bodySemiBold,
    fontSize: 13,
    color: appTheme.colors.textStrong,
    flexShrink: 1,
  },
  halfBody: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 6,
  },
  halfValueRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 2,
  },
  halfBigNumber: {
    fontFamily: typography.fontFamily.heading,
    fontSize: 28,
    color: appTheme.colors.textPrimary,
    lineHeight: 32,
    letterSpacing: -0.8,
  },
  halfUnit: {
    fontFamily: typography.fontFamily.bodyMedium,
    fontSize: 12,
    color: appTheme.colors.textSecondary,
  },

  // Add placeholder: a frosted tile beside the white cards.
  addPlaceholder: {
    flex: 1,
    minHeight: 128,
    borderRadius: appTheme.card.radius,
    backgroundColor: appTheme.colors.surfaceOverlay,
    borderWidth: 1,
    borderColor: appTheme.colors.borderAccent,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  addPlaceholderPressed: {
    opacity: 0.85,
    transform: [{ scale: 0.985 }],
  },
  addIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.accentSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.colors.borderAccent,
  },
  addPlus: {
    fontFamily: typography.fontFamily.headingSemiBold,
    fontSize: 20,
    color: appTheme.colors.accentInk,
    lineHeight: 24,
  },
  addLabel: {
    fontFamily: typography.fontFamily.headingSemiBold,
    fontSize: 13,
    color: appTheme.colors.accentInk,
  },
});
