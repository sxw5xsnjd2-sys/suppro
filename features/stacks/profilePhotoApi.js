import { getNonAnonymousAccessToken } from "@src/lib/authState";
import { normalizeEdgeFunctionInvokeError } from "@src/lib/edgeFunctionErrors";
import { supabase } from "@src/lib/supabase";

// The member's own profile picture, through the profile-avatar Edge Function.
// The app has no direct Storage access: the bucket is private and the
// function only ever acts on the signed-in member's own photo.
const PROFILE_AVATAR_FUNCTION = "profile-avatar";

function createProfilePhotoRequestError(fields) {
  const error = new Error(fields.message || "Your photo couldn't be saved.");
  Object.assign(error, fields);
  return error;
}

async function callProfileAvatar(body, { signal } = {}) {
  const { data: sessionData, error: sessionError } =
    await supabase.auth.getSession();
  if (sessionError) throw sessionError;

  const accessToken = getNonAnonymousAccessToken(sessionData?.session);
  if (!accessToken) {
    throw createProfilePhotoRequestError({ status: 401, code: "signed_out" });
  }

  const { data, error } = await supabase.functions.invoke(
    PROFILE_AVATAR_FUNCTION,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      body,
      signal,
    }
  );

  if (error) {
    const normalized = await normalizeEdgeFunctionInvokeError(error, {
      fallbackMessage: "Your photo couldn't be saved.",
      unauthorizedMessage: "Sign in again to change your photo.",
    });
    throw createProfilePhotoRequestError(normalized);
  }

  return data ?? {};
}

function toAvatarUrl(data) {
  const url = data?.avatar?.url;
  return typeof url === "string" && url ? url : null;
}

// A short-lived URL for the member's own photo, or null when there isn't one.
export async function fetchOwnProfilePhoto({ signal } = {}) {
  return toAvatarUrl(await callProfileAvatar({ action: "get" }, { signal }));
}

export async function uploadOwnProfilePhoto(base64) {
  return toAvatarUrl(await callProfileAvatar({ action: "upload", image: base64 }));
}

export async function removeOwnProfilePhoto() {
  await callProfileAvatar({ action: "remove" });
  return null;
}
