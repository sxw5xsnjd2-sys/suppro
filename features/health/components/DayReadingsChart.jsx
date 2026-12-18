import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import * as Haptics from "expo-haptics";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import { appTheme, spacing, typography } from "@/theme";
import { accentForMetric } from "@/features/health/groupAccents";
import { isBloodPressureMetric } from "@/features/health/metricDefinitions";
import {
  getTimeAxis,
  getValueAxis,
  nearestIndex,
  smoothLinePath,
} from "@/features/health/dayReadings";
import { pluralise } from "@src/lib/pluralise";

const PAD = { left: 16, right: 34, top: 14, bottom: 26 };
const HEIGHT_RATIO = 0.62;
// A sideways drag explores the chart; anything steeper scrolls the page.
const DRAG_START_PX = 6;

function getLayout(metric, readings, width) {
  const height = Math.round(width * HEIGHT_RATIO);
  const plotRight = width - PAD.right;
  const plotBottom = height - PAD.bottom;
  const timeAxis = getTimeAxis(readings.map((reading) => reading.minutes));
  const valueAxis = getValueAxis(metric, readings);
  const toX = (minute) =>
    PAD.left +
    ((minute - timeAxis.start) / (timeAxis.end - timeAxis.start)) * (plotRight - PAD.left);
  const toY = (value) =>
    plotBottom -
    ((value - valueAxis.min) / (valueAxis.max - valueAxis.min)) * (plotBottom - PAD.top);

  return {
    height,
    plotRight,
    plotBottom,
    xTicks: timeAxis.ticks.map((tick) => ({ ...tick, x: toX(tick.minute) })),
    yTicks: valueAxis.ticks.map((value) => ({ value, y: toY(value) })),
    points: readings.map((reading) => ({
      id: reading.id,
      x: toX(reading.minutes),
      y: toY(reading.value),
      secondY: reading.secondValue == null ? null : toY(reading.secondValue),
    })),
  };
}

// Grid, axes, line and dots. Drawn once per day: exploring only redraws the
// marker on top.
const ReadingsPlot = memo(function ReadingsPlot({ layout, width, color, secondColor }) {
  const { height, plotRight, plotBottom, xTicks, yTicks, points } = layout;
  const series = [
    { key: "main", color, coordinates: points.map(({ x, y }) => [x, y]) },
    ...(points.some((point) => point.secondY != null)
      ? [
          {
            key: "second",
            color: secondColor,
            coordinates: points.map(({ x, secondY }) => [x, secondY]),
          },
        ]
      : []),
  ];

  return (
    <Svg width={width} height={height}>
      {yTicks.map(({ value, y }) => (
        <React.Fragment key={value}>
          <Line
            x1={PAD.left}
            y1={y}
            x2={plotRight}
            y2={y}
            stroke={appTheme.colors.borderSubtle}
            strokeWidth="1"
          />
          <SvgText
            x={plotRight + 12}
            y={y + 4}
            fontSize="10"
            fontFamily="GeistMono_400Regular"
            fill={appTheme.colors.textMuted}
          >
            {value}
          </SvgText>
        </React.Fragment>
      ))}

      {xTicks.map(({ minute, label, x }) => (
        <SvgText
          key={minute}
          x={x}
          y={plotBottom + 18}
          fontSize="10"
          textAnchor="middle"
          fontFamily="GeistMono_400Regular"
          fill={appTheme.colors.textMuted}
        >
          {label}
        </SvgText>
      ))}

      {series.map((line) => (
        <React.Fragment key={line.key}>
          {line.coordinates.length > 1 ? (
            <Path
              d={smoothLinePath(line.coordinates)}
              fill="none"
              stroke={line.color}
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null}
          {line.coordinates.map(([x, y], i) => (
            <Circle
              key={points[i].id ?? i}
              cx={x}
              cy={y}
              r={4}
              fill={appTheme.colors.surface}
              stroke={line.color}
              strokeWidth="2"
            />
          ))}
        </React.Fragment>
      ))}
    </Svg>
  );
});

function SelectedMarker({ point, layout, width, color, secondColor }) {
  return (
    <Svg width={width} height={layout.height}>
      <Line
        x1={point.x}
        y1={PAD.top - 8}
        x2={point.x}
        y2={layout.plotBottom}
        stroke={appTheme.colors.textMuted}
        strokeWidth="1"
      />
      {[
        [point.y, color],
        [point.secondY, secondColor],
      ].map(([y, fill]) =>
        y == null ? null : (
          <Circle
            key={fill}
            cx={point.x}
            cy={y}
            r={7}
            fill={fill}
            stroke={appTheme.colors.surface}
            strokeWidth="2"
          />
        )
      )}
    </Svg>
  );
}

// A day's readings as they were recorded. Only recorded readings can be
// selected; the line between them is a guide, not data.
// Give it a `key` per day, so a selection never carries over to another day.
export function DayReadingsChart({ metric, readings, width, dayLabel, formatValue }) {
  const isBP = isBloodPressureMetric(metric);
  const color = isBP ? appTheme.colors.textStrong : accentForMetric(metric).tint;
  const secondColor = appTheme.colors.danger;
  const layout = useMemo(
    () => getLayout(metric, readings, width),
    [metric, readings, width]
  );

  const [selectedId, setSelectedId] = useState(null);
  const selectedIndex =
    readings.length === 1 ? 0 : readings.findIndex((reading) => reading.id === selectedId);
  const selected = readings[selectedIndex] ?? null;

  const select = (index) => {
    if (index === selectedIndex || !readings[index]) return;
    setSelectedId(readings[index].id);
    Haptics.selectionAsync().catch(() => {});
  };
  const selectAt = (x) => select(nearestIndex(layout.points.map((point) => point.x), x));

  // The responder is created once, so it looks up the current handler.
  const selectAtRef = useRef(selectAt);
  useEffect(() => {
    selectAtRef.current = selectAt;
  });
  const [responder] = useState(() => {
    let originX = 0;
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_event, gesture) =>
        Math.abs(gesture.dx) > DRAG_START_PX &&
        Math.abs(gesture.dx) > Math.abs(gesture.dy),
      onPanResponderGrant: (event, gesture) => {
        originX = event.nativeEvent.locationX - gesture.dx;
        selectAtRef.current(event.nativeEvent.locationX);
      },
      onPanResponderMove: (_event, gesture) => {
        selectAtRef.current(originX + gesture.dx);
      },
      onPanResponderTerminationRequest: () => false,
    });
  });

  const describe = (reading) =>
    [`${formatValue(reading.entry)} at ${reading.time}`, reading.note]
      .filter(Boolean)
      .join(". ");

  return (
    <View>
      <View {...responder.panHandlers}>
        <Pressable
          accessibilityRole="adjustable"
          accessibilityLabel={`Readings for ${dayLabel}`}
          accessibilityHint="Swipe up or down to move between readings"
          accessibilityValue={{
            text: selected ? describe(selected) : pluralise(readings.length, "reading"),
          }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (nativeEvent.actionName === "increment") {
              select(Math.min(selectedIndex + 1, readings.length - 1));
            } else {
              select(selectedIndex < 0 ? readings.length - 1 : Math.max(selectedIndex - 1, 0));
            }
          }}
          onPress={(event) => selectAt(event.nativeEvent.locationX)}
        >
          <View pointerEvents="none">
            <ReadingsPlot
              layout={layout}
              width={width}
              color={color}
              secondColor={secondColor}
            />
            {selected ? (
              <View style={StyleSheet.absoluteFill}>
                <SelectedMarker
                  point={layout.points[selectedIndex]}
                  layout={layout}
                  width={width}
                  color={color}
                  secondColor={secondColor}
                />
              </View>
            ) : null}
          </View>
        </Pressable>
      </View>

      {isBP ? (
        <View style={styles.legend}>
          {[
            ["Systolic", color],
            ["Diastolic", secondColor],
          ].map(([label, keyColor]) => (
            <View key={label} style={styles.legendItem}>
              <View style={[styles.legendKey, { backgroundColor: keyColor }]} />
              <Text style={styles.hint}>{label}</Text>
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.readout}>
        {selected ? (
          <>
            <View style={styles.readoutRow}>
              <Text style={styles.readoutValue}>{formatValue(selected.entry)}</Text>
              <Text style={styles.readoutTime}>{selected.time}</Text>
            </View>
            {selected.note ? <Text style={styles.readoutNote}>{selected.note}</Text> : null}
          </>
        ) : (
          <Text style={styles.hint}>Tap or drag across the chart to see each reading</Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: {
    flexDirection: "row",
    gap: spacing.md,
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  legendKey: {
    width: 14,
    height: 2.5,
    borderRadius: 2,
  },
  // Tall enough for a value and a line of note, so the page doesn't jump while
  // dragging.
  readout: {
    minHeight: 48,
    paddingTop: 6,
    paddingBottom: 4,
    gap: 2,
  },
  readoutRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
  },
  readoutValue: {
    fontFamily: typography.fontFamily.bodySemiBold,
    fontSize: 15,
    color: appTheme.colors.textStrong,
  },
  readoutTime: {
    fontFamily: typography.fontFamily.body,
    fontSize: 14,
    color: appTheme.colors.textSecondary,
  },
  readoutNote: {
    fontFamily: typography.fontFamily.body,
    fontSize: 14,
    lineHeight: 20,
    color: appTheme.colors.textBody,
  },
  hint: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    color: appTheme.colors.textSecondary,
  },
});
