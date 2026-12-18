import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Linking } from "react-native";
import { useFocusEffect } from "expo-router";
import {
  fetchOwnProfilePhoto,
  removeOwnProfilePhoto,
  uploadOwnProfilePhoto,
} from "@/features/stacks/profilePhotoApi";
import {
  pickProfilePhoto,
  preloadProfilePhotoPicker,
} from "@/features/stacks/profilePhotoPicker";
import {
  getProfilePhotoErrorKind,
  getProfilePhotoErrorMessage,
  PROFILE_PHOTO_ERROR_KINDS,
} from "@/features/stacks/profilePhotoPolicy";

/* ----------------------------------------
   The signed-in member's photo URL (memory only)
----------------------------------------- */
// Kept per account so switching accounts never shows the previous member's
// photo. Nothing is persisted: the server is the source of truth, so the photo
// follows the member across sign-outs and devices.
const ALERT_DISMISS_DELAY_MS = 350;
let ownPhoto = { accountId: null, url: null };
let latestRequest = 0;
const listeners = new Set();

function setOwnPhoto(next) {
  ownPhoto = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getOwnPhoto() {
  return ownPhoto;
}

export function useOwnProfilePhotoUrl(accountId) {
  const photo = useSyncExternalStore(subscribe, getOwnPhoto);
  return accountId && photo.accountId === accountId ? photo.url : null;
}

export async function refreshOwnProfilePhoto(accountId) {
  if (!accountId) return;
  const requestId = ++latestRequest;
  try {
    const url = await fetchOwnProfilePhoto();
    if (requestId === latestRequest) setOwnPhoto({ accountId, url });
  } catch {
    // Keep whatever is showing; the initials remain the fallback.
  }
}

function saveOwnPhoto(accountId, url) {
  latestRequest += 1;
  setOwnPhoto({ accountId, url });
}

// Uploads the member's new photo and shows it everywhere once it's stored.
// Onboarding starts this without waiting, so the next step isn't held up.
export async function uploadAndShowOwnProfilePhoto(accountId, base64) {
  const url = await uploadOwnProfilePhoto(base64);
  if (accountId) saveOwnPhoto(accountId, url);
  return url;
}

/* ----------------------------------------
   Editing (Me tab)
----------------------------------------- */
export function showProfilePhotoPickError(error) {
  if (getProfilePhotoErrorKind(error) === PROFILE_PHOTO_ERROR_KINDS.PERMISSION) {
    Alert.alert("Allow photo access", getProfilePhotoErrorMessage(error), [
      { text: "Not now", style: "cancel" },
      { text: "Open Settings", onPress: () => Linking.openSettings().catch(() => {}) },
    ]);
    return;
  }
  Alert.alert("Couldn't use that photo", getProfilePhotoErrorMessage(error));
}

// Tap the avatar -> choose from the photo library -> circular preview -> save.
// A photo needs a username, because it belongs to the public profile.
export function useProfilePhotoEditor({ accountId, hasProfile, onRequireUsername }) {
  const ownerId = hasProfile ? accountId : null;
  const photoUrl = useOwnProfilePhotoUrl(ownerId);
  const [preview, setPreview] = useState(null);
  const [picking, setPicking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const pickingRef = useRef(false);

  useFocusEffect(
    useCallback(() => {
      refreshOwnProfilePhoto(ownerId);
      if (ownerId) preloadProfilePhotoPicker();
    }, [ownerId])
  );

  const choosePhoto = useCallback(async () => {
    if (pickingRef.current) return;
    pickingRef.current = true;
    setPicking(true);
    try {
      const picked = await pickProfilePhoto();
      if (picked) setPreview({ ...picked, saving: false, error: "" });
    } catch (error) {
      showProfilePhotoPickError(error);
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  }, []);

  const savePhoto = useCallback(async () => {
    if (!preview || preview.saving || !ownerId) return;
    setPreview((current) => current && { ...current, saving: true, error: "" });
    try {
      const url = await uploadOwnProfilePhoto(preview.base64);
      saveOwnPhoto(ownerId, url);
      setPreview(null);
    } catch (error) {
      setPreview(
        (current) =>
          current && { ...current, saving: false, error: getProfilePhotoErrorMessage(error) }
      );
    }
  }, [ownerId, preview]);

  const removePhoto = useCallback(async () => {
    if (!ownerId) return;
    setRemoving(true);
    try {
      await removeOwnProfilePhoto();
      saveOwnPhoto(ownerId, null);
    } catch (error) {
      Alert.alert("Couldn't remove your photo", getProfilePhotoErrorMessage(error));
    } finally {
      setRemoving(false);
    }
  }, [ownerId]);

  const confirmRemove = useCallback(() => {
    Alert.alert(
      "Remove profile picture?",
      "Your initials will show instead.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: removePhoto },
      ]
    );
  }, [removePhoto]);

  const openPhotoOptions = useCallback(() => {
    if (picking || removing) return;
    if (!ownerId) {
      Alert.alert(
        "Set your username first",
        "Your profile picture is part of your public profile, so choose a username before adding one.",
        [
          { text: "Not now", style: "cancel" },
          { text: "Set username", onPress: onRequireUsername },
        ]
      );
      return;
    }
    if (!photoUrl) {
      choosePhoto();
      return;
    }
    // Three buttons at most, so this also works as an Android alert. The
    // picker opens once the alert has gone: iOS can't present it mid-dismissal.
    Alert.alert("Profile picture", undefined, [
      { text: "Choose new photo", onPress: () => setTimeout(choosePhoto, ALERT_DISMISS_DELAY_MS) },
      { text: "Remove photo", style: "destructive", onPress: confirmRemove },
      { text: "Cancel", style: "cancel" },
    ]);
  }, [choosePhoto, confirmRemove, onRequireUsername, ownerId, photoUrl, picking, removing]);

  return {
    photoUrl,
    // Includes preparing a just-chosen photo, so the avatar shows a spinner
    // rather than nothing happening.
    busy: removing || picking || Boolean(preview?.saving),
    hasPhoto: Boolean(photoUrl),
    openPhotoOptions,
    previewProps: {
      visible: Boolean(preview),
      photoUri: preview?.uri ?? null,
      saving: Boolean(preview?.saving),
      errorMessage: preview?.error ?? "",
      onSave: savePhoto,
      onChooseAnother: choosePhoto,
      onCancel: () => setPreview(null),
    },
  };
}
