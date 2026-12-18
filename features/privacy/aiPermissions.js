import { Alert } from "react-native";
import { router } from "expo-router";
import { create } from "zustand";
import { AI_PRIVACY_VERSION } from "@/supabase/functions/_shared/ai-privacy";
import {
  PRIVACY_SETTINGS_ROUTE,
  PrivacyChoiceError,
  loadPrivacyChoices,
  privacyChoiceTitle,
  savePrivacyChoices,
} from "./privacyChoices";

export { AI_PRIVACY_VERSION };

// Bumped whenever this device saves a privacy choice, so Home's AI summary
// re-checks its permission straight away.
export const useAiPermissionChanges = create((set) => ({
  revision: 0,
  notify: () => set(({ revision }) => ({ revision: revision + 1 })),
}));

function notifyPrivacyChange() {
  useAiPermissionChanges.getState().notify();
}

export async function setAiPermission(userId, feature, allowed) {
  await savePrivacyChoices(userId, { [feature]: allowed }, { onSaved: notifyPrivacyChange });
}

export async function loadAiPermissions(userId) {
  const { recorded } = await loadPrivacyChoices(userId);
  return new Set(["chat", "summary", "photo"].filter((feature) => recorded[feature] === true));
}

export { notifyPrivacyChange };

export function openPrivacySettings() {
  router.push(PRIVACY_SETTINGS_ROUTE);
}

// Shown only when the member tries to use a feature they haven't allowed:
// never automatically, and never as a way to allow it here.
// The wording shared by the prompt and by screens that explain it in place.
export function aiPermissionOffCopy(feature) {
  const title = privacyChoiceTitle(feature);
  return {
    title: `${title} is turned off`,
    message: `${title} is currently turned off. You can enable it in your Privacy settings.`,
    openLabel: "Open Privacy Settings",
    dismissLabel: "Not now",
  };
}

// onOpenSettings runs just before Privacy Settings opens, so a screen that
// resets when it regains focus can keep what the member was doing.
export function showAiPermissionOffPrompt(feature, { onOpenSettings } = {}) {
  const copy = aiPermissionOffCopy(feature);
  Alert.alert(
    copy.title,
    copy.message,
    [
      { text: copy.dismissLabel, style: "cancel" },
      {
        text: copy.openLabel,
        onPress: () => {
          onOpenSettings?.();
          openPrivacySettings();
        },
      },
    ],
    { cancelable: true }
  );
}

export const AI_PERMISSION_CHECK_FAILED_MESSAGE =
  "We couldn't check your privacy settings, so nothing has been sent. Check your connection and try again.";

// Resolves true when this account has allowed the feature. Otherwise shows
// the "turned off" prompt and resolves false; nothing is sent. Throws when
// the setting can't be checked (for example offline), so nothing is sent then
// either.
export async function ensureAiPermission(userId, feature, options) {
  let permissions;
  try {
    permissions = await loadAiPermissions(userId);
  } catch {
    throw new PrivacyChoiceError(AI_PERMISSION_CHECK_FAILED_MESSAGE);
  }
  if (permissions.has(feature)) return true;
  showAiPermissionOffPrompt(feature, options);
  return false;
}

// Before starting a flow that will send information to AI (for example
// opening the label-photo camera): resolves true when this account has
// allowed the feature. Otherwise it shows the "turned off" prompt, or says
// the setting couldn't be checked (offline), and resolves false. It never
// asks to allow the feature in place, and a member who has allowed it sees
// nothing. A second tap while a check is running is ignored.
const startChecks = new Set();
export async function confirmAiPermissionBeforeStart(userId, feature, options) {
  if (!userId || startChecks.has(feature)) return false;
  startChecks.add(feature);
  try {
    return await ensureAiPermission(userId, feature, options);
  } catch {
    Alert.alert(
      "Couldn't check your privacy settings",
      "Check your connection and try again. Nothing has been sent.",
    );
    return false;
  } finally {
    startChecks.delete(feature);
  }
}

