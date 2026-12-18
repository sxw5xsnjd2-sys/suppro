import { getUsernameError } from "@/features/stacks/stackPolicy";
import { normalizeProfileAge } from "@src/lib/onboarding";

// The profile screens, one question each, in the order they're shown.
export const PROFILE_STEPS = Object.freeze({
  NAME: "name",
  AGE: "age",
  USERNAME: "username",
  PHOTO: "photo",
});

export const MAX_NAME_LENGTH = 60;

// Between the privacy step (0.6) and Apple Health (0.98).
const STEP_PROGRESS = Object.freeze({
  [PROFILE_STEPS.NAME]: 0.67,
  [PROFILE_STEPS.AGE]: 0.74,
  [PROFILE_STEPS.USERNAME]: 0.82,
  [PROFILE_STEPS.PHOTO]: 0.9,
});

export function getProfileStepProgress(step) {
  return STEP_PROGRESS[step] ?? STEP_PROGRESS[PROFILE_STEPS.AGE];
}

// Only what the account is missing is asked for. The optional photo follows
// choosing a username, because it belongs to the same public profile.
export function getProfileSteps(missingFields) {
  const missing = new Set(missingFields);
  const steps = [
    PROFILE_STEPS.NAME,
    PROFILE_STEPS.AGE,
    PROFILE_STEPS.USERNAME,
  ].filter((step) => missing.has(step));
  if (missing.has(PROFILE_STEPS.USERNAME)) steps.push(PROFILE_STEPS.PHOTO);
  return steps;
}

// Whether a step's answer could be saved. The photo is optional.
export function isProfileStepAnswered(step, { name, age, username }) {
  if (step === PROFILE_STEPS.NAME) {
    const trimmed = typeof name === "string" ? name.trim() : "";
    return trimmed.length > 0 && trimmed.length <= MAX_NAME_LENGTH;
  }
  if (step === PROFILE_STEPS.AGE) return normalizeProfileAge(age) !== null;
  if (step === PROFILE_STEPS.USERNAME) return !getUsernameError(username);
  return true;
}

// The first step whose required answer is missing, or null when none is.
export function getFirstUnansweredStep(steps, answers) {
  return steps.find((step) => !isProfileStepAnswered(step, answers)) ?? null;
}

// Where to reopen: the step the member was on, but never past a required
// question they haven't answered.
export function getResumeStep(steps, answers, savedStep) {
  const savedIndex = Math.max(0, steps.indexOf(savedStep));
  const unanswered = getFirstUnansweredStep(steps, answers);
  const limit = unanswered ? steps.indexOf(unanswered) : steps.length - 1;
  return steps[Math.min(savedIndex, limit)] ?? null;
}
