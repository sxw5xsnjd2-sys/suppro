import { supabase } from "@src/lib/supabase";
import { AI_PRIVACY_VERSION } from "@/supabase/functions/_shared/ai-privacy";

// SUPPRO's optional privacy choices: one list for onboarding, the Privacy
// screen and the "turned off" prompts. Every choice is off until the member
// turns it on; a missing record means off. Nothing here involves Apple
// Health (it stays on the device), the phone's own permission prompts,
// public profile or Stack sharing, or Premium: allowing a feature never
// unlocks a paid one.
//
// AI choices are stored in ai_permissions (feature, policy_version, allowed,
// decided_at: the server sets the time). Service measurement is stored in
// measurement_preferences, separately, so the AI controls work without the
// measurement schema. Measurement also stays globally off on the server
// (AGGREGATE_MEASUREMENT_ENABLED) whatever a member chooses.

// The wording version members agree to. Stored with every choice
// (policy_version); a choice recorded under another version doesn't count,
// so raising this asks every member again (renewed consent).
export const PRIVACY_CHOICES_VERSION = AI_PRIVACY_VERSION;

export const PRIVACY_SETTINGS_ROUTE = "/privacy-settings";
// Where members find the Privacy screen: the Profile tab -> Settings -> Privacy.
export const PRIVACY_SETTINGS_LOCATION = "Profile → Settings → Privacy";
export const PRIVACY_POLICY_URL = "https://suppro.co.uk/privacy";

// description: the full wording (Settings -> Privacy). shortDescription: the
// onboarding step's wording, which must still name the information used and
// every company that receives it.
export const PRIVACY_CHOICES = Object.freeze([
  {
    key: "chat",
    title: "AI Chat",
    description:
      "Ask SUPPRO's assistant about supplements. Your question, recent messages and supplement routine are sent to OpenAI to write each answer. Part of Premium.",
    shortDescription:
      "Your questions, recent messages and supplement routine go to OpenAI for answers.",
    premium: true,
  },
  {
    key: "summary",
    title: "Personalised AI summaries",
    description:
      "A personalised summary on Home. Your supplement adherence and evidence summaries are sent to OpenAI to write it. When this is off, Home shows a summary made on your phone. Part of Premium.",
    shortTitle: "AI summaries",
    shortDescription:
      "Your adherence and evidence summaries go to OpenAI for your Home summary.",
    premium: true,
  },
  {
    key: "photo",
    title: "AI-powered label scanning",
    description:
      "Read a supplement label from photos when its barcode isn't found. Your photos and the text read from them are sent to Microsoft Azure and OpenAI. Keep faces, addresses and prescription details out of shot.",
    shortDescription:
      "Label photos and text go to Microsoft Azure and OpenAI. Keep personal info out of view.",
  },
  {
    key: "measurement",
    title: "Service measurement",
    description:
      "Help us improve SUPPRO by counting things like how often scanned products are found and how long lookups take. Only totals are kept, and they stay in SUPPRO's own database at Supabase. No barcodes, products or account details.",
    shortDescription:
      "Helps improve SUPPRO by counting things like scans. Totals only, in our Supabase database.",
  },
]);

export const PRIVACY_CHOICE_KEYS = Object.freeze(PRIVACY_CHOICES.map((choice) => choice.key));
export const AI_CHOICE_KEYS = Object.freeze(["chat", "summary", "photo"]);

export function privacyChoiceTitle(key) {
  return PRIVACY_CHOICES.find((choice) => choice.key === key)?.title ?? "This feature";
}

// Every optional choice off: the starting point for a new account, and
// "Decline all" / "Turn off all".
export function allChoicesOff() {
  return Object.fromEntries(PRIVACY_CHOICE_KEYS.map((key) => [key, false]));
}

// Every optional choice on: only for the member's own tap on "Allow all".
export function allChoicesOn() {
  return Object.fromEntries(PRIVACY_CHOICE_KEYS.map((key) => [key, true]));
}

// Recorded decisions (true/false) with null for never decided, read as off.
export function choicesWithDefaults(recorded) {
  return Object.fromEntries(PRIVACY_CHOICE_KEYS.map((key) => [key, recorded?.[key] === true]));
}

export class PrivacyChoiceError extends Error {
  constructor(message, { failed = [] } = {}) {
    super(message);
    this.name = "PrivacyChoiceError";
    this.failed = failed;
  }
}

// The longest a member waits to hear that their choices can't be read. Being
// offline fails at once; this covers a connection that never answers.
export const PRIVACY_CHECK_TIMEOUT_MS = 6000;
const LOAD_FAILED_MESSAGE =
  "We couldn't load your privacy settings. Check your connection and try again.";

// A read that takes too long counts as a failed read, so the answer is never
// assumed: whatever was waiting on it doesn't go ahead.
function withinTimeLimit(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new PrivacyChoiceError(LOAD_FAILED_MESSAGE)),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The signed-in, non-anonymous account must still be the one the choice is
// for, before and after every read or write (account switching).
async function requireAccount(expectedUserId) {
  const { data, error } = await supabase.auth.getSession();
  const user = data?.session?.user;
  if (error || !expectedUserId || user?.id !== expectedUserId || user.is_anonymous) {
    throw new PrivacyChoiceError("Sign in again to change your privacy settings.");
  }
}

// PostgREST / Postgres codes for a table or column that doesn't exist yet.
const MISSING_RELATION_CODES = new Set(["42P01", "PGRST205", "42703", "PGRST204"]);

// { chat, summary, photo, measurement }: true, false or null (never decided).
// measurementAvailable is false when the measurement table can't be read (for
// example before its migration): the AI choices still work.
// Supabase quietly repeats a failed read for about seven seconds (after 1, 2
// and 4), which a member waiting on a tap would sit through while offline. It
// is off here; the app's launch check, which nobody waits on, turns it on.
export function loadPrivacyChoices(
  userId,
  { retry = false, timeoutMs = PRIVACY_CHECK_TIMEOUT_MS } = {},
) {
  const reading = readPrivacyChoices(userId, retry);
  return retry ? reading : withinTimeLimit(reading, timeoutMs);
}

async function readPrivacyChoices(userId, retry) {
  await requireAccount(userId);
  const [ai, measurement] = await Promise.all([
    supabase.from("ai_permissions").select("feature, policy_version, allowed").eq("user_id", userId).retry(retry),
    // "*" so this works before and after the receipt columns were added.
    supabase.from("measurement_preferences").select("*").eq("user_id", userId).retry(retry).maybeSingle(),
  ]);
  if (ai.error) throw new PrivacyChoiceError(LOAD_FAILED_MESSAGE);
  // Only a missing table means measurement isn't offered; any other failure
  // (offline) is a failed read, never "nothing to ask".
  if (measurement.error && !MISSING_RELATION_CODES.has(measurement.error.code)) {
    throw new PrivacyChoiceError(LOAD_FAILED_MESSAGE);
  }
  await requireAccount(userId);
  const recorded = { chat: null, summary: null, photo: null, measurement: null };
  for (const row of ai.data ?? []) {
    if (row.policy_version === PRIVACY_CHOICES_VERSION && AI_CHOICE_KEYS.includes(row.feature)) {
      recorded[row.feature] = row.allowed === true;
    }
  }
  const measurementAvailable = !measurement.error;
  if (measurementAvailable && measurement.data &&
      (measurement.data.policy_version ?? PRIVACY_CHOICES_VERSION) === PRIVACY_CHOICES_VERSION) {
    recorded.measurement = measurement.data.enabled === true;
  }
  return { recorded, measurementAvailable };
}

// Whether the member has made every choice (so onboarding needn't ask).
export function hasRecordedEveryChoice({ recorded, measurementAvailable }) {
  return PRIVACY_CHOICE_KEYS.every((key) =>
    key === "measurement" && !measurementAvailable ? true : recorded?.[key] === true || recorded?.[key] === false
  );
}

async function writeChoice(userId, key, allowed) {
  if (key === "measurement") {
    const { error } = await supabase.rpc("set_measurement_preference", { p_user_id: userId, p_enabled: allowed });
    if (error) throw error;
    return;
  }
  const { error } = await supabase.rpc("set_ai_permission", {
    p_user_id: userId, p_feature: key, p_policy_version: AI_PRIVACY_VERSION, p_allowed: allowed,
  });
  if (error) throw error;
}

// Saves the given choices ({ key: boolean }) for this account. Choices that
// are turned off are written first, so a failure part-way never leaves a
// feature on that the member meant to turn off. Throws PrivacyChoiceError
// listing what wasn't saved; anything not saved stays as it was (off when
// never decided). onSaved runs after any successful write.
export async function savePrivacyChoices(userId, choices, { onSaved = null } = {}) {
  await requireAccount(userId);
  const entries = PRIVACY_CHOICE_KEYS
    .filter((key) => typeof choices?.[key] === "boolean")
    .map((key) => [key, choices[key]])
    .sort(([, left], [, right]) => Number(left) - Number(right));
  const failed = [];
  let savedAny = false;
  for (const [key, allowed] of entries) {
    try {
      await writeChoice(userId, key, allowed);
      savedAny = true;
    } catch {
      failed.push(key);
    }
  }
  if (savedAny) onSaved?.();
  await requireAccount(userId);
  if (failed.length > 0) {
    throw new PrivacyChoiceError(
      failed.length === entries.length
        ? "We couldn't save your privacy choices. Check your connection and try again."
        : `We couldn't save every choice (${failed.map(privacyChoiceTitle).join(", ")}). Try again.`,
      { failed }
    );
  }
}
