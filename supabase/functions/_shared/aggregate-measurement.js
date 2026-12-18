// This module accepts only outcomes of work the server already performs.
export const LATENCY_BANDS = Object.freeze([250, 1000, 3000, 10000, 60000, 120000])
// Stage B end-to-end resolution latency: finer bands for scanner response times.
export const RESOLUTION_LATENCY_BANDS = Object.freeze([250, 500, 1000, 2000, 3000, 5000, 10000, 30000, 60000, 120000])
const PROVIDERS = ["healthcare_api", "go_upc", "ean_search", "open_food_facts"]

// Fixed Stage B dimensions. The database accepts nothing else (migration
// 20261214170000_phase1_stage_b_resolution_measurement.sql).
export const STAGE_B = Object.freeze({
  OUTCOMES: Object.freeze(["identified", "not_found", "unavailable"]),
  SOURCES: Object.freeze(["catalogue", "dsld", "provider"]),
  BASES: Object.freeze(["curated", "nih_label", "member_photos", "provider_listing", "unknown"]),
  INGREDIENTS: Object.freeze(["matched", "text_only", "none", "unknown"]),
  DOSES: Object.freeze(["all", "partial", "unverified", "none"]),
  SCORES: Object.freeze(["ready", "unverified_product", "evidence_only", "not_ready", "unknown"]),
  PHOTO_CONTEXTS: Object.freeze(["missing_product", "known_product", "unknown"]),
  PHOTO_OCR: Object.freeze(["text", "none", "unavailable"]),
  PHOTO_OUTCOMES: Object.freeze(["saved", "personal_only", "no_actives", "not_supplement", "failed"]),
  PHOTO_RECOVERY: Object.freeze(["recovered", "not_recovered", "unknown"]),
})
// Rows that record work done (cost and timing), kept even for a recognised
// duplicate request; every other row is an outcome.
export const COST_METRICS = Object.freeze(new Set(["provider_latency", "provider_requests"]))

export function counter(metric, bucket, cohort = "all", amount = 1) {
  return { metric, cohort, bucket, amount }
}

export function latencyBucket(durationMs, bands = LATENCY_BANDS) {
  if (!Number.isFinite(durationMs) || durationMs < 0) return null
  const band = bands.find((upper) => durationMs <= upper)
  return String(band ?? "overflow")
}

function oneOf(values, value) {
  return values.includes(value) ? value : null
}

// One authoritative resolution (scan-barcode "resolve"). outcome is
// identified, not_found (the applicable path completed and nothing answered)
// or unavailable (any unresolved failure). source and basis only for
// identified products.
export function resolutionCounters({ outcome, source = null, basis = null, latencyMs = null }) {
  const result = oneOf(STAGE_B.OUTCOMES, outcome)
  if (!result) return []
  const rows = [counter("resolution", result)]
  const identifiedSource = result === "identified" ? oneOf(STAGE_B.SOURCES, source) : null
  if (identifiedSource) {
    rows.push(counter("resolution_source", identifiedSource))
    rows.push(counter("resolution_basis", oneOf(STAGE_B.BASES, basis) ?? "unknown"))
  }
  const band = latencyBucket(latencyMs, RESOLUTION_LATENCY_BANDS)
  if (band) {
    rows.push(counter("resolution_latency", band))
    rows.push(counter("resolution_latency", band, identifiedSource ?? result))
  }
  return rows
}

// Ingredient availability, usable dose coverage and score readiness of one
// identified or recovered product. quality null means it couldn't be
// established: every part is unknown, never guessed. rawIngredients is
// whether the served record had any ingredient data, which is known even
// when the catalogue record can't be read.
export function qualityCounters(prefix, cohort, quality, { rawIngredients = null } = {}) {
  if (!["resolution", "photo"].includes(prefix)) return []
  if (!quality) {
    return [
      counter(`${prefix}_ingredients`, rawIngredients === false ? "none" : "unknown", cohort),
      counter(`${prefix}_score`, "unknown", cohort),
    ]
  }
  const rows = [
    counter(`${prefix}_ingredients`, oneOf(STAGE_B.INGREDIENTS, quality.ingredients) ?? "unknown", cohort),
    counter(`${prefix}_score`, oneOf(STAGE_B.SCORES, quality.score) ?? "unknown", cohort),
  ]
  const doses = quality.ingredients === "matched" ? oneOf(STAGE_B.DOSES, quality.doses) : null
  if (doses) rows.push(counter(`${prefix}_doses`, doses, cohort))
  return rows
}

// One photo attempt after admission (never a replay or a refused upload).
export function photoCounters({ context = "unknown", ocr = null, outcome = "failed" }) {
  const cohort = oneOf(STAGE_B.PHOTO_CONTEXTS, context) ?? "unknown"
  const rows = [counter("photo_outcome", oneOf(STAGE_B.PHOTO_OUTCOMES, outcome) ?? "failed", cohort)]
  const ocrResult = oneOf(STAGE_B.PHOTO_OCR, ocr)
  if (ocrResult) rows.push(counter("photo_ocr", ocrResult, cohort))
  return rows
}

// Recovered: a catalogue product id came back and it has at least one matched
// active ingredient, so the member can add it to their Stack.
export function photoRecoveryCounter(context, outcome, quality, qualityKnown) {
  const cohort = oneOf(STAGE_B.PHOTO_CONTEXTS, context) ?? "unknown"
  const bucket = outcome !== "saved"
    ? "not_recovered"
    : !qualityKnown ? "unknown"
      : quality?.ingredients === "matched" ? "recovered" : "not_recovered"
  return counter("photo_recovery", bucket, cohort)
}

export function catalogueCounters(catalog) {
  const rows = [counter("begins", "admitted")]
  if (!catalog) return [...rows, counter("catalogue", "unavailable")]
  rows.push(counter("catalogue", catalog.found ? "found" : "not_found"))
  if (catalog.found) rows.push(counter("catalogue_ingredients", catalog.hasIngredients ? "yes" : "no"))
  return rows
}

// A provider cascade's miss is genuine only when at least one provider
// answered "not found" and none failed or sent a malformed response.
export function isDefinitiveProviderMiss(outcome) {
  if (outcome?.status !== "not_found") return false
  let definitiveMiss = false
  for (const attempt of outcome?.attempts ?? []) {
    if (!PROVIDERS.includes(attempt?.provider) || attempt.status === "skipped") continue
    const status = attempt.code === "invalid_provider_response" ? "unavailable" : attempt.status
    if (status === "unavailable") return false
    if (status === "not_found") definitiveMiss = true
  }
  return definitiveMiss
}

export function lookupCounters(outcome, productLookup) {
  const rows = []
  for (const attempt of outcome?.attempts ?? []) {
    const { provider, durationMs, requests } = attempt
    if (!PROVIDERS.includes(provider) || attempt.status === "skipped") continue
    const status = attempt.code === "invalid_provider_response" ? "unavailable" : attempt.status
    if (!["found", "not_found", "unavailable"].includes(status)) continue
    // Image and recovery checks use a different cascade. Include their
    // transport costs and latency, never their hits in product coverage.
    if (productLookup) rows.push(counter("provider", status, provider))
    const band = latencyBucket(durationMs)
    if (band) rows.push(counter("provider_latency", band, provider))
    if (Number.isInteger(requests) && requests > 0 && requests <= 20) {
      rows.push(counter("provider_requests", "http", provider, requests))
    }
  }
  if (!productLookup) return rows
  if (outcome?.status === "found") {
    rows.push(counter("fallback", "found"))
    rows.push(counter("fallback_label", outcome.product?.ingredientsText?.trim() ? "yes" : "no"))
  } else {
    rows.push(counter("fallback", isDefinitiveProviderMiss(outcome) ? "not_found" : "unavailable"))
  }
  return rows
}

// Account identity is used only to read the operational preference. Never
// pass the identity, a request key, or the original request into either RPC.
const MAX_ROWS_PER_WRITE = 40

export function createMeasurementWriter({ admin, enabled, waitUntil, timeoutMs = 2500, deferredTimeoutMs = 6000 }) {
  if (enabled !== "true" || !admin) return null
  async function participates(memberId) {
    if (!memberId) return false
    const { data, error } = await admin.from("measurement_preferences")
      .select("enabled").eq("user_id", memberId).abortSignal(AbortSignal.timeout(timeoutMs)).maybeSingle()
    return !error && data?.enabled === true
  }
  function retain(pending) {
    try { waitUntil?.(pending) } catch { /* A closed worker can drop a contribution. */ }
  }
  function schedule(memberId, write, operator = false) {
    if (!operator && !memberId) return
    retain(Promise.resolve().then(async () => {
      const signal = AbortSignal.timeout(timeoutMs)
      if (!operator && !(await participates(memberId))) return
      await write(signal)
    }).catch(() => {}))
  }
  function writeRows(rows) {
    const chunks = []
    for (let i = 0; i < rows.length; i += MAX_ROWS_PER_WRITE) chunks.push(rows.slice(i, i + MAX_ROWS_PER_WRITE))
    return Promise.all(chunks.map((chunk) =>
      admin.rpc("add_measurement_counters", { p_rows: chunk }).abortSignal(AbortSignal.timeout(timeoutMs))))
  }
  // One member request. The preference is read at most once, and only a
  // participating member's request ever triggers measurement-only reads.
  function session(memberId) {
    let participation = null
    const check = () => (participation ??= participates(memberId).catch(() => false))
    return {
      // fn(signal) runs only for a participating member; resolves to its
      // result, or null when not participating or on any failure.
      whenParticipating(fn) {
        if (!memberId) return Promise.resolve(null)
        return check().then((ok) => ok ? fn(AbortSignal.timeout(timeoutMs)) : null).catch(() => null)
      },
      // build(signal) -> rows, run after the response and only for a
      // participating member. Its reads are bounded by deferredTimeoutMs.
      deferredCounts(build) {
        if (!memberId) return
        retain(check().then(async (ok) => {
          if (!ok) return
          const rows = await build(AbortSignal.timeout(deferredTimeoutMs))
          if (Array.isArray(rows) && rows.length) await writeRows(rows)
        }).catch(() => {}))
      },
    }
  }
  return {
    counts(memberId, rows) {
      if (!rows.length) return
      schedule(memberId, (signal) => admin.rpc("add_measurement_counters", { p_rows: rows }).abortSignal(signal))
    },
    session,
    deferredCounts(memberId, build) {
      session(memberId).deferredCounts(build)
    },
    usage(memberId, row, operator) {
      schedule(memberId, (signal) => admin.rpc("add_measurement_api_usage", {
        p_feature: row.feature, p_provider: row.provider, p_model: row.model ?? null, p_status: row.status,
        p_input: row.input_tokens ?? null, p_cached: row.cached_input_tokens ?? null,
        p_output: row.output_tokens ?? null, p_units: row.units ?? null, p_unit_type: row.unit_type ?? null,
      }).abortSignal(signal), operator === true && !memberId)
    },
  }
}
