import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import {
  createProfilePhotoError,
  getBase64ByteLength,
  getCentredSquareCrop,
  isNearlySquare,
  PROFILE_PHOTO_ERROR_KINDS,
  PROFILE_PHOTO_MAX_UPLOAD_BYTES,
  PROFILE_PHOTO_QUALITIES,
  PROFILE_PHOTO_SIZE,
  validatePickedPhoto,
} from "@/features/stacks/profilePhotoPolicy";
import { markTapTiming, startTapTiming } from "@src/lib/tapTiming";

// Loaded on demand so an app binary built before expo-image-picker was added
// only fails here (with a friendly message), not when the Me tab loads.
let imagePickerModule = null;
function loadImagePicker() {
  imagePickerModule ??= import("expo-image-picker").catch((error) => {
    imagePickerModule = null;
    throw error;
  });
  return imagePickerModule;
}

// Screens that offer a photo call this when they open, so the picker's code is
// ready by the time it's tapped (in development builds Metro sends it on
// first use, which delayed the first tap).
export function preloadProfilePhotoPicker() {
  loadImagePicker().catch(() => {});
}

// Photo library only (no camera). The system picker runs out of process on
// iOS 14+ and Android 13+, so it normally needs no permission prompt.
export async function pickProfilePhoto() {
  startTapTiming("photo:pick");
  let ImagePicker;
  try {
    ImagePicker = await loadImagePicker();
  } catch (error) {
    throw createProfilePhotoError(PROFILE_PHOTO_ERROR_KINDS.UNAVAILABLE, error?.message);
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsEditing: true,
    aspect: [1, 1],
    allowsMultipleSelection: false,
    quality: 1,
    exif: false,
    base64: false,
    // Hands HEIC over as JPEG where the OS can, for the widest compatibility.
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });

  const asset = result?.canceled ? null : result?.assets?.[0];
  if (!asset) return null;

  const validation = validatePickedPhoto(asset);
  if (!validation.ok) throw createProfilePhotoError(validation.kind);

  markTapTiming("photo chosen");
  const prepared = await prepareProfilePhoto(asset.uri, asset);
  markTapTiming("photo ready");
  return prepared;
}

// Centre-crops to a square (the editor may not return an exact square) and
// re-encodes as a 512 x 512 JPEG, which also drops the original metadata.
// size is the picker's width and height: a (nearly) square photo is resized
// in one pass; otherwise it's decoded once to measure it for the crop.
export async function prepareProfilePhoto(uri, size) {
  const context = ImageManipulator.manipulate(uri);
  let original;
  let image;
  try {
    if (!isNearlySquare(size)) {
      original = await context.renderAsync();
      const crop = getCentredSquareCrop(original);
      if (!crop) throw createProfilePhotoError(PROFILE_PHOTO_ERROR_KINDS.UNSUPPORTED);
      context.crop(crop);
    }

    context.resize({ width: PROFILE_PHOTO_SIZE, height: PROFILE_PHOTO_SIZE });
    image = await context.renderAsync();

    for (const compress of PROFILE_PHOTO_QUALITIES) {
      const saved = await image.saveAsync({
        base64: true,
        compress,
        format: SaveFormat.JPEG,
      });
      const base64 = typeof saved?.base64 === "string" ? saved.base64 : "";
      if (base64 && getBase64ByteLength(base64) <= PROFILE_PHOTO_MAX_UPLOAD_BYTES) {
        return { uri: saved.uri, base64 };
      }
    }
    throw createProfilePhotoError(PROFILE_PHOTO_ERROR_KINDS.TOO_LARGE);
  } catch (error) {
    if (error?.photoErrorKind) throw error;
    // The image couldn't be decoded (for example an unsupported format).
    throw createProfilePhotoError(PROFILE_PHOTO_ERROR_KINDS.UNSUPPORTED, error?.message);
  } finally {
    image?.release();
    original?.release();
    context.release();
  }
}
