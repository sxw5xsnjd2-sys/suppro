import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "@/components/common/ui/AppText";
import { SegmentedControl } from "@/components/common/ui";
import { appTheme, colors, typography } from "@/theme";
import { DoseTimePicker } from "@/features/supplements/components/DoseTimePicker";
import {
  EntrySheet,
  entrySheetStyles,
  formatDisplayDate,
} from "@/features/health/components/EntrySheet";
import {
  createManualEntryId,
  currentTimeKey,
  todayDateKey,
} from "@/features/health/entries";
import { accentForMetric } from "@/features/health/groupAccents";
import {
  APPLE_HEALTH_ENTRY_SOURCE,
  MANUAL_ENTRY_SOURCE,
  PRESET_METRICS_BY_KEY,
  formatHours,
  splitHours,
} from "@/features/health/metricDefinitions";
import { getEffectiveEntries } from "@/features/health/selectors";
import {
  NAP_KIND,
  getNapPeriod,
  isNap,
  minutesToTime,
  newSleepMinutes,
  summarizeSleepDay,
  timeToMinutes,
} from "@/features/health/sleep";
import { useHealthStore } from "@/features/health/store";

const METRIC = PRESET_METRICS_BY_KEY.sleep;
const DEFAULT_NAP = { start: 14 * 60, end: 14 * 60 + 30 };
const MAX_SLEEP_MINUTES = 24 * 60;

function defaultNap(date) {
  if (date !== todayDateKey()) return DEFAULT_NAP;
  const end = Math.floor(timeToMinutes(currentTimeKey()) / 5) * 5;
  return end >= 30 ? { start: end - 30, end } : DEFAULT_NAP;
}

function parseWhole(text) {
  const trimmed = String(text).trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed === "" ? 0 : NaN;
}

// Logs or edits sleep for `date`: its main sleep, or a nap that adds to it.
// `entryId` opens one of the member's own entries. `editsSleep` goes straight
// to the day's main sleep, for an Apple Health row.
export function SleepEntryModal({
  visible,
  date,
  entryId = null,
  editsSleep = false,
  onClose,
}) {
  const effectiveEntries = useHealthStore((state) => getEffectiveEntries(state));
  const addEntry = useHealthStore((state) => state.addEntry);
  const updateEntry = useHealthStore((state) => state.updateEntry);
  const accent = useMemo(() => accentForMetric(METRIC), []);

  const [opened, setOpened] = useState(false);
  // What was recorded when the sheet opened, so a sync can't change the form
  // while it's being filled in.
  const [context, setContext] = useState(null);
  const [mode, setMode] = useState("sleep");
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [nap, setNap] = useState(DEFAULT_NAP);
  const [napField, setNapField] = useState("start");
  const [notes, setNotes] = useState({ sleep: "", nap: "" });

  if (visible !== opened) {
    setOpened(visible);
    if (visible) {
      const entry = effectiveEntries.find((item) => item.id === entryId) ?? null;
      const day = entry?.date ?? date;
      const dayEntries = effectiveEntries.filter(
        (item) => item.type === METRIC.key && item.date === day
      );
      const summary = summarizeSleepDay(dayEntries);
      const sleepEntry = entry && !isNap(entry) ? entry : summary.mainEntry;
      const ownSleep = sleepEntry?.source === APPLE_HEALTH_ENTRY_SOURCE ? null : sleepEntry;
      const duration = splitHours(sleepEntry?.value ?? METRIC.defaultValue);

      setContext({ date: day, entry, dayEntries, summary, sleepEntry, ownSleep });
      setMode(
        entry
          ? isNap(entry)
            ? "nap"
            : "sleep"
          : summary.mainEntry && !editsSleep
          ? "nap"
          : "sleep"
      );
      setHours(String(duration.hours));
      setMinutes(String(duration.minutes));
      const period = entry && getNapPeriod(entry);
      setNap(period ? { start: period[0], end: period[1] } : defaultNap(day));
      setNapField("start");
      setNotes({
        sleep: ownSleep?.note ?? "",
        nap: entry && isNap(entry) ? entry.note ?? "" : "",
      });
    }
  }

  if (!context) return null;

  const { entry, summary, sleepEntry, ownSleep } = context;
  const isNapMode = mode === "nap";
  const note = notes[mode];

  // ── Sleep ──
  const hourCount = parseWhole(hours);
  const minuteCount = parseWhole(minutes);
  const sleepMinutes = hourCount * 60 + minuteCount;
  const hasDuration = Boolean(hours.trim() || minutes.trim());
  const sleepError = !hasDuration
    ? ""
    : !Number.isFinite(sleepMinutes) || minuteCount > 59
    ? "Enter whole hours, and minutes from 0 to 59."
    : sleepMinutes > MAX_SLEEP_MINUTES
    ? "A day has 24 hours at most."
    : "";
  const replacesApple = sleepEntry?.source === APPLE_HEALTH_ENTRY_SOURCE;

  // ── Nap ──
  const napMinutes = nap.end - nap.start;
  const otherNaps = summary.naps
    .filter((item) => item.id !== entry?.id)
    .map(getNapPeriod)
    .filter(Boolean);
  const addedMinutes =
    napMinutes > 0
      ? newSleepMinutes([[nap.start, nap.end]], [...summary.recordedPeriods, ...otherNaps])
      : 0;
  const napError =
    napMinutes <= 0
      ? "The nap needs to end after it starts."
      : context.date === todayDateKey() && nap.end > timeToMinutes(currentTimeKey())
      ? "This nap hasn't finished yet."
      : addedMinutes === 0 && !entry
      ? "This time is already recorded as sleep, so there's nothing to add."
      : "";

  const error = isNapMode ? napError : sleepError;
  const canSave = !error && (isNapMode || hasDuration);

  // ── What saving would store ──
  const edited = isNapMode ? entry : ownSleep;
  const trimmedNote = note.trim() || undefined;
  const changes = isNapMode
    ? {
        value: napMinutes / 60,
        time: minutesToTime(nap.start),
        start: minutesToTime(nap.start),
        end: minutesToTime(nap.end),
        note: trimmedNote,
      }
    : { value: sleepMinutes / 60, note: trimmedNote };
  const buildNewEntry = () => ({
    id: createManualEntryId(),
    type: METRIC.key,
    date: context.date,
    source: MANUAL_ENTRY_SOURCE,
    ...(isNapMode
      ? { kind: NAP_KIND }
      : {
          // Sleep added to an earlier day has no time of its own.
          time: context.date === todayDateKey() ? currentTimeKey() : undefined,
          ...(replacesApple
            ? { replacesAppleHealth: true, replacedPeriods: sleepEntry.periods ?? [] }
            : {}),
        }),
    ...changes,
  });

  // The same sum the charts use, on the day as it would be after saving.
  const getDayTotal = () => {
    const next = edited
      ? context.dayEntries.map((item) =>
          item.id === edited.id ? { ...item, ...changes } : item
        )
      : [...context.dayEntries, buildNewEntry()];
    return summarizeSleepDay(next).totalHours;
  };

  const handleSave = () => {
    if (!canSave) return;
    const unchangedAppleSleep =
      !isNapMode &&
      replacesApple &&
      !trimmedNote &&
      sleepMinutes === Math.round(Number(sleepEntry.value) * 60);

    if (edited) updateEntry(edited.id, changes);
    else if (!unchangedAppleSleep) addEntry(buildNewEntry());
    onClose();
  };

  const choices = summary.mainEntry
    ? [
        { key: "nap", label: "Add a nap" },
        { key: "sleep", label: "Edit sleep" },
      ]
    : [
        { key: "sleep", label: "Log sleep" },
        { key: "nap", label: "Add a nap" },
      ];
  const overlap = napMinutes - addedMinutes;

  return (
    <EntrySheet
      visible={visible}
      title={METRIC.label}
      subtitle={formatDisplayDate(context.date)}
      onClose={onClose}
    >
      {!entry && !editsSleep ? (
        <SegmentedControl
          options={choices}
          value={mode}
          onChange={setMode}
          accessibilityLabel="What to log"
        />
      ) : null}

      {isNapMode ? (
        <View style={entrySheetStyles.section}>
          <View style={entrySheetStyles.inputRow}>
            {[
              ["start", "Started"],
              ["end", "Ended"],
            ].map(([field, label]) => {
              const active = napField === field;
              return (
                <Pressable
                  key={field}
                  accessibilityRole="button"
                  accessibilityLabel={`${label} ${minutesToTime(nap[field])}`}
                  accessibilityState={{ selected: active }}
                  onPress={() => setNapField(field)}
                  style={[
                    entrySheetStyles.input,
                    entrySheetStyles.inputFlex,
                    active && { borderColor: accent.tint },
                  ]}
                >
                  <Text style={entrySheetStyles.inputLabel}>{label}</Text>
                  <Text style={styles.timeValue}>{minutesToTime(nap[field])}</Text>
                </Pressable>
              );
            })}
          </View>
          <DoseTimePicker
            key={napField}
            value={nap[napField]}
            onChange={(next) =>
              setNap((current) => ({
                ...current,
                [napField]: typeof next === "function" ? next(current[napField]) : next,
              }))
            }
          />
        </View>
      ) : (
        <View style={entrySheetStyles.section}>
          <Text style={entrySheetStyles.inputLabel}>
            {summary.naps.length ? "Time asleep, without the naps you added" : "Time asleep"}
          </Text>
          <View style={entrySheetStyles.inputRow}>
            {[
              ["Hours", "hr", hours, setHours],
              ["Minutes", "min", minutes, setMinutes],
            ].map(([label, unit, value, setValue]) => (
              <React.Fragment key={label}>
                <TextInput
                  accessibilityLabel={label}
                  value={value}
                  onChangeText={setValue}
                  placeholder="0"
                  placeholderTextColor={colors.text.muted}
                  style={[entrySheetStyles.input, entrySheetStyles.inputFlex]}
                  keyboardType="number-pad"
                  maxLength={2}
                  selectTextOnFocus
                />
                <View style={entrySheetStyles.unitPill}>
                  <Text style={entrySheetStyles.unitPillText}>{unit}</Text>
                </View>
              </React.Fragment>
            ))}
          </View>
          {replacesApple || ownSleep?.replacesAppleHealth ? (
            <Text style={styles.hint}>
              {"This replaces Apple Health's figure in Suppro only. Apple Health isn't changed."}
            </Text>
          ) : null}
        </View>
      )}

      {error ? (
        <Text style={[entrySheetStyles.errorText, styles.summary]}>{error}</Text>
      ) : canSave ? (
        <Text style={styles.hint}>
          {isNapMode && overlap > 0
            ? `${formatHours(overlap / 60)} of this is already recorded as sleep, so it isn't counted again. `
            : ""}
          <Text style={styles.total}>{`Total for the day: ${formatHours(getDayTotal())}`}</Text>
        </Text>
      ) : null}

      <View style={entrySheetStyles.section}>
        <Text style={entrySheetStyles.inputLabel}>Note (optional)</Text>
        <TextInput
          value={note}
          onChangeText={(text) => setNotes((current) => ({ ...current, [mode]: text }))}
          placeholder="Add a note…"
          placeholderTextColor={colors.text.muted}
          style={[entrySheetStyles.input, entrySheetStyles.noteArea]}
          multiline
        />
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !canSave }}
        onPress={handleSave}
        disabled={!canSave}
        style={({ pressed }) => [
          entrySheetStyles.saveBtn,
          { backgroundColor: canSave ? accent.tint : appTheme.colors.surfaceMuted },
          pressed && styles.pressed,
        ]}
      >
        <Text
          style={[
            entrySheetStyles.saveBtnText,
            { color: canSave ? "#FFFFFF" : colors.text.muted },
          ]}
        >
          {entry || (!isNapMode && summary.mainEntry)
            ? "Save changes"
            : isNapMode
            ? "Add nap"
            : "Save"}
        </Text>
      </Pressable>
    </EntrySheet>
  );
}

const styles = StyleSheet.create({
  timeValue: {
    fontFamily: typography.fontFamily.bodySemiBold,
    fontSize: 18,
    color: appTheme.colors.textStrong,
    marginTop: 2,
  },
  hint: {
    fontFamily: typography.fontFamily.body,
    fontSize: 13,
    lineHeight: 19,
    color: colors.text.secondary,
  },
  total: {
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  summary: {
    marginTop: 0,
  },
  pressed: {
    opacity: 0.82,
  },
});
