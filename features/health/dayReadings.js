import { getEntryTime } from "./entries";
import {
  isBloodPressureMetric,
  isSubjectiveScoreMetric,
  normalizeBloodPressureValue,
} from "./metricDefinitions";

const DAY_MINUTES = 24 * 60;
const AXIS_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360];
const VALUE_STEPS = [0.5, 1, 2, 5, 10, 20, 25, 50, 100];

// Metrics that can move within a day, so a line through the day's readings
// means something. Sleep and training are amounts, not levels.
export function isIntradayMetric(metric) {
  return (
    isSubjectiveScoreMetric(metric) ||
    ["blood_pressure_control", "blood_sugar_control", "weight"].includes(metric?.key)
  );
}

// Minutes since midnight. Readings logged seconds apart share a minute, so the
// seconds come from the id when it belongs to that same minute.
function minutesOf(entry, time) {
  const [hours, minutes] = time.split(":").map(Number);
  const loggedAt = /^(\d{13})-/.exec(String(entry.id ?? ""))?.[1];
  const date = loggedAt ? new Date(Number(loggedAt)) : null;
  const seconds =
    date && date.getHours() === hours && date.getMinutes() === minutes
      ? date.getSeconds()
      : 0;
  return hours * 60 + minutes + seconds / 60;
}

// A day's recorded readings, oldest first. Those without a known time come
// last, with `minutes: null`: they count, but have no place on a time axis.
export function getDayReadings(metric, metricEntries, date) {
  const isBP = isBloodPressureMetric(metric);

  return (Array.isArray(metricEntries) ? metricEntries : [])
    .filter((entry) => entry?.date === date)
    .map((entry) => {
      const pressure = isBP ? normalizeBloodPressureValue(entry.value) : null;
      const value = isBP ? pressure?.systolic : Number(entry.value ?? NaN);
      const time = getEntryTime(entry);
      return {
        id: entry.id,
        entry,
        time,
        minutes: time ? minutesOf(entry, time) : null,
        value,
        secondValue: pressure?.diastolic ?? null,
        note: entry.note ?? "",
      };
    })
    .filter((reading) => Number.isFinite(reading.value))
    .sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || 0);
}

// The recorded readings with the highest and lowest value (by systolic for
// blood pressure).
export function getDayExtremes(readings) {
  if (!readings.length) return null;
  return readings.reduce(
    ({ highest, lowest }, reading) => ({
      highest: reading.value > highest.value ? reading : highest,
      lowest: reading.value < lowest.value ? reading : lowest,
    }),
    { highest: readings[0], lowest: readings[0] }
  );
}

function formatMinutes(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// Fits the axis to the day's readings so close ones can be told apart. One
// reading gets the whole day, which shows when in the day it was.
export function getTimeAxis(minutes) {
  const first = Math.min(...minutes);
  const last = Math.max(...minutes);
  let start = 0;
  let end = DAY_MINUTES;
  let step = 360;

  if (minutes.length > 1) {
    for (const candidate of AXIS_STEPS) {
      const from = Math.floor(first / candidate) * candidate;
      const to = Math.min(DAY_MINUTES, Math.max(Math.ceil(last / candidate) * candidate, from + candidate));
      if ((to - from) / candidate <= 6) {
        [start, end, step] = [from, to, candidate];
        break;
      }
    }
  }

  const ticks = [];
  for (let minute = start; minute <= end; minute += step) {
    ticks.push({ minute, label: formatMinutes(minute) });
  }
  return { start, end, ticks };
}

export function getValueAxis(metric, readings) {
  if (isSubjectiveScoreMetric(metric)) {
    const max = Number.isFinite(metric.max) ? metric.max : 10;
    const step = max > 10 ? max / 5 : 2;
    const ticks = [];
    for (let value = 0; value <= max; value += step) ticks.push(value);
    return { min: 0, max, ticks };
  }

  const values = readings
    .flatMap((reading) => [reading.value, reading.secondValue])
    .filter((value) => Number.isFinite(value));
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (isBloodPressureMetric(metric)) {
    low = Math.min(low, 60);
    high = Math.max(high, 160);
  } else {
    const padding = Math.max((high - low) * 0.15, Math.abs(high) * 0.02, 1);
    low = Math.max(0, low - padding);
    high += padding;
  }

  const step = VALUE_STEPS.find((candidate) => (high - low) / candidate <= 5) ?? 200;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  const ticks = [];
  for (let value = min; value <= max + step / 2; value += step) ticks.push(value);
  return { min, max, ticks };
}

// A smooth line through the points that never rises above or dips below the
// two readings either side of it (monotone cubic, Fritsch-Carlson), so the
// curve can't suggest a high or low nobody recorded.
export function smoothLinePath(points) {
  if (points.length < 2) return "";
  const n = points.length;
  const widths = [];
  const slopes = [];
  for (let i = 0; i < n - 1; i += 1) {
    widths[i] = points[i + 1][0] - points[i][0];
    slopes[i] = widths[i] > 0 ? (points[i + 1][1] - points[i][1]) / widths[i] : 0;
  }

  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0];
    if (i === n - 1) return slopes[n - 2];
    return slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2;
  });
  slopes.forEach((slope, i) => {
    if (slope === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      return;
    }
    const a = tangents[i] / slope;
    const b = tangents[i + 1] / slope;
    const size = Math.hypot(a, b);
    if (size > 3) {
      tangents[i] = (3 / size) * a * slope;
      tangents[i + 1] = (3 / size) * b * slope;
    }
  });

  const f = (value) => value.toFixed(2);
  return points.slice(1).reduce((path, [x, y], i) => {
    const [fromX, fromY] = points[i];
    const third = widths[i] / 3;
    return `${path} C${f(fromX + third)},${f(fromY + tangents[i] * third)} ${f(x - third)},${f(
      y - tangents[i + 1] * third
    )} ${f(x)},${f(y)}`;
  }, `M${f(points[0][0])},${f(points[0][1])}`);
}

export function nearestIndex(positions, x) {
  return positions.reduce(
    (best, position, i) =>
      Math.abs(position - x) < Math.abs(positions[best] - x) ? i : best,
    0
  );
}

export function shiftDateKey(dateKey, days) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, month - 1, day + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
