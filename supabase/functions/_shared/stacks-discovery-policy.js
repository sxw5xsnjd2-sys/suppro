// Request handling for the stacks-discovery Edge Function. Dependencies are
// injected so the access rules can be tested without Deno, Supabase or
// RevenueCat.

export const STACKS_DISCOVERY_ACTIONS = Object.freeze({
  SEARCH: "search",
  PROFILE: "profile",
  PREVIEW: "preview",
  VIEW_STACK: "view_stack",
  END_VIEW: "end_view",
  REPORT: "report",
  BLOCK: "block",
  UNBLOCK: "unblock",
  LIST_BLOCKS: "list_blocks",
})

// Username search and previews are free. Opening another member's full Stack
// (view_stack) is free within the monthly allowance and unlimited with
// Premium; the database meters it (open_stack_view). The original "profile"
// action returned full Stacks without metering, so it stays Premium-only for
// older app versions. Moderation stays available to every signed-in member.
const PREMIUM_ACTIONS = new Set([STACKS_DISCOVERY_ACTIONS.PROFILE])
const DISCOVERY_ACTIONS = new Set([
  STACKS_DISCOVERY_ACTIONS.SEARCH,
  STACKS_DISCOVERY_ACTIONS.PROFILE,
  STACKS_DISCOVERY_ACTIONS.PREVIEW,
  STACKS_DISCOVERY_ACTIONS.VIEW_STACK,
  STACKS_DISCOVERY_ACTIONS.END_VIEW,
])
export const STACK_VIEW_FREE_MONTHLY_LIMIT = 1
export const STACK_VIEW_SESSION_TTL_SECONDS = 900

export const STACKS_REPORT_REASONS = Object.freeze([
  "offensive_username",
  "offensive_supplement_name",
  "inappropriate_photo",
  "impersonation",
  "spam",
  "other",
])

export const STACKS_SEARCH_MIN_LENGTH = 2
export const STACKS_SEARCH_MAX_RESULTS = 20
const MAX_BODY_BYTES = 4096
const MAX_REPORT_DETAILS_LENGTH = 500
const SEARCH_QUERY_PATTERN = /^[a-z0-9_]{2,20}$/
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// Same shape as the profile-pictures object paths (<public_id>/<uuid>.jpg).
const AVATAR_PATH_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/
const PUBLIC_STACK_ITEM_TYPES = new Set([
  "supplement_product",
  "active_ingredient",
  "custom",
])

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function invalid(error) {
  return { ok: false, status: 400, body: { error, code: "invalid_request" } }
}

export function normalizeStacksSearchQuery(value) {
  return trimString(value).replace(/^@+/, "").toLowerCase()
}

function normalizePublicId(value) {
  const publicId = trimString(value).toLowerCase()
  return UUID_PATTERN.test(publicId) ? publicId : ""
}

export function getStacksDiscoveryQuotaPolicyKey(action) {
  return DISCOVERY_ACTIONS.has(action) ? "stacks-discovery" : "stacks-moderation"
}

export function requiresTier(action) {
  return action === STACKS_DISCOVERY_ACTIONS.VIEW_STACK
}

export function requiresPremium(action) {
  return PREMIUM_ACTIONS.has(action)
}

export function validateStacksDiscoveryRequest(body) {
  if (!isPlainObject(body)) return invalid("Invalid request body.")

  const action = trimString(body.action)
  if (!Object.values(STACKS_DISCOVERY_ACTIONS).includes(action)) {
    return invalid("Unknown action.")
  }

  if (action === STACKS_DISCOVERY_ACTIONS.LIST_BLOCKS) {
    return { ok: true, action, params: {} }
  }

  if (action === STACKS_DISCOVERY_ACTIONS.SEARCH) {
    const query = normalizeStacksSearchQuery(body.query)
    if (!SEARCH_QUERY_PATTERN.test(query)) {
      return invalid(
        "Search with 2 to 20 letters, numbers or underscores."
      )
    }
    return { ok: true, action, params: { query } }
  }

  // A viewing session id is chosen by the app for each opening of a Stack.
  if (action === STACKS_DISCOVERY_ACTIONS.END_VIEW) {
    const sessionId = normalizePublicId(body.sessionId)
    if (!sessionId) return invalid("Invalid viewing session.")
    return { ok: true, action, params: { sessionId } }
  }

  const publicId = normalizePublicId(body.publicId)
  if (!publicId) return invalid("Invalid profile.")

  if (action === STACKS_DISCOVERY_ACTIONS.VIEW_STACK) {
    const sessionId = normalizePublicId(body.sessionId)
    if (!sessionId) return invalid("Invalid viewing session.")
    return { ok: true, action, params: { publicId, sessionId } }
  }

  if (action !== STACKS_DISCOVERY_ACTIONS.REPORT) {
    return { ok: true, action, params: { publicId } }
  }

  const reason = trimString(body.reason)
  if (!STACKS_REPORT_REASONS.includes(reason)) {
    return invalid("Choose a reason for the report.")
  }

  if (body.details != null && typeof body.details !== "string") {
    return invalid("Invalid report details.")
  }
  const details = trimString(body.details)
  if (details.length > MAX_REPORT_DETAILS_LENGTH) {
    return invalid(
      `Report details can be up to ${MAX_REPORT_DETAILS_LENGTH} characters.`
    )
  }

  return {
    ok: true,
    action,
    params: { publicId, reason, details: details || null },
  }
}

/* ----------------------------------------
   Response shaping (only permitted fields)
----------------------------------------- */
// Storage paths never leave the function; only a signed URL does.
function toAvatarUrl(path, avatarUrls) {
  if (typeof path !== "string" || !AVATAR_PATH_PATTERN.test(path)) return null
  const url = isPlainObject(avatarUrls) ? avatarUrls[path] : null
  return typeof url === "string" && /^https?:\/\//.test(url) ? url : null
}

function profileRowFor(action, data) {
  if (!isPlainObject(data)) return null
  if (action === STACKS_DISCOVERY_ACTIONS.VIEW_STACK) {
    return isPlainObject(data.profile) ? data.profile : null
  }
  return action === STACKS_DISCOVERY_ACTIONS.PROFILE ||
    action === STACKS_DISCOVERY_ACTIONS.PREVIEW
    ? data
    : null
}

export function collectAvatarPaths(action, data) {
  const profileRow = profileRowFor(action, data)
  const rows =
    action === STACKS_DISCOVERY_ACTIONS.SEARCH
      ? (Array.isArray(data) ? data : [])
      : profileRow
        ? [profileRow]
        : []
  return [
    ...new Set(
      rows
        .map((row) => (isPlainObject(row) ? row.avatar_path : null))
        .filter((path) => typeof path === "string" && AVATAR_PATH_PATTERN.test(path))
    ),
  ].slice(0, STACKS_SEARCH_MAX_RESULTS)
}
function toPublicStackItem(item) {
  if (!isPlainObject(item) || !PUBLIC_STACK_ITEM_TYPES.has(item.type)) {
    return null
  }
  const name = trimString(item.name)
  if (!name) return null

  const imageUrl = trimString(item.image_url)
  const score = Number(item.evidence_score)
  return {
    type: item.type,
    id: trimString(item.id) || null,
    name,
    brand: trimString(item.brand) || null,
    imageUrl: imageUrl.startsWith("https://") ? imageUrl : null,
    evidenceScore:
      item.evidence_score != null && Number.isFinite(score)
        ? Math.round(score)
        : null,
  }
}

export function toSearchResults(rows, avatarUrls = {}) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => isPlainObject(row) && normalizePublicId(row.public_id))
    .map((row) => ({
      publicId: normalizePublicId(row.public_id),
      username: trimString(row.username),
      hasPublicStack: row.has_public_stack === true,
      avatarUrl: toAvatarUrl(row.avatar_path, avatarUrls),
    }))
    .filter((row) => row.username)
    .slice(0, STACKS_SEARCH_MAX_RESULTS)
}

export function toPublicProfile(row, avatarUrls = {}) {
  if (!isPlainObject(row) || !normalizePublicId(row.public_id)) return null
  const username = trimString(row.username)
  if (!username) return null

  const items = isPlainObject(row.stack) && Array.isArray(row.stack.items)
    ? row.stack.items.map(toPublicStackItem).filter(Boolean)
    : null

  return {
    publicId: normalizePublicId(row.public_id),
    username,
    isSelf: row.is_self === true,
    avatarUrl: toAvatarUrl(row.avatar_path, avatarUrls),
    stack: items ? { items } : null,
  }
}

// A preview never contains Stack items: only who the member is and whether
// they share a Stack. Fetching it is never charged.
export function toPublicProfilePreview(row, avatarUrls = {}) {
  const profile = toPublicProfile(row, avatarUrls)
  if (!profile) return null
  return {
    publicId: profile.publicId,
    username: profile.username,
    isSelf: profile.isSelf,
    avatarUrl: profile.avatarUrl,
    hasPublicStack: Boolean(profile.stack && profile.stack.items.length > 0),
    stackItemCount: profile.stack ? profile.stack.items.length : 0,
  }
}

function toUsage(usage) {
  if (!isPlainObject(usage)) return null
  const limit = Number.isFinite(usage.limit) ? usage.limit : STACK_VIEW_FREE_MONTHLY_LIMIT
  const used = Number.isFinite(usage.used) ? usage.used : 0
  return {
    limit,
    used,
    remaining: Math.max(limit - used, 0),
    resetsAt: trimString(usage.resetsAt) || null,
  }
}

// Maps open_stack_view() to the response for one opening of a Stack.
export function toStackViewResult(data, avatarUrls = {}) {
  const status = trimString(data?.status)
  if (status === "ok") {
    return {
      status: 200,
      body: {
        status: "ok",
        charged: data.charged === true,
        sessionExpiresAt: trimString(data.sessionExpiresAt) || null,
        usage: toUsage(data.usage),
        profile: toPublicProfile(data.profile, avatarUrls),
      },
    }
  }
  if (status === "preview_only") {
    return {
      status: 200,
      body: {
        status: "empty",
        charged: false,
        profile: toPublicProfile({ ...data.profile, stack: null }, avatarUrls),
      },
    }
  }
  if (status === "quota_exceeded") {
    return {
      status: 402,
      body: {
        error: "You've used your free Stack view for this month.",
        code: "stack_view_quota_exceeded",
        usage: toUsage(data.usage),
        preview: toPublicProfilePreview(data.profile, avatarUrls),
      },
    }
  }
  if (status === "session_conflict" || status === "session_closed") {
    return {
      status: 409,
      body: {
        error: "This viewing has ended. Open the Stack again to view it.",
        code: "stack_view_session_closed",
      },
    }
  }
  return { status: 200, body: { status: "unavailable", profile: null } }
}

export function toBlockList(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => isPlainObject(row) && normalizePublicId(row.public_id))
    .map((row) => ({
      publicId: normalizePublicId(row.public_id),
      username: trimString(row.username) || null,
    }))
}

/* ----------------------------------------
   Handler
----------------------------------------- */
const RPC_BY_ACTION = {
  [STACKS_DISCOVERY_ACTIONS.SEARCH]: ({ userId, params }) => [
    "search_stacks_profiles",
    { p_viewer: userId, p_query: params.query, p_limit: STACKS_SEARCH_MAX_RESULTS },
  ],
  [STACKS_DISCOVERY_ACTIONS.PROFILE]: ({ userId, params }) => [
    "get_stacks_profile",
    { p_viewer: userId, p_public_id: params.publicId },
  ],
  [STACKS_DISCOVERY_ACTIONS.PREVIEW]: ({ userId, params }) => [
    "get_stacks_profile",
    { p_viewer: userId, p_public_id: params.publicId },
  ],
  [STACKS_DISCOVERY_ACTIONS.VIEW_STACK]: ({ userId, params, isPremium }) => [
    "open_stack_view",
    {
      p_viewer: userId,
      p_public_id: params.publicId,
      p_session_id: params.sessionId,
      p_is_premium: isPremium === true,
      p_limit: STACK_VIEW_FREE_MONTHLY_LIMIT,
      p_ttl_seconds: STACK_VIEW_SESSION_TTL_SECONDS,
    },
  ],
  [STACKS_DISCOVERY_ACTIONS.END_VIEW]: ({ userId, params }) => [
    "end_stack_view",
    { p_viewer: userId, p_session_id: params.sessionId },
  ],
  [STACKS_DISCOVERY_ACTIONS.REPORT]: ({ userId, params }) => [
    "report_stacks_profile",
    {
      p_viewer: userId,
      p_public_id: params.publicId,
      p_reason: params.reason,
      p_details: params.details,
    },
  ],
  [STACKS_DISCOVERY_ACTIONS.BLOCK]: ({ userId, params }) => [
    "block_stacks_profile",
    { p_viewer: userId, p_public_id: params.publicId },
  ],
  [STACKS_DISCOVERY_ACTIONS.UNBLOCK]: ({ userId, params }) => [
    "unblock_stacks_profile",
    { p_viewer: userId, p_public_id: params.publicId },
  ],
  [STACKS_DISCOVERY_ACTIONS.LIST_BLOCKS]: ({ userId }) => [
    "list_stacks_blocks",
    { p_viewer: userId },
  ],
}

function shapeResult(action, data, avatarUrls) {
  switch (action) {
    case STACKS_DISCOVERY_ACTIONS.SEARCH:
      return { results: toSearchResults(data, avatarUrls) }
    case STACKS_DISCOVERY_ACTIONS.PROFILE:
      return { profile: toPublicProfile(data, avatarUrls) }
    case STACKS_DISCOVERY_ACTIONS.PREVIEW:
      return { preview: toPublicProfilePreview(data, avatarUrls) }
    case STACKS_DISCOVERY_ACTIONS.LIST_BLOCKS:
      return { blocks: toBlockList(data) }
    default:
      return { status: trimString(data) || "unavailable" }
  }
}

export function createStacksDiscoveryHandler({
  authenticate,
  verifyPremium,
  resolveTier = async (_userId) => ({ ok: false }),
  enforceQuota,
  callRpc,
  signAvatarUrls = async (_paths) => ({}),
  corsHeaders = {},
  logger = console,
}) {
  function jsonResponse(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json", ...headers },
    })
  }

  return async function handleStacksDiscoveryRequest(req) {
    if (req.method === "OPTIONS") {
      return new Response("ok", { headers: corsHeaders })
    }
    if (req.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405)
    }

    let auth
    try {
      auth = await authenticate(req.headers.get("Authorization"))
    } catch (error) {
      logger.error("[stacks-discovery] authentication failed", error?.message)
      return jsonResponse({ error: "Unauthorized" }, 401)
    }
    if (!auth?.ok || !auth.user?.id || auth.user.is_anonymous === true) {
      return jsonResponse(auth?.body ?? { error: "Unauthorized" }, auth?.status ?? 401)
    }
    const userId = auth.user.id

    const rawBody = await req.text().catch(() => "")
    if (rawBody.length > MAX_BODY_BYTES) {
      return jsonResponse({ error: "Request too large.", code: "invalid_request" }, 413)
    }
    let body = null
    try {
      body = rawBody ? JSON.parse(rawBody) : null
    } catch {
      body = null
    }
    const request = validateStacksDiscoveryRequest(body)
    if (!request.ok) return jsonResponse(request.body, request.status)

    // Fail closed: any problem verifying Premium denies access.
    if (requiresPremium(request.action)) {
      let premium
      try {
        premium = await verifyPremium(userId)
      } catch (error) {
        logger.error("[stacks-discovery] premium verification threw", error?.message)
        premium = null
      }
      if (!premium?.ok) {
        if (premium?.status === 403) {
          return jsonResponse(premium.body, 403)
        }
        return jsonResponse(
          {
            error: "Couldn't verify your subscription. Please try again.",
            code: "revenuecat_entitlement_unavailable",
          },
          503
        )
      }
    }

    // Opening a Stack depends on the viewer's tier. If it can't be verified the
    // request fails as temporarily unavailable: no paywall, nothing charged.
    let isPremium = false
    if (requiresTier(request.action)) {
      let tier
      try {
        tier = await resolveTier(userId)
      } catch (error) {
        logger.error("[stacks-discovery] tier resolution threw", error?.message)
        tier = null
      }
      if (!tier?.ok) {
        return jsonResponse(
          {
            error: "Couldn't verify your subscription. Please try again.",
            code: "access_temporarily_unavailable",
          },
          503
        )
      }
      isPremium = tier.tier === "premium"
    }

    let quota
    try {
      quota = await enforceQuota(getStacksDiscoveryQuotaPolicyKey(request.action), userId)
    } catch (error) {
      logger.error("[stacks-discovery] quota check threw", error?.message)
      quota = null
    }
    if (!quota?.ok) {
      return jsonResponse(
        quota?.body ?? { error: "Rate limit check failed." },
        quota?.status ?? 500,
        quota?.headers ?? {}
      )
    }

    const [functionName, args] = RPC_BY_ACTION[request.action]({
      userId,
      params: request.params,
      isPremium,
    })
    let data
    try {
      data = await callRpc(functionName, args)
    } catch (error) {
      logger.error("[stacks-discovery] database call failed", {
        functionName,
        code: error?.code ?? null,
      })
      return jsonResponse({ error: "Something went wrong. Please try again." }, 500)
    }

    // Photos are only signed for rows the database has just cleared (public,
    // accepted, not hidden, not blocked). If signing fails the app shows
    // initials instead.
    let avatarUrls = {}
    const avatarPaths = collectAvatarPaths(request.action, data)
    if (avatarPaths.length > 0) {
      try {
        avatarUrls = (await signAvatarUrls(avatarPaths)) ?? {}
      } catch (error) {
        logger.error("[stacks-discovery] avatar signing failed", error?.message)
        avatarUrls = {}
      }
    }
    if (request.action === STACKS_DISCOVERY_ACTIONS.VIEW_STACK) {
      const result = toStackViewResult(data, avatarUrls)
      return jsonResponse(result.body, result.status)
    }
    return jsonResponse(shapeResult(request.action, data, avatarUrls))
  }
}
