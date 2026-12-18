import {
  APPLE_HEALTH_ENTRY_SOURCE,
  MANUAL_ENTRY_SOURCE,
  isSubjectiveScoreMetric,
} from "./metricDefinitions";
import { isNap, summarizeSleepDay } from "./sleep";

// Local calendar day. Work it out when saving, not when a screen opens: a
// screen left open past midnight must not write to the day before.
export function todayDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Local time of day, "14:05". Stored as text, like the date, so it still reads
// the same after travelling to another time zone.
export function currentTimeKey(date = new Date()) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// When an entry was logged (or measured, for Apple Health), or null if that
// isn't known. The member's own entries saved before `time` existed carry it
// in their id.
export function getEntryTime(entry) {
  if (!entry) return null;
  if (/^\d{2}:\d{2}$/.test(entry.time ?? "")) return entry.time;
  if (entry.source === APPLE_HEALTH_ENTRY_SOURCE) return null;

  const loggedAt = /^(\d{13})-/.exec(String(entry.id ?? ""))?.[1];
  if (!loggedAt) return null;
  const date = new Date(Number(loggedAt));
  return todayDateKey(date) === entry.date ? currentTimeKey(date) : null;
}

// Starts with the time, so a day's entries sort in the order they were logged.
export function createManualEntryId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// The last entry the member logged for a metric on a date. Apple Health
// readings are never returned: they aren't the member's to change here.
export function getLatestManualEntry(entries, metricKey, date) {
  return (Array.isArray(entries) ? entries : []).reduce((latest, entry) => {
    if (
      entry?.type !== metricKey ||
      entry.date !== date ||
      (entry.source ?? MANUAL_ENTRY_SOURCE) !== MANUAL_ENTRY_SOURCE
    ) {
      return latest;
    }
    if (!latest) return entry;
    return String(entry.id).localeCompare(String(latest.id)) >= 0 ? entry : latest;
  }, null);
}

function averageScore(day) {
  return day.reduce((sum, entry) => sum + Number(entry.value), 0) / day.length;
}

// What longer charts, averages and trends count. A score's day is worth one
// point, the average of its entries, so a day logged five times doesn't
// outweigh one logged once. A day of sleep is its total, naps
// included. Other measurements
// keep every reading. Expects entries in date order.
export function getCalculationEntries(metric, metricEntries) {
  const entries = Array.isArray(metricEntries) ? metricEntries : [];
  const isSleep = metric?.key === "sleep";
  if (!isSleep && !isSubjectiveScoreMetric(metric)) return entries;

  const byDate = new Map();
  entries.forEach((entry) => {
    if (entry.value == null || !Number.isFinite(Number(entry.value))) return;
    byDate.set(entry.date, [...(byDate.get(entry.date) ?? []), entry]);
  });

  return Array.from(byDate.values(), (day) => {
    const last = day[day.length - 1];
    // Already a day's total (a screen passing its totals on): counting it
    // again would leave only the nap it ends with.
    if (isSleep && day.length === 1 && last.napHours !== undefined) return last;
    // `napHours` is the part of the day's total that the naps added.
    if (isSleep && day.some(isNap)) {
      const { totalHours, napHours } = summarizeSleepDay(day);
      return { ...last, value: totalHours, napHours };
    }
    if (day.length === 1) return last;
    return { ...last, value: isSleep ? summarizeSleepDay(day).totalHours : averageScore(day) };
  });
}
