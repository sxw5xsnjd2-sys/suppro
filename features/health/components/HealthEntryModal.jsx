import React, { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Text, TextInput } from "@/components/common/ui/AppText";
import { appTheme, colors } from "@/theme";
import {
  EntrySheet,
  entrySheetStyles as styles,
  formatDisplayDate,
} from "@/features/health/components/EntrySheet";
import { accentForMetric } from "@/features/health/groupAccents";
import { useHealthStore } from "@/features/health/store";
import {
  createManualEntryId,
  currentTimeKey,
  getEntryTime,
  todayDateKey,
} from "@/features/health/entries";
import {
  BLOOD_PRESSURE_METRIC_KEY,
  MANUAL_ENTRY_SOURCE,
  TRACKER_TYPES,
  defaultEntryValue,
  isBloodPressureMetric,
  isValidBloodPressureValue,
  normalizeBloodPressureValue,
  normalizeMetric,
  normalizeNumericValue,
  parseNumericText,
} from "@/features/health/metricDefinitions";

function humanizeMetricKey(metricKey) {
  if (!metricKey) return "Metric";
  return metricKey
    .split("_")
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

// Logs a new entry for today, or edits the one named by `entryId`.
export function HealthEntryModal({ visible, metric, entryId = null, onClose }) {
  const addEntry = useHealthStore((s) => s.addEntry);
  const updateEntry = useHealthStore((s) => s.updateEntry);
  const entries = useHealthStore((s) => s.entries);
  const metrics = useHealthStore((s) => s.metrics);

  const selectedMetric = useMemo(() => {
    if (!metric) return null;
    const existing = (metrics ?? []).find((m) => m?.key === metric);
    return (
      normalizeMetric(existing) ||
      normalizeMetric({
        key: metric,
        label: humanizeMetricKey(metric),
        trackerType: TRACKER_TYPES.SCALE,
        enabled: true,
      })
    );
  }, [metric, metrics]);

  const accent = useMemo(() => accentForMetric(selectedMetric ?? {}), [selectedMetric]);

  const [scaleValue, setScaleValue] = useState(5);
  const [numericInput, setNumericInput] = useState("");
  const [bpSystolicInput, setBpSystolicInput] = useState("");
  const [bpDiastolicInput, setBpDiastolicInput] = useState("");
  const [textInput, setTextInput] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  // Filled in once each time the sheet opens, so an Apple Health sync or
  // midnight can't replace what's being typed or move it to another day.
  const [opened, setOpened] = useState(false);
  const [date, setDate] = useState(todayDateKey);
  const [time, setTime] = useState(null);

  if (visible !== opened && selectedMetric) {
    setOpened(visible);
    if (visible) {
      const existing = entryId
        ? (entries ?? []).find((e) => e.id === entryId) ?? null
        : null;
      fillFrom(existing);
      setDate(existing?.date ?? todayDateKey());
      setTime(existing ? getEntryTime(existing) : currentTimeKey());
    }
  }

  function fillFrom(existing) {
    const def = defaultEntryValue(selectedMetric);
    setTextInput("");
    setNumericInput("");
    setBpSystolicInput("");
    setBpDiastolicInput("");
    setNote(existing?.note ?? "");
    setError("");

    if (selectedMetric.trackerType === TRACKER_TYPES.TEXT) {
      setTextInput(String(existing?.value ?? ""));
    } else if (selectedMetric.trackerType === TRACKER_TYPES.SCALE) {
      const v = existing ? normalizeNumericValue(existing.value, selectedMetric) : null;
      setScaleValue(Number.isFinite(v) ? v : typeof def === "number" ? def : 5);
    } else if (isBloodPressureMetric(selectedMetric)) {
      const bp = normalizeBloodPressureValue(existing?.value);
      setBpSystolicInput(String(bp?.systolic ?? def ?? 120));
      setBpDiastolicInput(String(bp?.diastolic ?? 80));
    } else {
      const num = existing ? Number(existing.value) : NaN;
      setNumericInput(String(Number.isFinite(num) ? num : def ?? ""));
    }
  }

  if (!metric || !selectedMetric) return null;

  const isScale = selectedMetric.trackerType === TRACKER_TYPES.SCALE;
  const isBP = metric === BLOOD_PRESSURE_METRIC_KEY;
  const isNumeric =
    (selectedMetric.trackerType === TRACKER_TYPES.NUMBER ||
      selectedMetric.trackerType === TRACKER_TYPES.HOURS) &&
    !isBP;
  const isText = selectedMetric.trackerType === TRACKER_TYPES.TEXT;

  const canSave = isText
    ? textInput.trim().length > 0
    : isScale
    ? Number.isFinite(scaleValue)
    : isBP
    ? isValidBloodPressureValue({ systolic: bpSystolicInput, diastolic: bpDiastolicInput })
    : parseNumericText(numericInput) != null;

  const handleSave = () => {
    setError("");
    let value;

    if (isText) {
      const trimmed = textInput.trim();
      if (!trimmed) { setError("Please enter text for this metric."); return; }
      value = trimmed;
    } else if (isScale) {
      const v = normalizeNumericValue(scaleValue, selectedMetric);
      if (!Number.isFinite(v)) { setError("Please select a valid score."); return; }
      value = v;
    } else if (isBP) {
      const bp = normalizeBloodPressureValue({ systolic: bpSystolicInput, diastolic: bpDiastolicInput });
      if (!isValidBloodPressureValue(bp)) { setError("Please enter valid systolic and diastolic values."); return; }
      value = bp;
    } else {
      const parsed = parseNumericText(numericInput);
      if (parsed == null) { setError("Please enter a numeric value."); return; }
      const v = normalizeNumericValue(parsed, selectedMetric);
      if (!Number.isFinite(v)) { setError("Please enter a valid numeric value."); return; }
      value = v;
    }

    const trimmedNote = note.trim() || undefined;
    if (entryId) {
      updateEntry(entryId, { value, note: trimmedNote });
    } else {
      addEntry({
        id: createManualEntryId(),
        type: metric,
        value,
        date,
        // Saved after midnight: keep the time that belongs to the date shown.
        time: date === todayDateKey() ? currentTimeKey() : time,
        source: MANUAL_ENTRY_SOURCE,
        note: trimmedNote,
      });
    }
    onClose();
  };

  const label = selectedMetric.label || humanizeMetricKey(metric);
  return (
    <EntrySheet
      visible={visible}
      title={label}
      subtitle={[formatDisplayDate(date), entryId ? time : null].filter(Boolean).join(", ")}
      onClose={onClose}
    >
      {/* Score picker */}
      {isScale && (
        <View style={styles.section}>
          <View style={styles.scoreHeader}>
            <Text style={styles.inputLabel}>Score</Text>
            <View style={[styles.scoreBadge, { borderColor: accent.tint }]}>
              <Text style={[styles.scoreBadgeText, { color: accent.tint }]}>
                {scaleValue} / {selectedMetric.max ?? 10}
              </Text>
            </View>
          </View>
          <View style={styles.scoreGrid}>
            {Array.from({ length: (selectedMetric.max ?? 10) - (selectedMetric.min ?? 1) + 1 }, (_, i) => {
              const v = (selectedMetric.min ?? 1) + i;
              const active = v === scaleValue;
              return (
                <Pressable
                  key={v}
                  accessibilityRole="button"
                  accessibilityLabel={`${v} out of ${selectedMetric.max ?? 10}`}
                  accessibilityState={{ selected: active }}
                  onPress={() => { setScaleValue(v); setError(""); }}
                  style={[
                    styles.scoreBtn,
                    active && { backgroundColor: accent.tint, borderColor: accent.tint },
                  ]}
                >
                  <Text style={[styles.scoreBtnText, active && styles.scoreBtnTextActive]}>
                    {v}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.scoreRangeLabels}>
            <Text style={styles.scoreRangeLabel}>{selectedMetric.lowLabel ?? "Low"}</Text>
            <Text style={styles.scoreRangeLabel}>{selectedMetric.highLabel ?? "High"}</Text>
          </View>
        </View>
      )}

      {/* Numeric input */}
      {isNumeric && (
        <View style={styles.section}>
          <Text style={styles.inputLabel}>
            {selectedMetric.unit ? `Value (${selectedMetric.unit})` : "Value"}
          </Text>
          <View style={styles.inputRow}>
            <TextInput
              value={numericInput}
              onChangeText={(v) => { setNumericInput(v); setError(""); }}
              placeholder={selectedMetric.placeholder ?? "0"}
              placeholderTextColor={colors.text.muted}
              style={[styles.input, styles.inputFlex]}
              keyboardType="decimal-pad"
            />
            {selectedMetric.unit ? (
              <View style={styles.unitPill}>
                <Text style={styles.unitPillText}>{selectedMetric.unit}</Text>
              </View>
            ) : null}
          </View>
        </View>
      )}

      {/* Blood pressure */}
      {isBP && (
        <View style={styles.section}>
          <Text style={styles.inputLabel}>Blood pressure (mmHg)</Text>
          <View style={styles.inputRow}>
            <TextInput
              value={bpSystolicInput}
              onChangeText={(v) => { setBpSystolicInput(v); setError(""); }}
              placeholder="Systolic"
              placeholderTextColor={colors.text.muted}
              style={[styles.input, styles.inputFlex]}
              keyboardType="decimal-pad"
            />
            <Text style={styles.bpSlash}>/</Text>
            <TextInput
              value={bpDiastolicInput}
              onChangeText={(v) => { setBpDiastolicInput(v); setError(""); }}
              placeholder="Diastolic"
              placeholderTextColor={colors.text.muted}
              style={[styles.input, styles.inputFlex]}
              keyboardType="decimal-pad"
            />
            <View style={styles.unitPill}>
              <Text style={styles.unitPillText}>mmHg</Text>
            </View>
          </View>
        </View>
      )}

      {/* Text entry */}
      {isText && (
        <View style={styles.section}>
          <Text style={styles.inputLabel}>Entry</Text>
          <TextInput
            value={textInput}
            onChangeText={(v) => { setTextInput(v); setError(""); }}
            placeholder={selectedMetric.placeholder ?? "Write your entry…"}
            placeholderTextColor={colors.text.muted}
            style={[styles.input, styles.textarea]}
            multiline
          />
        </View>
      )}

      {/* Note */}
      <View style={styles.section}>
        <Text style={styles.inputLabel}>Note (optional)</Text>
        <TextInput
          value={note}
          onChangeText={setNote}
          placeholder="Add a note…"
          placeholderTextColor={colors.text.muted}
          style={[styles.input, styles.noteArea]}
          multiline
        />
      </View>

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {/* Save */}
      <Pressable
        accessibilityRole="button"
        onPress={handleSave}
        disabled={!canSave}
        style={({ pressed }) => [
          styles.saveBtn,
          { backgroundColor: canSave ? accent.tint : appTheme.colors.surfaceMuted },
          pressed && { opacity: 0.82 },
        ]}
      >
        <Text style={[styles.saveBtnText, { color: canSave ? "#FFFFFF" : colors.text.muted }]}>
          {entryId ? "Save changes" : "Save"}
        </Text>
      </Pressable>
    </EntrySheet>
  );
}
