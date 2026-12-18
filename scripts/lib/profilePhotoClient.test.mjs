import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function loadModule(relativePath, dependencies, exportNames) {
  const source = readFileSync(
    new URL(`../../${relativePath}`, import.meta.url),
    "utf8"
  );
  const transformed = source
    .replace(/^import[\s\S]*?from\s+"[^"]+";\n/gm, "")
    .replace(/^export (const|function|async function) /gm, "$1 ");
  const names = Object.keys(dependencies);
  const factory = new Function(
    ...names,
    `${transformed}\nreturn { ${exportNames.join(", ")} };`
  );
  return factory(...names.map((name) => dependencies[name]));
}

function source(relativePath) {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");
}

const photo = loadModule("features/stacks/profilePhotoPolicy.js", {}, [
  "getBase64ByteLength",
  "getCentredSquareCrop",
  "getPickedPhotoType",
  "getProfilePhotoCacheKey",
  "getProfilePhotoErrorKind",
  "getProfilePhotoErrorMessage",
  "isNearlySquare",
  "PROFILE_PHOTO_ERROR_KINDS",
  "PROFILE_PHOTO_MAX_SOURCE_BYTES",
  "PROFILE_PHOTO_MAX_UPLOAD_BYTES",
  "PROFILE_PHOTO_SIZE",
  "validatePickedPhoto",
]);
const discovery = loadModule(
  "features/stacks/discoveryPolicy.js",
  { STACK_ITEM_TYPES: {}, SUPPLEMENT_PRODUCT_PREFIX: "product:" },
  ["getReportReasons", "REPORT_REASONS"]
);
const serverPolicy = source("supabase/functions/_shared/profile-avatar-policy.js");
const KINDS = photo.PROFILE_PHOTO_ERROR_KINDS;

/* ---------- Picking and preparing ---------- */
test("common iOS and Android photo formats are accepted", () => {
  for (const mimeType of ["image/jpeg", "image/jpg", "image/png", "image/heic", "image/heif", "image/webp", "image/gif"]) {
    assert.equal(photo.validatePickedPhoto({ uri: "file:///p", type: "image", mimeType }).ok, true, mimeType);
  }
  // No MIME type reported: fall back to the file name, then the URI.
  assert.equal(photo.getPickedPhotoType({ fileName: "IMG_0001.HEIC" }), "image/heic");
  assert.equal(photo.getPickedPhotoType({ uri: "content://media/photo.webp?x=1" }), "image/webp");
  assert.equal(photo.getPickedPhotoType({ uri: "ph://ABC" }), "");
  assert.equal(photo.validatePickedPhoto({ uri: "ph://ABC", type: "image" }).ok, true, "unknown types are re-encoded and checked by the server");
});

test("videos, documents and oversized files are refused", () => {
  for (const asset of [
    { uri: "file:///v.mov", type: "video", mimeType: "video/quicktime" },
    { uri: "file:///a.svg", type: "image", mimeType: "image/svg+xml" },
    { uri: "file:///a.tiff", type: "image", mimeType: "image/tiff" },
    { uri: "file:///a.pdf", mimeType: "application/pdf" },
    { uri: "" },
    null,
  ]) {
    assert.deepEqual(photo.validatePickedPhoto(asset), { ok: false, kind: KINDS.UNSUPPORTED }, JSON.stringify(asset));
  }
  assert.deepEqual(
    photo.validatePickedPhoto({ uri: "file:///big.jpg", mimeType: "image/jpeg", fileSize: photo.PROFILE_PHOTO_MAX_SOURCE_BYTES + 1 }),
    { ok: false, kind: KINDS.TOO_LARGE }
  );
});

test("photos are centre-cropped to a square and sized to 512 x 512 within the server's limits", () => {
  assert.deepEqual(photo.getCentredSquareCrop({ width: 4032, height: 3024 }), { originX: 504, originY: 0, width: 3024, height: 3024 });
  assert.deepEqual(photo.getCentredSquareCrop({ width: 1080, height: 1921 }), { originX: 0, originY: 420, width: 1080, height: 1080 });
  assert.deepEqual(photo.getCentredSquareCrop({ width: 512, height: 512 }), { originX: 0, originY: 0, width: 512, height: 512 });
  assert.equal(photo.getCentredSquareCrop({ width: 0, height: 10 }), null);
  assert.equal(photo.getCentredSquareCrop({}), null);

  assert.equal(photo.PROFILE_PHOTO_SIZE, 512);
  assert.match(serverPolicy, /PROFILE_AVATAR_MIN_SIDE = 128/u);
  assert.match(serverPolicy, /PROFILE_AVATAR_MAX_SIDE = 1024/u);
  assert.equal(photo.PROFILE_PHOTO_MAX_UPLOAD_BYTES, 1024 * 1024);
  assert.match(serverPolicy, /PROFILE_AVATAR_MAX_BYTES = 1024 \* 1024/u);
  assert.equal(photo.getBase64ByteLength(Buffer.from("hello!!").toString("base64")), 7);
  assert.equal(photo.getBase64ByteLength(Buffer.from("hello!").toString("base64")), 6);
  assert.equal(photo.getBase64ByteLength(""), 0);

  const picker = source("features/stacks/profilePhotoPicker.js");
  assert.match(picker, /launchImageLibraryAsync\(/u);
  assert.doesNotMatch(picker, /^import .*"expo-image-picker"/mu, "loaded on demand so older binaries don't crash");
  assert.match(picker, /ImagePicker = await loadImagePicker\(\);/u);
  assert.doesNotMatch(picker, /launchCameraAsync|requestCameraPermissions/u, "no camera yet");
  assert.match(picker, /allowsEditing: true/u);
  assert.match(picker, /aspect: \[1, 1\]/u);
  assert.match(picker, /mediaTypes: \["images"\]/u);
  assert.match(picker, /exif: false/u);
  assert.match(picker, /context\.crop\(crop\);\s*\}\s*context\.resize\(\{ width: PROFILE_PHOTO_SIZE, height: PROFILE_PHOTO_SIZE \}\);\s*image = await context\.renderAsync\(\);/u);
  assert.match(picker, /format: SaveFormat\.JPEG/u);
});

test("upload errors get useful messages, including denied photo access", () => {
  const cases = [
    [{ code: "ERR_MISSING_PHOTO_LIBRARY_PERMISSION", message: "Missing photo library permission" }, KINDS.PERMISSION],
    [{ status: 409, code: "username_required" }, KINDS.USERNAME_REQUIRED],
    [{ status: 413, code: "image_too_large" }, KINDS.TOO_LARGE],
    [{ status: 400, code: "image_not_square" }, KINDS.UNSUPPORTED],
    [{ status: 429, isQuotaLimited: true }, KINDS.RATE_LIMITED],
    [{ status: 401 }, KINDS.SIGNED_OUT],
    [{ status: null }, KINDS.OFFLINE],
    [{ status: 500, code: "upload_failed" }, KINDS.FAILED],
  ];
  for (const [error, kind] of cases) {
    assert.equal(photo.getProfilePhotoErrorKind(error), kind, JSON.stringify(error));
    assert.ok(photo.getProfilePhotoErrorMessage(error).length > 10);
  }
  assert.match(photo.getProfilePhotoErrorMessage({ code: "permission" }), /Settings/u);

  const editor = source("features/stacks/ownProfilePhoto.js");
  assert.match(editor, /Linking\.openSettings\(\)/u);
  assert.match(editor, /"Allow photo access"/u);
});

/* ---------- Showing photos ---------- */
test("avatars are circular, fall back to initials and only cache photos in memory", () => {
  const avatar = source("features/stacks/components/ProfileAvatar.jsx");
  assert.match(avatar, /borderRadius: size \/ 2/u);
  assert.match(avatar, /overflow: "hidden"/u);
  assert.match(avatar, /cachePolicy="memory"/u);
  assert.doesNotMatch(avatar, /memory-disk|cachePolicy="disk"/u);
  assert.match(avatar, /onError=\{\(\) => setFailedUrl\(imageUrl\)\}/u, "a broken photo falls back to initials");
  assert.match(avatar, /\{initials\}/u);

  assert.equal(
    photo.getProfilePhotoCacheKey("https://x.supabase.co/storage/v1/object/sign/profile-pictures/a/b.jpg?token=1"),
    photo.getProfilePhotoCacheKey("https://x.supabase.co/storage/v1/object/sign/profile-pictures/a/b.jpg?token=2"),
    "re-signed URLs reuse the in-memory image"
  );
  assert.equal(photo.getProfilePhotoCacheKey(null), undefined);
});

test("the Me tab shows the photo, opens change/remove options and previews before saving", () => {
  const me = source("app/(tabs)/profile.jsx");
  assert.match(me, /useProfilePhotoEditor\(/u);
  assert.match(me, /imageUrl=\{photo\.photoUrl\}/u);
  assert.match(me, /onPress=\{photo\.openPhotoOptions\}/u);
  assert.match(me, /<ProfilePhotoPreviewModal /u);
  assert.match(me, /<VisibilityPill subject="Profile"/u, "privacy indicators stay");
  assert.doesNotMatch(me, /requireSubscriptionAccess\([^)]*photo/iu, "photos don't need Premium");

  const editor = source("features/stacks/ownProfilePhoto.js");
  assert.match(editor, /"Choose new photo"/u);
  assert.match(editor, /"Remove photo"/u);
  assert.match(editor, /"Set your username first"/u);
  assert.doesNotMatch(editor, /AsyncStorage|SecureStore|persist\(/u, "the photo URL is never persisted");
  assert.doesNotMatch(editor, /useSubscriptionAccess|hasActiveAccess/u);

  const preview = source("features/stacks/components/ProfilePhotoPreviewModal.jsx");
  assert.match(preview, /<ProfileAvatar username=\{username\} imageUrl=\{photoUri\} size=\{PREVIEW_SIZE\} \/>/u);
  assert.match(preview, /<ActivityIndicator/u, "uploads show a loading indicator");
  assert.match(preview, /errorMessage \?/u);
  assert.match(preview, /"Choose another"/u);
});

test("Discover People and profiles show photos from the server's signed URLs only", () => {
  const people = source("app/people/index.jsx");
  assert.match(people, /imageUrl=\{person\.avatarUrl\}/u);
  const profile = source("app/people/[publicId].jsx");
  assert.match(profile, /imageUrl=\{member\.avatarUrl\}/u);
  assert.match(profile, /size=\{128\}/u, "a larger photo on the profile");
  const api = source("features/stacks/discoveryApi.js");
  assert.match(api, /avatarUrl: typeof profile\.avatarUrl === "string"/u);

  for (const file of ["features/stacks/profilePhotoApi.js", "features/stacks/ownProfilePhoto.js", "app/people/index.jsx", "app/people/[publicId].jsx"]) {
    const code = source(file);
    assert.doesNotMatch(code, /\.storage\b|createSignedUrl|getPublicUrl|profile-pictures/u, `${file} has no direct Storage access`);
  }
  assert.match(source("features/stacks/profilePhotoApi.js"), /supabase\.functions\.invoke\(\s*PROFILE_AVATAR_FUNCTION/u);
});

/* ---------- Moderation ---------- */
test("profile pictures can be reported, and the option only appears when there is a photo", () => {
  const values = (reasons) => reasons.map((reason) => reason.value);
  assert.ok(values(discovery.getReportReasons({ hasPhoto: true })).includes("inappropriate_photo"));
  assert.ok(!values(discovery.getReportReasons({ hasPhoto: false })).includes("inappropriate_photo"));
  assert.equal(discovery.getReportReasons({ hasPhoto: true }).length, discovery.REPORT_REASONS.length);

  // Reasons are chosen from a list, not an Alert (Android shows at most three
  // alert buttons).
  const profile = source("app/people/[publicId].jsx");
  assert.match(profile, /<ReportReasonSheet/u);
  assert.match(profile, /getReportReasons\(\{ hasPhoto: Boolean\(profile\?\.avatarUrl\) \}\)/u);
  assert.doesNotMatch(profile, /REPORT_REASONS\.map/u);

  const guidelines = source("app/me/community.jsx");
  assert.match(guidelines, /profile pictures/u);
  assert.match(source("docs/stacks-moderation.md"), /remove_profile_photo/u);
});

/* ---------- Native configuration ---------- */
test("the photo library permission is declared without adding camera or microphone permissions", () => {
  const config = source("app.config.js");
  assert.match(config, /"expo-image-picker",\s*\{\s*photosPermission:/u);
  assert.match(config, /microphonePermission: false/u, "blocks Android RECORD_AUDIO");
  // After expo-camera, so expo-camera's iOS microphone string survives.
  assert.ok(config.indexOf('"expo-image-picker",') > config.indexOf('"expo-camera",'));
  assert.match(source("package.json"), /"expo-image-picker": "~17\.0\.\d+"/u);
});

test("a square photo from the editor is resized in one pass, without measuring it first", () => {
  assert.equal(photo.isNearlySquare({ width: 3024, height: 3024 }), true);
  assert.equal(photo.isNearlySquare({ width: 3024, height: 3020 }), true, "a pixel or two off");
  assert.equal(photo.isNearlySquare({ width: 4032, height: 3024 }), false);
  assert.equal(photo.isNearlySquare({ width: 1080, height: 1921 }), false);
  assert.equal(photo.isNearlySquare({}), false, "unknown size: measure it");
  assert.equal(photo.isNearlySquare({ width: 0, height: 0 }), false);

  const picker = source("features/stacks/profilePhotoPicker.js");
  // The full-size decode used only to measure runs just for non-square photos.
  assert.match(picker, /if \(!isNearlySquare\(size\)\) \{\s*original = await context\.renderAsync\(\);/u);
  assert.match(picker, /prepareProfilePhoto\(asset\.uri, asset\)/u);
  // The picker's code is loaded once and can be warmed up in advance.
  assert.match(picker, /imagePickerModule \?\?= import\("expo-image-picker"\)/u);
  assert.match(picker, /export function preloadProfilePhotoPicker\(\)/u);
});

test("onboarding doesn't wait for the photo upload, and shows progress while preparing", () => {
  const profile = source("src/features/onboarding/OnboardingProfileScreen.jsx");
  assert.doesNotMatch(profile, /await uploadOwnProfilePhoto|await uploadAndShowOwnProfilePhoto/u);
  assert.match(profile, /uploadAndShowOwnProfilePhoto\(accountId, chosenPhoto\.base64\)\.catch\(/u);
  assert.match(profile, /Your profile picture couldn't be uploaded/u);
  assert.match(profile, /preparing=\{preparingPhoto\}/u);
  assert.match(profile, /if \(offersPhoto\) preloadProfilePhotoPicker\(\);/u);
  const editor = source("features/stacks/ownProfilePhoto.js");
  assert.match(editor, /busy: removing \|\| picking \|\| Boolean\(preview\?\.saving\)/u);
  assert.match(editor, /const url = await uploadOwnProfilePhoto\(base64\);\s*if \(accountId\) saveOwnPhoto\(accountId, url\);/u);
});
