// Request handling for the profile-avatar Edge Function, which lets a signed-in
// member upload, replace, remove and view their own profile picture. Photos
// live in the private profile-pictures bucket; app users have no Storage
// access of their own. Dependencies are injected so the rules can be tested
// without Deno or Supabase.

export const PROFILE_AVATAR_BUCKET = "profile-pictures"
export const PROFILE_AVATAR_ACTIONS = Object.freeze({
  GET: "get",
  UPLOAD: "upload",
  REMOVE: "remove",
})

// The app sends a 512 x 512 JPEG; the bucket refuses anything over 1 MB.
export const PROFILE_AVATAR_MAX_BYTES = 1024 * 1024
export const PROFILE_AVATAR_MIN_SIDE = 128
export const PROFILE_AVATAR_MAX_SIDE = 1024
// Short-lived so a photo stops being reachable soon after access ends.
export const OWN_AVATAR_URL_TTL_SECONDS = 600
export const DISCOVERY_AVATAR_URL_TTL_SECONDS = 300
// Leftovers from interrupted uploads are swept once they are this old.
const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000
const MAX_BODY_BYTES = Math.ceil((PROFILE_AVATAR_MAX_BYTES * 4) / 3) + 1024

const UUID_SOURCE =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
const UUID_PATTERN = new RegExp(`^${UUID_SOURCE}$`)
const AVATAR_PATH_PATTERN = new RegExp(`^${UUID_SOURCE}/${UUID_SOURCE}\\.jpg$`)
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

export function isProfileAvatarPath(value) {
  return typeof value === "string" && AVATAR_PATH_PATTERN.test(value)
}

export function buildProfileAvatarPath(publicId, objectId) {
  const folder = String(publicId ?? "").toLowerCase()
  const name = String(objectId ?? "").toLowerCase()
  if (!UUID_PATTERN.test(folder) || !UUID_PATTERN.test(name)) return null
  return `${folder}/${name}.jpg`
}

/* ----------------------------------------
   JPEG validation
----------------------------------------- */
export function decodeBase64Image(value) {
  if (typeof value !== "string") return null
  const base64 = value.replace(/^data:image\/jpeg;base64,/, "").replace(/\s+/g, "")
  if (!base64 || base64.length % 4 !== 0 || !BASE64_PATTERN.test(base64)) {
    return null
  }
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

// Start-of-frame markers carry the image size (C0-CF except DHT, JPG, DAC).
function isStartOfFrame(marker) {
  return marker >= 0xc0 && marker <= 0xcf &&
    marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

const ICC_PROFILE_SIGNATURE = "ICC_PROFILE"

function hasSignature(bytes, start, signature) {
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[start + index] !== signature.charCodeAt(index)) return false
  }
  return true
}

// Metadata segments (EXIF, XMP, comments and so on) are dropped so location
// and camera details never reach Storage. JFIF (APP0) and the colour profile
// (APP2 ICC_PROFILE) are kept.
function isMetadataSegment(bytes, marker, segmentStart) {
  if (marker === 0xe2 && hasSignature(bytes, segmentStart + 2, ICC_PROFILE_SIGNATURE)) {
    return false
  }
  return (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe
}

// Checks the bytes really are a square baseline/progressive JPEG of a sensible
// size, whatever the request claimed, and returns a copy without metadata.
export function inspectProfileAvatarJpeg(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) {
    return { ok: false, code: "invalid_image" }
  }
  if (bytes.length > PROFILE_AVATAR_MAX_BYTES) {
    return { ok: false, code: "image_too_large" }
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { ok: false, code: "invalid_image" }
  }
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    return { ok: false, code: "invalid_image" }
  }

  const kept = [bytes.subarray(0, 2)]
  let width = 0
  let height = 0
  let offset = 2
  let foundScan = false

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return { ok: false, code: "invalid_image" }
    let markerOffset = offset + 1
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) {
      markerOffset += 1
    }
    if (markerOffset >= bytes.length) return { ok: false, code: "invalid_image" }
    const marker = bytes[markerOffset]
    const segmentStart = markerOffset + 1

    if (marker === 0xd9 || marker === 0xd8) {
      return { ok: false, code: "invalid_image" }
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset = segmentStart
      continue
    }
    if (segmentStart + 2 > bytes.length) return { ok: false, code: "invalid_image" }
    const length = (bytes[segmentStart] << 8) | bytes[segmentStart + 1]
    const segmentEnd = segmentStart + length
    if (length < 2 || segmentEnd > bytes.length) {
      return { ok: false, code: "invalid_image" }
    }

    if (marker === 0xda) {
      // Start of scan: everything after is image data up to the end marker.
      if (!width || !height) return { ok: false, code: "invalid_image" }
      kept.push(bytes.subarray(offset))
      foundScan = true
      break
    }

    if (isStartOfFrame(marker)) {
      if (length < 7) return { ok: false, code: "invalid_image" }
      height = (bytes[segmentStart + 3] << 8) | bytes[segmentStart + 4]
      width = (bytes[segmentStart + 5] << 8) | bytes[segmentStart + 6]
    }

    if (!isMetadataSegment(bytes, marker, segmentStart)) {
      kept.push(bytes.subarray(offset, segmentEnd))
    }
    offset = segmentEnd
  }

  if (!foundScan) {
    return { ok: false, code: "invalid_image" }
  }
  if (width !== height) {
    return { ok: false, code: "image_not_square" }
  }
  if (width < PROFILE_AVATAR_MIN_SIDE || width > PROFILE_AVATAR_MAX_SIDE) {
    return { ok: false, code: "invalid_image_size" }
  }

  const total = kept.reduce((sum, part) => sum + part.length, 0)
  const sanitized = new Uint8Array(total)
  let position = 0
  for (const part of kept) {
    sanitized.set(part, position)
    position += part.length
  }
  return { ok: true, bytes: sanitized, width, height }
}

const IMAGE_ERRORS = {
  invalid_image: "That photo couldn't be read. Please choose another one.",
  image_too_large: "That photo is too large. Please choose another one.",
  image_not_square: "Profile pictures must be square.",
  invalid_image_size: "That photo is too small or too large.",
}

export function validateProfileAvatarRequest(body) {
  if (!isPlainObject(body)) {
    return { ok: false, status: 400, body: { error: "Invalid request body.", code: "invalid_request" } }
  }
  const action = typeof body.action === "string" ? body.action.trim() : ""
  if (!Object.values(PROFILE_AVATAR_ACTIONS).includes(action)) {
    return { ok: false, status: 400, body: { error: "Unknown action.", code: "invalid_request" } }
  }
  if (action !== PROFILE_AVATAR_ACTIONS.UPLOAD) {
    return { ok: true, action, params: {} }
  }

  const bytes = decodeBase64Image(body.image)
  const image = bytes ? inspectProfileAvatarJpeg(bytes) : { ok: false, code: "invalid_image" }
  if (!image.ok) {
    return {
      ok: false,
      status: image.code === "image_too_large" ? 413 : 400,
      body: { error: IMAGE_ERRORS[image.code], code: image.code },
    }
  }
  return { ok: true, action, params: { image: image.bytes } }
}

export function getProfileAvatarQuotaPolicyKey(action) {
  return action === PROFILE_AVATAR_ACTIONS.GET ? "profile-avatar-read" : "profile-avatar"
}

/* ----------------------------------------
   Storage cleanup
----------------------------------------- */
function toPathList(value) {
  return Array.isArray(value) ? value.filter(isProfileAvatarPath) : []
}

// Deletes the replaced photo straight away and sweeps old leftovers in the
// member's folder. Photos captured by an open report are kept. Only objects
// this request replaced (or older than an hour) are touched, so two uploads
// racing each other never delete the winner's photo.
export async function cleanUpProfileAvatarFolder({ storage, state, now = Date.now() }) {
  const keep = new Set(toPathList(state?.keep_paths))
  const folder = String(state?.public_id ?? "").toLowerCase()
  if (!UUID_PATTERN.test(folder)) return []

  const remove = new Set()
  if (isProfileAvatarPath(state?.previous_path) && !keep.has(state.previous_path)) {
    remove.add(state.previous_path)
  }

  const objects = await storage.list(folder)
  for (const object of Array.isArray(objects) ? objects : []) {
    const path = `${folder}/${object?.name ?? ""}`
    const createdAt = Date.parse(object?.created_at ?? "")
    if (
      isProfileAvatarPath(path) &&
      !keep.has(path) &&
      Number.isFinite(createdAt) &&
      now - createdAt >= ORPHAN_MIN_AGE_MS
    ) {
      remove.add(path)
    }
  }

  const paths = [...remove]
  if (paths.length > 0) await storage.remove(paths)
  return paths
}

// Account deletion: every object in the member's folder, page by page.
export async function removeProfileAvatarFolder({ storage, publicId }) {
  const folder = String(publicId ?? "").toLowerCase()
  if (!UUID_PATTERN.test(folder)) return 0

  let removed = 0
  for (let page = 0; page < 50; page += 1) {
    const objects = await storage.list(folder)
    const paths = (Array.isArray(objects) ? objects : [])
      .map((object) => `${folder}/${object?.name ?? ""}`)
      .filter((path) => path !== `${folder}/`)
    if (paths.length === 0) return removed
    await storage.remove(paths)
    removed += paths.length
  }
  throw new Error("Too many profile picture objects to remove.")
}

/* ----------------------------------------
   Handler
----------------------------------------- */
export function createProfileAvatarHandler({
  authenticate,
  enforceQuota,
  callRpc,
  storage,
  createObjectId,
  now = () => Date.now(),
  corsHeaders = {},
  logger = console,
}) {
  function jsonResponse(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json", ...headers },
    })
  }

  function serverError(code, error) {
    return jsonResponse({ error, code }, 500)
  }

  async function signOwnAvatar(path) {
    if (!isProfileAvatarPath(path)) return null
    try {
      const url = await storage.createSignedUrl(path, OWN_AVATAR_URL_TTL_SECONDS)
      return typeof url === "string" && url ? { url } : null
    } catch (error) {
      logger.error("[profile-avatar] signing failed", error?.message)
      return null
    }
  }

  async function cleanUp(state) {
    try {
      await cleanUpProfileAvatarFolder({ storage, state, now: now() })
    } catch (error) {
      // Not fatal: leftovers are swept on the next change or account deletion.
      logger.error("[profile-avatar] cleanup failed", error?.message)
    }
  }

  return async function handleProfileAvatarRequest(req) {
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
      logger.error("[profile-avatar] authentication failed", error?.message)
      return jsonResponse({ error: "Unauthorized" }, 401)
    }
    if (!auth?.ok || !auth.user?.id || auth.user.is_anonymous === true) {
      return jsonResponse(auth?.body ?? { error: "Unauthorized" }, auth?.status ?? 401)
    }
    const userId = auth.user.id

    const rawBody = await req.text().catch(() => "")
    if (rawBody.length > MAX_BODY_BYTES) {
      return jsonResponse(
        { error: IMAGE_ERRORS.image_too_large, code: "image_too_large" },
        413
      )
    }
    let body = null
    try {
      body = rawBody ? JSON.parse(rawBody) : null
    } catch {
      body = null
    }
    const request = validateProfileAvatarRequest(body)
    if (!request.ok) return jsonResponse(request.body, request.status)

    let quota
    try {
      quota = await enforceQuota(getProfileAvatarQuotaPolicyKey(request.action), userId)
    } catch (error) {
      logger.error("[profile-avatar] quota check threw", error?.message)
      quota = null
    }
    if (!quota?.ok) {
      return jsonResponse(
        quota?.body ?? { error: "Rate limit check failed." },
        quota?.status ?? 500,
        quota?.headers ?? {}
      )
    }

    let state
    try {
      state = await callRpc("stacks_profile_avatar_state", { p_user: userId })
    } catch (error) {
      logger.error("[profile-avatar] state lookup failed", error?.code ?? null)
      return serverError("avatar_unavailable", "Something went wrong. Please try again.")
    }

    if (request.action === PROFILE_AVATAR_ACTIONS.GET) {
      if (!isPlainObject(state) || !isProfileAvatarPath(state.object_path)) {
        return jsonResponse({ avatar: null })
      }
      const avatar = await signOwnAvatar(state.object_path)
      if (!avatar) {
        return serverError("avatar_unavailable", "Your profile picture couldn't be loaded.")
      }
      return jsonResponse({ avatar })
    }

    if (request.action === PROFILE_AVATAR_ACTIONS.REMOVE) {
      if (!isPlainObject(state) || !state.object_path) {
        return jsonResponse({ avatar: null })
      }
      let nextState
      try {
        nextState = await callRpc("set_stacks_profile_avatar", {
          p_user: userId,
          p_object_path: null,
        })
      } catch (error) {
        logger.error("[profile-avatar] remove failed", error?.code ?? null)
        return serverError("remove_failed", "Your profile picture couldn't be removed. Please try again.")
      }
      await cleanUp(nextState)
      return jsonResponse({ avatar: null })
    }

    // Upload: the folder is the member's public id, so they need a username.
    if (!isPlainObject(state) || !UUID_PATTERN.test(String(state.public_id ?? ""))) {
      return jsonResponse(
        { error: "Set your username before adding a profile picture.", code: "username_required" },
        409
      )
    }
    const path = buildProfileAvatarPath(state.public_id, createObjectId())
    if (!path) {
      return serverError("upload_failed", "Your photo couldn't be uploaded. Please try again.")
    }

    try {
      await storage.upload(path, request.params.image)
    } catch (error) {
      logger.error("[profile-avatar] storage upload failed", error?.message)
      return serverError("upload_failed", "Your photo couldn't be uploaded. Please try again.")
    }

    let nextState
    try {
      nextState = await callRpc("set_stacks_profile_avatar", {
        p_user: userId,
        p_object_path: path,
      })
    } catch (error) {
      logger.error("[profile-avatar] saving the photo failed", error?.code ?? null)
      await storage.remove([path]).catch(() => {})
      if (error?.code === "P0002") {
        return jsonResponse(
          { error: "Set your username before adding a profile picture.", code: "username_required" },
          409
        )
      }
      return serverError("upload_failed", "Your photo couldn't be uploaded. Please try again.")
    }

    await cleanUp(nextState)
    return jsonResponse({ avatar: await signOwnAvatar(path) })
  }
}
