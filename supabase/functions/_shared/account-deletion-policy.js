import { removeProfileAvatarFolder } from "./profile-avatar-policy.js"

// Account deletion, in an order that can't leave a half-deleted account:
//
//   1. Profile pictures. They live in Storage, which database deletes don't
//      reach, and their folder name comes from the public profile row. If this
//      fails nothing else has changed and the member can try again.
//   2. The sign-in record (auth.users). Every table holding a member's data
//      hangs off it or off profiles with ON DELETE CASCADE, and a trigger on
//      profiles clears the rate-limit counters, so Postgres removes all of it
//      in one transaction: either everything goes, or nothing does.
//   3. A sweep of any rate-limit counters left by an account without a profile.
//
// Repeating a deletion is safe. If the first answer was lost on the way back,
// the next request finds no such user and reports success, so the app still
// clears the device.

const DELETE_FAILED_MESSAGE =
  "We couldn't delete your account just now. You're still signed in, so please try again in a moment."
const AUTH_REQUIRED_MESSAGE = "Please sign in again to delete your account."

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

// GoTrue verifies the token's signature before it looks the user up, so this
// code only ever comes back for a genuine token whose account is gone.
export function isMissingUserError(error) {
  const code = trimString(error?.code).toLowerCase()
  return code === "user_not_found"
}

export function createAccountDeletionHandler({
  getUser,
  getAvatarState,
  avatarStorage,
  deleteUser,
  deleteQuotaRows,
  corsHeaders = {},
  logger = console,
}) {
  function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    })
  }

  function errorResponse(code, error, status) {
    return jsonResponse({ code, error }, status)
  }

  // The stage and database code only: never the member's id or details.
  function logFailure(stage, error) {
    logger.error("[delete-account] failed", {
      stage,
      code: trimString(error?.code) || null,
      status: Number.isFinite(error?.status) ? error.status : null,
    })
  }

  return async function handleAccountDeletionRequest(req) {
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders })
    }
    if (req.method !== "POST") {
      return errorResponse("method_not_allowed", "Method not allowed.", 405)
    }

    const authHeader = req.headers.get("Authorization") ?? ""
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length).trim()
      : ""
    if (!token) return errorResponse("auth_required", AUTH_REQUIRED_MESSAGE, 401)

    try {
      const { user, error: authError } = await getUser(token)
      if (isMissingUserError(authError)) {
        return jsonResponse({ success: true, alreadyDeleted: true })
      }
      if (authError || !user?.id || user.is_anonymous === true) {
        return errorResponse("auth_required", AUTH_REQUIRED_MESSAGE, 401)
      }

      try {
        const avatarState = await getAvatarState(user.id)
        if (avatarState?.public_id) {
          await removeProfileAvatarFolder({
            publicId: avatarState.public_id,
            storage: avatarStorage,
          })
        }
      } catch (error) {
        logFailure("profile_pictures", error)
        return errorResponse("delete_failed", DELETE_FAILED_MESSAGE, 500)
      }

      let deleteError = null
      try {
        deleteError = await deleteUser(user.id)
      } catch (error) {
        deleteError = error ?? new Error("Unknown deletion failure")
      }
      // Two taps or a retry can race; the second finds the account gone.
      if (deleteError && !isMissingUserError(deleteError)) {
        logFailure("account", deleteError)
        return errorResponse("delete_failed", DELETE_FAILED_MESSAGE, 500)
      }

      try {
        await deleteQuotaRows(user.id)
      } catch (error) {
        // The account is gone; only request counters could remain.
        logFailure("rate_limit_counters", error)
      }
      return jsonResponse({ success: true })
    } catch (error) {
      logFailure("unexpected", error)
      return errorResponse("delete_failed", DELETE_FAILED_MESSAGE, 500)
    }
  }
}
