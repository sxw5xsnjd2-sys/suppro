// Profile picture rules shared by the picker, the upload and the screens.
// Mirrors supabase/functions/_shared/profile-avatar-policy.js: the server
// re-checks every upload and only accepts a square JPEG of up to 1 MB.
export const PROFILE_PHOTO_SIZE = 512;
export const PROFILE_PHOTO_QUALITIES = Object.freeze([0.82, 0.65, 0.5]);
export const PROFILE_PHOTO_MAX_UPLOAD_BYTES = 1024 * 1024;
// Phone photos (including HEIC and ProRAW previews) are well under this.
export const PROFILE_PHOTO_MAX_SOURCE_BYTES = 40 * 1024 * 1024;
export const PROFILE_PHOTO_SOURCE_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/heic",
  "image/heif",
  "image/webp",
  "image/gif",
]);

const EXTENSION_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  heic: "image/heic",
  heif: "image/heif",
  webp: "image/webp",
  gif: "image/gif",
};

export const PROFILE_PHOTO_ERROR_KINDS = Object.freeze({
  PERMISSION: "permission",
  UNSUPPORTED: "unsupported",
  TOO_LARGE: "too_large",
  USERNAME_REQUIRED: "username_required",
  RATE_LIMITED: "rate_limited",
  SIGNED_OUT: "signed_out",
  OFFLINE: "offline",
  UNAVAILABLE: "unavailable",
  FAILED: "failed",
});

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function getExtension(value) {
  const match = trimString(value).toLowerCase().split("?")[0].match(/\.([a-z0-9]+)$/u);
  return match ? match[1] : "";
}

export function createProfilePhotoError(kind, message) {
  const error = new Error(message || kind);
  error.photoErrorKind = kind;
  return error;
}

// iOS and Android don't always report a MIME type, so fall back to the name.
export function getPickedPhotoType(asset) {
  const mimeType = trimString(asset?.mimeType).toLowerCase();
  if (mimeType === "image/jpg") return "image/jpeg";
  if (mimeType) return mimeType;
  return (
    EXTENSION_TYPES[getExtension(asset?.fileName)] ??
    EXTENSION_TYPES[getExtension(asset?.uri)] ??
    ""
  );
}

export function validatePickedPhoto(asset) {
  if (!trimString(asset?.uri) || (asset?.type && asset.type !== "image")) {
    return { ok: false, kind: PROFILE_PHOTO_ERROR_KINDS.UNSUPPORTED };
  }
  const type = getPickedPhotoType(asset);
  // An unknown type is allowed through: the image is re-encoded as JPEG on
  // the device and the server checks the result.
  if (type && !PROFILE_PHOTO_SOURCE_TYPES.includes(type)) {
    return { ok: false, kind: PROFILE_PHOTO_ERROR_KINDS.UNSUPPORTED };
  }
  const fileSize = Number(asset?.fileSize);
  if (Number.isFinite(fileSize) && fileSize > PROFILE_PHOTO_MAX_SOURCE_BYTES) {
    return { ok: false, kind: PROFILE_PHOTO_ERROR_KINDS.TOO_LARGE };
  }
  return { ok: true };
}

// The largest centred square, in whole pixels.
export function getCentredSquareCrop({ width, height }) {
  const sourceWidth = Math.floor(Number(width));
  const sourceHeight = Math.floor(Number(height));
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) return null;

  const side = Math.min(sourceWidth, sourceHeight);
  return {
    originX: Math.floor((sourceWidth - side) / 2),
    originY: Math.floor((sourceHeight - side) / 2),
    width: side,
    height: side,
  };
}

// The picker's editor (aspect 1:1) returns a square, or within a pixel or
// two of one. Such a photo is resized straight to 512 x 512 without decoding
// it first just to measure it; a square's size doesn't depend on rotation.
export function isNearlySquare({ width, height } = {}, tolerance = 0.01) {
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0) || !(h > 0)) return false;
  return Math.abs(w - h) <= Math.max(w, h) * tolerance;
}

export function getBase64ByteLength(base64) {
  const value = trimString(base64);
  if (!value) return 0;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

// Signed URLs change on every request; the object path does not. Images are
// only cached in memory, never on disk.
export function getProfilePhotoCacheKey(url) {
  const value = trimString(url);
  if (!value) return undefined;
  return `profile-photo:${value.split("?")[0]}`;
}

export function isPhotoPermissionError(error) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return text.includes("permission");
}

export function getProfilePhotoErrorKind(error) {
  if (error?.photoErrorKind) return error.photoErrorKind;
  if (isPhotoPermissionError(error)) return PROFILE_PHOTO_ERROR_KINDS.PERMISSION;

  const code = trimString(error?.code).toLowerCase();
  const status = Number(error?.status);
  if (code === "username_required" || status === 409) {
    return PROFILE_PHOTO_ERROR_KINDS.USERNAME_REQUIRED;
  }
  if (code === "image_too_large" || status === 413) {
    return PROFILE_PHOTO_ERROR_KINDS.TOO_LARGE;
  }
  if (["invalid_image", "image_not_square", "invalid_image_size"].includes(code)) {
    return PROFILE_PHOTO_ERROR_KINDS.UNSUPPORTED;
  }
  if (status === 429 || error?.isQuotaLimited) return PROFILE_PHOTO_ERROR_KINDS.RATE_LIMITED;
  if (status === 401) return PROFILE_PHOTO_ERROR_KINDS.SIGNED_OUT;
  if (error?.status === null || status === 0) return PROFILE_PHOTO_ERROR_KINDS.OFFLINE;
  return PROFILE_PHOTO_ERROR_KINDS.FAILED;
}

const PROFILE_PHOTO_ERROR_COPY = {
  [PROFILE_PHOTO_ERROR_KINDS.PERMISSION]:
    "SUPPRO doesn't have access to your photos. You can allow it in Settings.",
  [PROFILE_PHOTO_ERROR_KINDS.UNSUPPORTED]:
    "That file can't be used as a profile picture. Please choose a JPEG, PNG, HEIC or WebP photo.",
  [PROFILE_PHOTO_ERROR_KINDS.TOO_LARGE]:
    "That photo is too large. Please choose a smaller one.",
  [PROFILE_PHOTO_ERROR_KINDS.USERNAME_REQUIRED]:
    "Set your username before adding a profile picture.",
  [PROFILE_PHOTO_ERROR_KINDS.RATE_LIMITED]:
    "You've changed your photo a lot recently. Please wait a few minutes and try again.",
  [PROFILE_PHOTO_ERROR_KINDS.SIGNED_OUT]: "Sign in again to change your photo.",
  [PROFILE_PHOTO_ERROR_KINDS.OFFLINE]:
    "You seem to be offline. Check your connection and try again.",
  [PROFILE_PHOTO_ERROR_KINDS.UNAVAILABLE]:
    "Choosing a photo needs the latest version of SUPPRO. Please update the app.",
  [PROFILE_PHOTO_ERROR_KINDS.FAILED]:
    "Your photo couldn't be saved. Please try again.",
};

export function getProfilePhotoErrorMessage(error) {
  return PROFILE_PHOTO_ERROR_COPY[getProfilePhotoErrorKind(error)];
}
