import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import {
  createProfilePhotoError,
  getBase64ByteLength,
  getCentredSquareCrop,
  PROFILE_PHOTO_ERROR_KINDS,
  PROFILE_PHOTO_MAX_UPLOAD_BYTES,
  PROFILE_PHOTO_QUALITIES,
  PROFILE_PHOTO_SIZE,
  validatePickedPhoto,
} from "@/features/stacks/profilePhotoPolicy";

// Photo library only (no camera). The system picker runs out of process on
// iOS 14+ and Android 13+, so it normally needs no permission prompt.
export async function pickProfilePhoto() {
  // Loaded on demand so an app binary built before expo-image-picker was added
  // only fails here (with a friendly message), not when the Me tab loads.
  let ImagePicker;
  try {
    ImagePicker = await import("expo-image-picker");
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

  return prepareProfilePhoto(asset.uri);
}

// Centre-crops to a square (the editor may not return an exact square) and
// re-encodes as a 512 x 512 JPEG, which also drops the original metadata.
export async function prepareProfilePhoto(uri) {
  const context = ImageManipulator.manipulate(uri);
  let original;
  let image;
  try {
    original = await context.renderAsync();
    const crop = getCentredSquareCrop(original);
    if (!crop) throw createProfilePhotoError(PROFILE_PHOTO_ERROR_KINDS.UNSUPPORTED);

    context
      .crop(crop)
      .resize({ width: PROFILE_PHOTO_SIZE, height: PROFILE_PHOTO_SIZE });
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
