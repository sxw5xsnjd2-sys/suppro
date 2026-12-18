import { APPLE_HEALTH_ENTRY_SOURCE } from "./metricDefinitions";

// A day's sleep is its main sleep plus naps.
//  - Main sleep: Apple Health's figure, or the member's own, which replaces it.
//  - Naps the member adds: `kind: "nap"` with a `start` and `end` time.
// `periods` are [start, end] minutes from the day's midnight (negative for the
// evening before): when Apple Health recorded sleep. A correction keeps the
// periods it replaced, so a nap inside them still isn't counted twice.

export const NAP_KIND = "nap";

export function isNap(entry) {
  return entry?.kind === NAP_KIND;
}

export function timeToMinutes(time) {
  const match = /^(\d{2}):(\d{2})$/.exec(time ?? "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function minutesToTime(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function cleanPeriods(periods) {
  return (Array.isArray(periods) ? periods : []).filter(
    (period) =>
      Array.isArray(period) &&
      Number.isFinite(period[0]) &&
      Number.isFinite(period[1]) &&
      period[1] > period[0]
  );
}

// Minutes covered by at least one period: overlaps count once.
function coveredMinutes(periods) {
  let end = -Infinity;
  return cleanPeriods(periods)
    .sort((a, b) => a[0] - b[0])
    .reduce((sum, [from, to]) => {
      const added = Math.max(0, to - Math.max(from, end));
      end = Math.max(end, to);
      return sum + added;
    }, 0);
}

// How much of `periods` isn't already asleep in `recorded`.
export function newSleepMinutes(periods, recorded) {
  return coveredMinutes([...periods, ...recorded]) - coveredMinutes(recorded);
}

export function getNapPeriod(entry) {
  const start = timeToMinutes(entry?.start);
  const end = timeToMinutes(entry?.end);
  return start != null && end != null && end > start ? [start, end] : null;
}

// Expects one day's entries in the order they were logged, as returned by
// getEffectiveEntries.
export function summarizeSleepDay(dayEntries) {
  const entries = (dayEntries ?? []).filter(
    (entry) => entry?.value != null && Number.isFinite(Number(entry.value))
  );
  const naps = entries.filter(isNap);
  const mains = entries.filter((entry) => !isNap(entry));
  const own = mains.filter((entry) => entry.source !== APPLE_HEALTH_ENTRY_SOURCE);
  const apple = mains.find((entry) => entry.source === APPLE_HEALTH_ENTRY_SOURCE);

  // Before entries had a `time`, logging sleep again was how it was corrected
  // ("Update today"), so of those only the last one counts.
  const counted = own.length
    ? [...own.filter((entry) => !entry.time).slice(-1), ...own.filter((entry) => entry.time)]
    : apple
    ? [apple]
    : [];
  const mainHours = counted.reduce((sum, entry) => sum + Number(entry.value), 0);
  const recordedPeriods = cleanPeriods(
    own.length ? own.flatMap((entry) => entry.replacedPeriods ?? []) : apple?.periods
  );

  const napPeriods = naps.map(getNapPeriod).filter(Boolean);
  const loggedNapMinutes = napPeriods.reduce((sum, [from, to]) => sum + to - from, 0);
  const napMinutes = newSleepMinutes(napPeriods, recordedPeriods);

  return {
    // The entry "Edit sleep" changes: the longest, if there are several.
    mainEntry: counted.reduce(
      (longest, entry) =>
        longest && Number(longest.value) >= Number(entry.value) ? longest : entry,
      null
    ),
    mainHours,
    naps,
    napHours: napMinutes / 60,
    overlapMinutes: loggedNapMinutes - napMinutes,
    recordedPeriods,
    totalHours: mainHours + napMinutes / 60,
  };
}
