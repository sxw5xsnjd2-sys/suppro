import React, { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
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
  APPLE_HEALTH_ENTRY_SOURCE,
  BLOOD_PRESSURE_METRIC_KEY,
  INPUT_ARCHETYPES,
  PRESET_METRICS_BY_KEY,
  formatHours,
  formatMetricValue,
  isSubjectiveScoreMetric,
  normalizeBloodPressureValue,
  normalizeMetric,
  splitHours,
} from "@/features/health/metricDefinitions";
import { useHealthStore } from "@/features/health/store";
import { getEffectiveEntries } from "@/features/health/selectors";
import {
  getCalculationEntries,
  getEntryTime,
  getLatestManualEntry,
  todayDateKey,
} from "@/features/health/entries";
import {
  getDayExtremes,
  getDayReadings,
  isIntradayMetric,
  shiftDateKey,
} from "@/features/health/dayReadings";
import { isNap, summarizeSleepDay } from "@/features/health/sleep";
import { NAP_TINT, accentForMetric } from "@/features/health/groupAccents";
import { InlineScoreSlider } from "@/features/health/components/InlineScoreSlider";
import { DayReadingsChart } from "@/features/health/components/DayReadingsChart";
import { MetricDetailChart } from "@/features/health/components/MetricDetailChart";
import { HealthEntryModal } from "@/features/health/components/HealthEntryModal";
import { SleepEntryModal } from "@/features/health/components/SleepEntryModal";

const HEALTH_HREF = "/me/health";
const CHART_CARD_PADDING = spacing.md;
const RECENT_ENTRY_COUNT = 5;
const OLDER_ENTRY_STEP = 20;

const PERIODS = ["D", "W", "M", "6M", "Y"];
const PERIOD_DAYS = { D: 1, W: 7, M: 30, "6M": 180, Y: 365 };
const PERIOD_OPTIONS = PERIODS.map((p) => ({
  key: p,
  label: p,
  accessibilityLabel: `Show ${p} period`,
}));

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
    const { hours: hrs, minutes: mins } = splitHours(avg);
    const unit = metric.unit === "hours" ? (mins ? `hr ${mins} min` : "hr") : "min";
    return { label: metric.key === "sleep" ? "AVG TIME ASLEEP" : "AVERAGE", value: `${metric.unit === "hours" ? hrs : Math.round(avg)} ${unit}` };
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
      return formatHours(v);
    }
    return `${Math.round(v)}m`;
  }
  return formatMetricValue(metric, entry.value);
}

// "17 Dec, 14:05", or just the date when the time isn't known.
function formatEntryMoment(entry) {
  if (isNap(entry)) return `${formatShortDate(entry.date)}, ${entry.start}–${entry.end}`;
  return [formatShortDate(entry.date), getEntryTime(entry)].filter(Boolean).join(", ");
}

function formatDayLabel(dateKey, today) {
  if (dateKey === today) return `Today, ${formatShortDate(dateKey)}`;
  if (dateKey === shiftDateKey(today, -1)) return `Yesterday, ${formatShortDate(dateKey)}`;
  return formatDate(dateKey);
}

// The Day view's headline: a total for sleep, the reading itself when there is
// only one, otherwise the day's average.
function computeDayStat(metric, dayEntries) {
  if (metric.key === "sleep" && dayEntries.length) {
    return {
      ...computeAvgStat(metric, getCalculationEntries(metric, dayEntries)),
      label: "TIME ASLEEP",
    };
  }
  if (dayEntries.length === 1) {
    return { label: "1 READING", value: formatEntryValue(metric, dayEntries[0]) };
  }
  return computeAvgStat(metric, dayEntries);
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

function ChevronIcon({ direction, size = 14, color: c = appTheme.colors.textStrong }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path
        d={direction === "left" ? "M10 3l-5 5 5 5" : "M6 3l5 5-5 5"}
        stroke={c}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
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
  const largeText = useLargeText();
  const {
    hasActiveAccess,
    isResolved,
    openSubscriptionPaywall,
    requireSubscriptionAccess,
  } = useSubscriptionAccess();
  const { metric: metricKey } = useLocalSearchParams();
  const { width: windowWidth } = useWindowDimensions();
  // `entryId` stays set while the sheet slides away, so its text doesn't change.
  const [entrySheet, setEntrySheet] = useState({ visible: false, entryId: null, date: null });
  const [entryCount, setEntryCount] = useState(RECENT_ENTRY_COUNT);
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

  const [period, setPeriod] = useState(() =>
    isSubjectiveScoreMetric(metric) ? "D" : "W"
  );
  // null follows today, so a screen left open past midnight moves on.
  const [pickedDay, setPickedDay] = useState(null);

  const effectiveEntries = useHealthStore((state) => getEffectiveEntries(state));
  const setLatestScore = useHealthStore((state) => state.setLatestScore);
  const deleteEntry = useHealthStore((state) => state.deleteEntry);

  const metricEntries = useMemo(
    () =>
      (effectiveEntries ?? [])
        .filter((e) => e.type === metricKey)
        .sort((a, b) => a.date.localeCompare(b.date)),
    [effectiveEntries, metricKey]
  );

  const today = todayDateKey();
  const todayEntry = useMemo(
    () => getLatestManualEntry(metricEntries, metricKey, today),
    [metricEntries, metricKey, today]
  );

  const isDayView = period === "D";
  const day = pickedDay ?? today;
  const dayEntries = useMemo(
    () => metricEntries.filter((entry) => entry.date === day),
    [metricEntries, day]
  );
  const dayReadings = useMemo(
    () => (metric ? getDayReadings(metric, dayEntries, day) : []),
    [metric, dayEntries, day]
  );
  const timedReadings = useMemo(
    () => dayReadings.filter((reading) => reading.minutes != null),
    [dayReadings]
  );

  const sliceEntries = useMemo(() => {
    if (period === "D") return getCalculationEntries(metric, dayEntries);
    const days = PERIOD_DAYS[period] ?? 7;
    return getCalculationEntries(metric, metricEntries).slice(-days);
  }, [metric, metricEntries, dayEntries, period]);

  const stat = useMemo(
    () =>
      isDayView
        ? computeDayStat(metric ?? {}, dayEntries)
        : computeAvgStat(metric ?? {}, sliceEntries),
    [metric, isDayView, dayEntries, sliceEntries]
  );
  const dayLabel = formatDayLabel(day, today);
  const dateRange = isDayView ? dayLabel : formatHeaderDate(sliceEntries, period);

  const accent = useMemo(() => accentForMetric(metric ?? {}), [metric]);

  const loggedScore = todayEntry ? Number(todayEntry.value) : NaN;
  const scoreValue = Number.isFinite(loggedScore) ? loggedScore : metric?.defaultValue ?? 5;

  const commitScore = (v) => {
    if (!requireSubscriptionAccess("health_metric_entry")) {
      return;
    }

    setLatestScore({ type: metricKey, value: v, date: todayDateKey() });
    setPickedDay(null);
  };

  const isSleep = metric?.key === "sleep";

  const openEntrySheet = (actionName, entryId = null, sleepOptions = {}) => {
    if (!requireSubscriptionAccess(actionName)) {
      return;
    }

    // Sleep is added to the day on screen. Everything else is logged for now,
    // so go back to today to show it.
    if (!entryId && !isSleep) setPickedDay(null);
    setEntrySheet({
      visible: true,
      entryId,
      date: isDayView ? day : todayDateKey(),
      ...sleepOptions,
    });
  };

  const closeEntrySheet = () => setEntrySheet((sheet) => ({ ...sheet, visible: false }));

  const confirmDeleteEntry = (entry) => {
    Alert.alert(
      "Delete entry",
      `Remove ${formatEntryValue(metric, entry)} logged on ${formatEntryMoment(entry)}? This can't be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => deleteEntry(entry.id),
        },
      ]
    );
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

  const showsIntraday = isDayView && isIntradayMetric(metric);
  const extremes = showsIntraday && dayReadings.length > 1 ? getDayExtremes(dayReadings) : null;
  const sleepDay = isDayView && isSleep ? summarizeSleepDay(dayEntries) : null;
  const showsNaps =
    isSleep &&
    (sleepDay ? sleepDay.naps.length > 0 : sliceEntries.some((entry) => entry.napHours > 0));
  const untimedCount = dayReadings.length - timedReadings.length;

  const changePeriod = (next) => {
    setPeriod(next);
    setPickedDay(null);
  };
  const showDay = (date) => {
    setPeriod("D");
    setPickedDay(date === today ? null : date);
  };
  // Any earlier day can be opened, logged or not; only the future is off
  // limits. Counts from the latest state, so quick taps each move a day.
  const stepDay = (offset) => {
    setPickedDay((current) => {
      const now = todayDateKey();
      const next = shiftDateKey(current ?? now, offset);
      return next >= now ? null : next;
    });
  };

  // On an earlier day, the list shows that day's entries, so they can be
  // opened and edited from there.
  const listsPickedDay = isDayView && day !== today;
  const listedEntries = listsPickedDay ? dayEntries : metricEntries.slice(-entryCount);
  const recentEntries = [...listedEntries].reverse();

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
                onPress={() => openEntrySheet("health_metrics")}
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
          onChange={changePeriod}
          accessibilityLabel="Chart period"
        />

        {/* Stat + chart */}
        <PrimaryCard style={styles.chartCard}>
          <View style={[styles.statRow, largeText && styles.statRowStacked]}>
            <View style={[styles.statHeader, largeText && styles.statHeaderStacked]}>
              <View style={styles.statEyebrow}>
                <View style={[styles.statDot, { backgroundColor: accent.tint }]} />
                <Text style={styles.statEyebrowText}>{stat.label}</Text>
              </View>
              <Text style={styles.statValue}>{stat.value}</Text>
              {dateRange ? <Text style={styles.statRange}>{dateRange}</Text> : null}
            </View>
            {isDayView ? (
              <View style={styles.dayNav}>
                {[
                  ["left", "Previous day", -1, false],
                  ["right", "Next day", 1, day >= today],
                ].map(([direction, label, offset, disabled]) => (
                  <Pressable
                    key={direction}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{ disabled }}
                    disabled={disabled}
                    onPress={() => stepDay(offset)}
                    style={({ pressed }) => [
                      styles.dayNavBtn,
                      disabled && styles.dayNavBtnDisabled,
                      pressed && styles.deleteBtnPressed,
                    ]}
                  >
                    <View style={styles.dayNavCircle}>
                      <ChevronIcon direction={direction} />
                    </View>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
          {extremes ? (
            <View style={styles.extremes}>
              {[
                ["Highest", extremes.highest],
                ["Lowest", extremes.lowest],
              ].map(([label, reading]) => (
                <Text key={label} style={styles.statRange}>
                  {`${label} `}
                  <Text style={styles.extremeValue}>
                    {formatEntryValue(metric, reading.entry)}
                  </Text>
                </Text>
              ))}
            </View>
          ) : null}
          {/* The chart's key, shown only when it has naps. On a single day it
              gives the amounts too. */}
          {showsNaps ? (
            <View style={styles.extremes}>
              {[
                ["Sleep", sleepDay?.mainHours, accent.tint],
                ["Naps", sleepDay?.napHours, NAP_TINT],
              ].map(([label, hours, color]) => (
                <View key={label} style={styles.legendItem}>
                  <View style={[styles.statDot, { backgroundColor: color }]} />
                  <Text style={styles.statRange}>
                    {sleepDay ? `${label} ` : label}
                    {sleepDay ? (
                      <Text style={styles.extremeValue}>{formatHours(hours)}</Text>
                    ) : null}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          {isDayView && dayEntries.length === 0 ? (
            <View style={styles.emptyDay}>
              <Text style={styles.emptyEntriesText}>
                No entries for this day
              </Text>
            </View>
          ) : showsIntraday ? (
            <>
              {timedReadings.length > 0 ? (
                <DayReadingsChart
                  key={day}
                  metric={metric}
                  readings={timedReadings}
                  width={chartWidth}
                  dayLabel={dayLabel}
                  formatValue={(entry) => formatEntryValue(metric, entry)}
                />
              ) : null}
              {untimedCount > 0 ? (
                <Text style={styles.chartHint}>
                  {untimedCount === 1
                    ? "1 reading has no recorded time, so it isn't on the chart."
                    : `${untimedCount} readings have no recorded time, so they aren't on the chart.`}
                </Text>
              ) : null}
            </>
          ) : (
            <>
              <MetricDetailChart
                metric={metric}
                entries={sliceEntries}
                period={period}
                width={chartWidth}
                onSelectDate={isDayView ? undefined : showDay}
              />
              {sleepDay?.overlapMinutes > 0 ? (
                <Text style={styles.chartHint}>
                  {`${formatHours(sleepDay.overlapMinutes / 60)} of nap time overlaps other sleep, so it's counted once.`}
                </Text>
              ) : null}
              {!isDayView && sliceEntries.length > 0 ? (
                <Text style={styles.chartHint}>Tap a day on the chart to see its readings</Text>
              ) : null}
            </>
          )}
        </PrimaryCard>

        {/* Inline log card (score metrics only) */}
        {isScoreMetric(metric) && (
          <PrimaryCard style={styles.logCard}>
            <Text style={styles.logTitle}>
              {todayEntry ? "Update today's latest score" : "Log today"}
            </Text>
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

        {/* Recent entries, or the picked day's. An empty day already says so above. */}
        {listsPickedDay && dayEntries.length === 0 ? null : (
          <View style={styles.section}>
            <SectionTitle
              title={listsPickedDay ? `Entries on ${formatShortDate(day)}` : "Recent entries"}
              subtitle={
                isSleep ||
                recentEntries.some((entry) => entry.source !== APPLE_HEALTH_ENTRY_SOURCE)
                  ? "Tap an entry to edit it"
                  : undefined
              }
            />
            {recentEntries.length === 0 ? (
              <PrimaryCard style={styles.emptyEntries}>
                <Text style={styles.emptyEntriesText}>
                  No entries yet
                </Text>
              </PrimaryCard>
            ) : (
              <PrimaryCard style={styles.entriesCard}>
                {recentEntries.map((entry, i) => {
                  const dateLabel = formatEntryMoment(entry);
                  const valueLabel = formatEntryValue(metric, entry);
                  const rowStyle = [
                    styles.entryRow,
                    i < recentEntries.length - 1 && styles.entryRowBorder,
                  ];

                  // Apple Health's own record is never changed. Sleep can be
                  // corrected: that adds the member's entry in its place.
                  if (entry.source === APPLE_HEALTH_ENTRY_SOURCE && isSleep) {
                    return (
                      <View key={entry.id ?? i} style={rowStyle}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Edit ${dateLabel} sleep, ${valueLabel}, from Apple Health`}
                          onPress={() =>
                            openEntrySheet("health_metric_entry", null, {
                              date: entry.date,
                              editsSleep: true,
                            })
                          }
                          style={({ pressed }) => [
                            styles.entryMain,
                            largeText && styles.entryMainStacked,
                            styles.entryMainReadOnly,
                            pressed && styles.entryRowPressed,
                          ]}
                        >
                          <View>
                            <Text style={styles.entryDate}>{dateLabel}</Text>
                            <Text style={styles.entrySource}>From Apple Health</Text>
                          </View>
                          <Text style={styles.entryValue}>{valueLabel}</Text>
                        </Pressable>
                      </View>
                    );
                  }

                  // Read-only: the next sync would put the Apple Health value back.
                  if (entry.source === APPLE_HEALTH_ENTRY_SOURCE) {
                    return (
                      <View key={entry.id ?? i} style={rowStyle}>
                        <View
                          style={[
                            styles.entryMain,
                            largeText && styles.entryMainStacked,
                            styles.entryMainReadOnly,
                          ]}
                        >
                          <View>
                            <Text style={styles.entryDate}>{dateLabel}</Text>
                            <Text style={styles.entrySource}>From Apple Health</Text>
                          </View>
                          <Text style={styles.entryValue}>{valueLabel}</Text>
                        </View>
                      </View>
                    );
                  }

                  return (
                    <View key={entry.id ?? i} style={rowStyle}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Edit ${dateLabel} entry, ${valueLabel}`}
                        onPress={() => openEntrySheet("health_metric_entry", entry.id)}
                        style={({ pressed }) => [
                          styles.entryMain,
                          largeText && styles.entryMainStacked,
                          pressed && styles.entryRowPressed,
                        ]}
                      >
                        <View>
                          <Text style={styles.entryDate}>{dateLabel}</Text>
                          {isNap(entry) || entry.replacesAppleHealth ? (
                            <Text style={styles.entrySource}>
                              {isNap(entry) ? "Nap" : "Edited, replaces Apple Health"}
                            </Text>
                          ) : null}
                        </View>
                        <Text style={styles.entryValue}>{valueLabel}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Delete ${dateLabel} entry`}
                        onPress={() => confirmDeleteEntry(entry)}
                        style={({ pressed }) => [
                          styles.deleteBtn,
                          pressed && styles.deleteBtnPressed,
                        ]}
                        hitSlop={8}
                      >
                        <TrashIcon />
                      </Pressable>
                    </View>
                  );
                })}
              </PrimaryCard>
            )}
            {!listsPickedDay && metricEntries.length > entryCount ? (
              <AppButton
                label="Show older entries"
                onPress={() => setEntryCount((count) => count + OLDER_ENTRY_STEP)}
              />
            ) : null}
          </View>
        )}
      </BackdropScreen>

      {isSleep ? (
        <SleepEntryModal
          visible={entrySheet.visible}
          date={entrySheet.date}
          entryId={entrySheet.entryId}
          editsSleep={entrySheet.editsSleep}
          onClose={closeEntrySheet}
        />
      ) : (
        <HealthEntryModal
          visible={entrySheet.visible}
          metric={typeof metricKey === "string" ? metricKey : null}
          entryId={entrySheet.entryId}
          onClose={closeEntrySheet}
        />
      )}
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
  statRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  statRowStacked: {
    flexDirection: "column",
  },
  statHeaderStacked: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: "auto",
    alignSelf: "stretch",
  },
  statHeader: {
    flex: 1,
    gap: 2,
  },
  // 44-point buttons around 36-point circles. The size is on the button itself:
  // iOS ignores hitSlop that reaches outside the parent view.
  dayNav: {
    flexDirection: "row",
    marginTop: -4,
    marginRight: -4,
  },
  dayNavBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  dayNavCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  dayNavBtnDisabled: {
    opacity: 0.4,
  },
  extremes: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: spacing.md,
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  extremeValue: {
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  emptyDay: {
    minHeight: 140,
    alignItems: "center",
    justifyContent: "center",
  },
  chartHint: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    color: appTheme.colors.textSecondary,
    paddingBottom: 4,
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
    flexShrink: 1,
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
    minHeight: 52,
    paddingRight: spacing.md,
  },
  entryMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 52,
    paddingVertical: 12,
    paddingLeft: spacing.md,
    paddingRight: 12,
  },
  // Large text: the value goes under the date.
  entryMainStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
    gap: 4,
  },
  entryMainReadOnly: {
    paddingRight: 0,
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
  entryRowPressed: {
    opacity: 0.6,
  },
  entrySource: {
    fontFamily: typography.fontFamily.body,
    fontSize: 12,
    color: appTheme.colors.textMuted,
    marginTop: 2,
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
