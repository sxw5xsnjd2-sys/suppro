// Jewel tones that sit on the lavender-to-peach page: a tint for icons,
// labels and chart marks, and a soft wash for icon circles.
export const GROUP_ACCENTS = {
  Recovery: { tint: "#4B3FA8", soft: "#EEEBFA" },
  Cognition: { tint: "#8A55B8", soft: "#F3EBFA" },
  "Daily wellbeing": { tint: "#3D8794", soft: "#E3F1F2" },
  Load: { tint: "#C0566F", soft: "#FAE7EC" },
  Symptoms: { tint: "#B4663D", soft: "#F8EBE1" },
  Training: { tint: "#4C8A5E", soft: "#E5F1E8" },
  Hormones: { tint: "#A27D36", soft: "#F6EEDB" },
  Measurements: { tint: "#3B4677", soft: "#E8EAF5" },
};

// Naps, stacked on the night's sleep (Recovery's indigo) in the sleep chart.
// Amber is its opposite: the two stay apart for colour-blind members too, and
// both stand out from the white card.
export const NAP_TINT = "#C77F1A";

export function accentForMetric(metric) {
  return GROUP_ACCENTS[metric?.group] ?? GROUP_ACCENTS.Measurements;
}
