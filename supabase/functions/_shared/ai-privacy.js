export const AI_PRIVACY_VERSION = 1

export class AiPermissionError extends Error {
  constructor(code, status) {
    super("AI permission is required or could not be checked.")
    this.code = code
    this.status = status
  }
}

// Never trust a request flag as permission. Versioning also blocks legacy
// app builds that cannot show the notice or restrict their outgoing context.
export async function requireAiPermission(admin, userId, feature, version) {
  if (version !== AI_PRIVACY_VERSION) throw new AiPermissionError("ai_privacy_update_required", 403)
  let result
  try {
    result = await admin.from("ai_permissions").select("policy_version, allowed")
      .eq("user_id", userId).eq("feature", feature).eq("policy_version", AI_PRIVACY_VERSION).maybeSingle()
  } catch {
    throw new AiPermissionError("ai_permission_unavailable", 503)
  }
  if (result.error) throw new AiPermissionError("ai_permission_unavailable", 503)
  if (result.data?.allowed !== true || result.data.policy_version !== AI_PRIVACY_VERSION) {
    throw new AiPermissionError("ai_permission_required", 403)
  }
}

export function aiPermissionResponse(error) {
  return {
    error: error.status === 503 ? "Could not check your privacy settings. Try again."
      : error.code === "ai_privacy_update_required" ? "Update Suppro to use this feature."
        : "Turn this on in Profile → Settings → Privacy before SUPPRO sends information to AI.",
    code: error.code,
  }
}

// Only these properties can go into the AI prompt, even if a caller forges
// a request from an older app. Apple Health-derived metrics are never inputs.
export function aiServiceStats(stats, mode) {
  const { analysisWindowDays, generatedForDate, windowDays, adherence, evidence, consistency, supplements } = stats
  return mode === "summary"
    ? { analysisWindowDays, adherence, evidence, consistency }
    : { generatedForDate, windowDays, adherence, supplements }
}
