// Dose-adequacy assessments ("Meets target dose", "Underdosed", "Above target
// range", ...) compare a label amount with SUPPRO's research-based targets.
// They are part of SUPPRO Premium. The label amount itself, the overall score
// and safety information stay free, and neutral states such as "Dose target
// unavailable" aren't assessments, so they show for everyone.
//
// Bands come from recommendedDoseScoring.js (DOSE_BANDS).
const ASSESSMENT_DOSE_BANDS = new Set([
  "optimal",
  "effective_below_target",
  "underdosed",
  "severely_underdosed",
  "above_target",
]);

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function isDoseAssessment(ingredient) {
  return ASSESSMENT_DOSE_BANDS.has(trimString(ingredient?.doseBand));
}

// What the ingredient row shows under its label amount:
//   { kind: "none" }                       nothing to show
//   { kind: "status", label }              shown to everyone
//   { kind: "assessment", label, doseBand } Premium members
//   { kind: "locked" }                     free members: an upgrade prompt
//                                          in place of the assessment
export function resolveDoseStatusDisplay({ ingredient, hasActiveAccess = false }) {
  const label = trimString(ingredient?.dosePresentation?.statusLabel);
  if (!label) return { kind: "none" };
  if (!isDoseAssessment(ingredient)) return { kind: "status", label };
  if (hasActiveAccess !== true) return { kind: "locked" };
  return { kind: "assessment", label, doseBand: trimString(ingredient.doseBand) };
}
