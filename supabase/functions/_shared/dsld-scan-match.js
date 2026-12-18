// DSLD (NIH Dietary Supplement Label Database) barcode lookup. Pure module:
// the database client and fetch are injected, so it runs in the app
// (src/data/getDsldScanProduct.js, legacy scan path) and in scan-barcode's
// "resolve" action (Deno) with the same matching rules.
//
// Order: SUPPRO's dsld_products_cache, then NIH search by barcode spellings,
// then up to six candidate labels. Only an exact barcode match on a label
// (confidence "high") is a match. Any request or cache failure is reported as
// lookupError, never as a miss.
//
// NIH allows 1,000 requests per hour per IP address, and Edge Functions share
// outgoing addresses. The server therefore runs at most three requests at a
// time, stops sending once any request fails (the lookup can no longer be a
// definitive answer), and asks an optional admitRequests hook before each
// phase (scan-barcode's shared NIH budget, circuit breaker and per-account
// budget: _shared/dsld-guard.js). Every candidate label is still fetched and
// ranked: there is no early stop on a first match, so a reformulation or a
// different strength sharing the barcode is ranked exactly as before.
import { catalogueBarcodeCandidates, sameBarcode } from "./barcode-identity.js"

function trimString(value) {
  return typeof value === "string" ? value.trim() : ""
}

export const DSLD_MAX_CANDIDATE_LABELS = 6
// Requests in flight at once for one server lookup.
export const DSLD_SERVER_CONCURRENCY = 3
// Used when NIH throttles without a usable Retry-After header.
export const DSLD_DEFAULT_THROTTLE_SECONDS = 600

export const DSLD_BASE_URL = "https://api.ods.od.nih.gov/dsld/v9";
const ACTIVE_CATEGORIES = new Set([
  "vitamin",
  "mineral",
  "botanical",
  "amino acid",
  "hormone",
  "enzyme",
  "probiotic",
  "bacteria",
  "fatty acid",
  "non-nutrient/non-botanical",
]);
const EXCLUDED_NUTRITION_NAMES = new Set([
  "calories",
  "total carbohydrates",
  "total carbohydrate",
  "total sugars",
  "added sugars",
  "sugars",
  "dietary fiber",
  "protein",
  "total fat",
  "saturated fat",
  "sodium",
  "cholesterol",
  "sugar",
]);
const NUTRITION_FACT_CATEGORIES = new Set(["sugar", "complex carbohydrate", "fiber", "fat"]);
const PROPRIETARY_BLEND_TERMS = [
  "blend",
  "matrix",
  "system",
  "amplifier",
  "complex",
  "formula",
  "transport",
  "igniter",
  "hydration",
];

function toSlug(value) {
  return trimString(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizeName(value) {
  return toSlug(value)
    .replace(/\bflavor\b/g, "")
    .replace(/\bformula\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatUpcAWithSpaces(value) {
  return /^\d{12}$/.test(value)
    ? `${value.slice(0, 1)} ${value.slice(1, 6)} ${value.slice(6, 11)} ${value.slice(11)}`
    : "";
}

function marketStatusFromOffMarket(offMarket) {
  if (offMarket === 0) return "on_market";
  if (offMarket === 1) return "off_market";
  return "unknown";
}

function buildSearchUrl(endpoint, params) {
  const url = new URL(`${DSLD_BASE_URL}/${endpoint}`);
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
}

function getRowName(row) {
  return trimString(row?.ingredient_name) || trimString(row?.name) || "Unknown";
}

function getRowCategory(row) {
  return trimString(row?.ingredient_category) || trimString(row?.category) || "";
}

function parseAmountValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = trimString(value);
  if (!text) return null;
  const parsed = Number.parseFloat(text.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function getDoseDetails(row) {
  const amountValue = parseAmountValue(row?.amount_per_serving);
  const amountUnit = trimString(row?.amount_unit);
  const normalizedUnit = amountUnit.toLowerCase();
  const hasDisclosedDose =
    Number.isFinite(amountValue) && amountValue > 0 && Boolean(amountUnit) && normalizedUnit !== "np";

  return {
    amountValue,
    amountUnit,
    doseStatus: hasDisclosedDose ? "disclosed" : "not_disclosed",
    hasDisclosedDose,
  };
}

function isLikelyBlendRow(row) {
  const name = getRowName(row).toLowerCase();
  const category = getRowCategory(row).toLowerCase();
  const hasBlendTerm = PROPRIETARY_BLEND_TERMS.some((term) => name.includes(term));
  const { hasDisclosedDose } = getDoseDetails(row);

  return hasBlendTerm && hasDisclosedDose && !ACTIVE_CATEGORIES.has(category);
}

export function partitionDsldIngredientRows(rows) {
  const active_ingredients_with_disclosed_dose = [];
  const active_ingredients_without_disclosed_dose = [];
  const proprietary_blend_rows = [];
  const nutrition_facts_rows = [];
  const other_or_excluded_rows = [];

  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const name = getRowName(row).toLowerCase();
    const category = getRowCategory(row).toLowerCase();
    const doseDetails = getDoseDetails(row);
    const decoratedRow = {
      ...row,
      dose_status: doseDetails.doseStatus,
    };

    if (EXCLUDED_NUTRITION_NAMES.has(name) || NUTRITION_FACT_CATEGORIES.has(category)) {
      nutrition_facts_rows.push(decoratedRow);
      return;
    }

    if (isLikelyBlendRow(row)) {
      proprietary_blend_rows.push(decoratedRow);
      return;
    }

    if (ACTIVE_CATEGORIES.has(category)) {
      if (doseDetails.hasDisclosedDose) {
        active_ingredients_with_disclosed_dose.push(decoratedRow);
      } else {
        active_ingredients_without_disclosed_dose.push(decoratedRow);
      }
      return;
    }

    other_or_excluded_rows.push(decoratedRow);
  });

  return {
    active_ingredients_with_disclosed_dose,
    active_ingredients_without_disclosed_dose,
    proprietary_blend_rows,
    nutrition_facts_rows,
    other_or_excluded_rows,
  };
}

export function formatServingSize(label) {
  const primary = Array.isArray(label?.servingSizes) ? label.servingSizes[0] : null;
  if (!primary) return "not available";
  const parts = [];
  if (primary.minQuantity !== undefined && primary.minQuantity !== null) {
    parts.push(String(primary.minQuantity));
  }
  if (primary.maxQuantity !== undefined && primary.maxQuantity !== null) {
    const minText = parts[0];
    if (!minText || String(primary.maxQuantity) !== minText) {
      parts.push(`to ${primary.maxQuantity}`);
    }
  }
  if (trimString(primary.unit)) {
    parts.push(trimString(primary.unit));
  }
  const servingText = parts.join(" ").trim() || "not available";
  const servingsPerContainer = trimString(label?.servingsPerContainer);
  return servingsPerContainer
    ? `${servingText} | servings per container: ${servingsPerContainer}`
    : servingText;
}

function normalizeStatements(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      statement_type: trimString(row?.statement_type) || trimString(row?.type) || "Statement",
      statement: trimString(row?.statement) || trimString(row?.notes),
    }))
    .filter((row) => row.statement);
}

export function buildDsldMatchFromCache(productRow, ingredientRows, statementRows) {
  const partitioned = partitionDsldIngredientRows(ingredientRows);
  return {
    source: "dsld",
    confidence: "high",
    dsld_id: productRow.dsld_id,
    product_name: trimString(productRow.product_name) || null,
    brand_name: trimString(productRow.brand_name) || null,
    serving_size: trimString(productRow.serving_size) || null,
    market_status: trimString(productRow.market_status) || "unknown",
    active_ingredients_with_disclosed_dose:
      partitioned.active_ingredients_with_disclosed_dose,
    active_ingredients_without_disclosed_dose:
      partitioned.active_ingredients_without_disclosed_dose,
    proprietary_blend_rows: partitioned.proprietary_blend_rows,
    label_statements: normalizeStatements(statementRows),
    source_url: trimString(productRow.source_url) || null,
  };
}


export function scoreLabelMatch(input, label) {
  const hasExactBarcodeMatch = sameBarcode(label?.upcSku, input.barcode, input.barcodeType);
  const normalizedInputName = normalizeName(input.productName);
  const normalizedLabelName = normalizeName(label?.fullName);
  let score = 0;
  const reasons = [];

  if (hasExactBarcodeMatch) {
    score += 70;
    reasons.push("exact_barcode_match");
  }

  if (normalizedInputName && normalizedLabelName === normalizedInputName) {
    score += 25;
    reasons.push("exact product-name match");
  } else if (
    normalizedInputName &&
    normalizedLabelName &&
    (normalizedLabelName.includes(normalizedInputName) ||
      normalizedInputName.includes(normalizedLabelName))
  ) {
    score += 15;
    reasons.push("partial product-name match");
  }

  if (Array.isArray(label?.ingredientRows) && label.ingredientRows.length > 0) {
    score += 5;
    reasons.push("label has ingredient rows");
  }

  if (Array.isArray(label?.servingSizes) && label.servingSizes.length > 0) {
    score += 5;
    reasons.push("label has serving sizes");
  }

  if (label?.offMarket === 0) {
    score += 3;
    reasons.push("product is on market");
  }

  let confidence = "low";
  if (hasExactBarcodeMatch) confidence = "high";
  else if (score >= 110) confidence = "high";
  else if (score >= 80) confidence = "medium";

  return { score, confidence, reasons };
}


export function flattenLabelIngredientRows(rows, flattened = [], state = { value: 0 }) {
  if (!Array.isArray(rows)) return flattened;
  rows.forEach((row) => {
    state.value += 1;
    const quantities = Array.isArray(row?.quantity) && row.quantity.length > 0 ? row.quantity : [null];
    quantities.forEach((quantityRow, quantityIndex) => {
      flattened.push({
        ingredient_name: trimString(row?.name) || trimString(row?.ingredientGroup) || "Unknown",
        ingredient_category: trimString(row?.category) || null,
        amount_per_serving:
          quantityRow?.quantity !== undefined && quantityRow?.quantity !== null
            ? quantityRow.quantity
            : null,
        amount_unit: trimString(quantityRow?.unit) || null,
        percent_daily_value:
          Array.isArray(quantityRow?.dailyValueTargetGroup) &&
          quantityRow.dailyValueTargetGroup[0]?.percent !== undefined
            ? quantityRow.dailyValueTargetGroup[0].percent
            : null,
        daily_value_target_group:
          Array.isArray(quantityRow?.dailyValueTargetGroup)
            ? trimString(quantityRow.dailyValueTargetGroup[0]?.name) || null
            : null,
        serving_size:
          quantityRow?.servingSizeQuantity !== undefined &&
          quantityRow?.servingSizeQuantity !== null
            ? `${quantityRow.servingSizeQuantity}${
                trimString(quantityRow?.servingSizeUnit)
                  ? ` ${trimString(quantityRow.servingSizeUnit)}`
                  : ""
              }`
            : null,
        row_order: state.value * 100 + quantityIndex,
      });
    });
    flattenLabelIngredientRows(row?.nestedRows, flattened, state);
  });
  return flattened;
}

export function buildDsldMatchFromLabel(label, confidence) {
  const ingredientRows = flattenLabelIngredientRows(label?.ingredientRows);
  const partitioned = partitionDsldIngredientRows(ingredientRows);

  return {
    source: "dsld",
    confidence,
    dsld_id: label.id,
    product_name: trimString(label?.fullName) || null,
    brand_name: trimString(label?.brandName) || null,
    serving_size: formatServingSize(label),
    market_status: marketStatusFromOffMarket(label?.offMarket),
    active_ingredients_with_disclosed_dose:
      partitioned.active_ingredients_with_disclosed_dose,
    active_ingredients_without_disclosed_dose:
      partitioned.active_ingredients_without_disclosed_dose,
    proprietary_blend_rows: partitioned.proprietary_blend_rows,
    label_statements: normalizeStatements(label?.statements),
    source_url: `https://dsld.od.nih.gov/label/${label.id}`,
    raw_label: label,
  };
}

// barcode must already be normalised (scan-barcode's validation, or the app's
// normalizeBarcode).
export function dsldBarcodeCandidates(barcode, barcodeType) {
  return catalogueBarcodeCandidates(trimString(barcode), barcodeType)
}

// One search per barcode spelling, plus NIH's spaced UPC-A form. A quoted
// copy of an unspaced code ("0123...") is not sent: it is a single-token
// phrase, which NIH's search answers exactly like the bare code (checked on 9
// labels, December 2026: identical hits in identical order), so it only cost
// requests. A 12-digit UPC-A needs 4 searches instead of 7.
export function dsldSearchQueries(barcode, barcodeType) {
  return Array.from(
    new Set(
      dsldBarcodeCandidates(barcode, barcodeType).flatMap((b) => {
        const spacedUpc = formatUpcAWithSpaces(b)
        return [b, spacedUpc ? `"${spacedUpc}"` : ""].filter(Boolean)
      })
    )
  )
}

// A refused or failed NIH request. kind:
//   throttled  429 (rate limit) or 403 (access refused): stop asking NIH for
//              a while; retryAfterSeconds is NIH's Retry-After when present
//   failed     timeout, network error or 5xx: temporary
//   rejected   any other status
export class DsldRequestError extends Error {
  constructor(kind, { status = null, retryAfterSeconds = null } = {}) {
    super(`dsld_${kind}`)
    this.name = "DsldRequestError"
    this.kind = kind
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

// Retry-After is either seconds or an HTTP date.
export function parseRetryAfterSeconds(value, nowMs = Date.now()) {
  const text = trimString(value)
  if (!text) return null
  if (/^\d+$/.test(text)) return Number(text)
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return null
  return Math.max(0, Math.ceil((at - nowMs) / 1000))
}

function classifyFetchError(error) {
  if (error instanceof DsldRequestError) return error
  return new DsldRequestError("failed")
}

function combineSignals(signals) {
  const active = signals.filter(Boolean)
  if (active.length <= 1) return active[0] ?? null
  if (typeof AbortSignal?.any === "function") return AbortSignal.any(active)
  const controller = new AbortController()
  for (const signal of active) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

// fetchImpl(url, init) -> Response. timeoutMs: null for none (the app's
// legacy behaviour), otherwise each request is aborted after that long.
// signal: aborts every request (the lookup stops). Failures throw
// DsldRequestError.
export function createDsldJsonFetcher({ fetchImpl, timeoutMs = null, onRequest = null, signal = null }) {
  return async function fetchJson(url) {
    if (signal?.aborted) throw new DsldRequestError("aborted")
    onRequest?.()
    const init = { headers: { accept: "application/json" } }
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof AbortSignal?.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : null
    const combined = combineSignals([timeout, signal])
    if (combined) init.signal = combined
    let response
    try {
      response = await fetchImpl(url, init)
    } catch {
      throw new DsldRequestError(signal?.aborted ? "aborted" : "failed")
    }
    if (!response.ok) {
      const status = response.status
      const retryAfter = status === 429 || status === 403 || status === 503
        ? parseRetryAfterSeconds(response.headers?.get?.("retry-after"))
        : null
      await response.body?.cancel?.().catch?.(() => {})
      if (status === 429 || status === 403) {
        throw new DsldRequestError("throttled", { status, retryAfterSeconds: retryAfter })
      }
      throw new DsldRequestError(status >= 500 ? "failed" : "rejected", { status })
    }
    try {
      return await response.json()
    } catch {
      throw new DsldRequestError(signal?.aborted ? "aborted" : "failed")
    }
  }
}

// Reads SUPPRO's DSLD cache with any supabase-js client (the app's public
// client or the server's service client).
export function createDsldCacheReader(client) {
  return async function readCachedDsldMatch(barcode, barcodeType) {
    const barcodeCandidates = dsldBarcodeCandidates(barcode, barcodeType)
    if (!barcodeCandidates.length) return null
    const { data: productRows, error: productError } = await client
      .from("dsld_products_cache")
      .select("*")
      .in("barcode_normalized", barcodeCandidates)

    if (productError) {
      throw productError
    }

    const product = barcodeCandidates
      .map((candidate) =>
        (productRows ?? []).find((row) => trimString(row?.barcode_normalized) === candidate)
      )
      .find(Boolean)

    if (!product?.dsld_id) {
      return null
    }

    const dsldId = product.dsld_id
    const [{ data: ingredientRows, error: ingredientError }, { data: statementRows, error: statementError }] =
      await Promise.all([
        client
          .from("dsld_product_ingredients")
          .select("*")
          .eq("dsld_id", dsldId)
          .order("row_order", { ascending: true }),
        client
          .from("dsld_product_label_statements")
          .select("*")
          .eq("dsld_id", dsldId),
      ])

    if (ingredientError) throw ingredientError
    if (statementError) throw statementError

    return buildDsldMatchFromCache(product, ingredientRows ?? [], statementRows ?? [])
  }
}

// Runs tasks with at most `limit` in flight, in order. After the first
// failure no further task starts, onFailure runs (to abort those in flight)
// and that failure is thrown once the running tasks settle.
export async function runWithConcurrency(tasks, limit, onFailure = null) {
  const results = new Array(tasks.length)
  let next = 0
  let failure = null
  async function worker() {
    while (!failure && next < tasks.length) {
      const index = next
      next += 1
      try {
        results[index] = await tasks[index]()
      } catch (error) {
        if (!failure) {
          failure = { error }
          onFailure?.(error)
        }
      }
    }
  }
  const workers = Math.max(1, Math.min(Math.floor(limit) || 1, tasks.length))
  await Promise.all(Array.from({ length: workers }, worker))
  if (failure) throw failure.error
  return results
}

async function searchDsldCandidates(input, fetchJson, telemetry, run) {
  const queries = dsldSearchQueries(input.barcode, input.barcodeType)
  if (trimString(input.productName)) queries.push(`"${input.productName}"`)
  const pages = await run(queries.map((query, attempt) => async () => {
    const finishSearch = telemetry?.start?.("dsld_search_request", {
      attempt: attempt + 1,
      provider: "dsld",
    })
    try {
      const payload = await fetchJson(
        buildSearchUrl("search-filter", { q: query, status: 2, sort_by: "_score", size: 10 })
      )
      finishSearch?.({
        found: Array.isArray(payload?.hits) && payload.hits.length > 0,
        success: true,
      })
      return Array.isArray(payload?.hits) ? payload.hits : []
    } catch (error) {
      finishSearch?.({ success: false, error })
      throw error
    }
  }))
  return Array.from(new Set(pages.flat().map((hit) => trimString(hit?._id)).filter(Boolean)))
}

function fetchDsldLabelJson(labelId, fetchJson, telemetry, attempt) {
  return telemetry?.measure
    ? telemetry.measure(
        "dsld_label_fetch",
        () => fetchJson(`${DSLD_BASE_URL}/label/${labelId}`),
        { attempt, provider: "dsld" }
      )
    : fetchJson(`${DSLD_BASE_URL}/label/${labelId}`)
}

// Returns { checked, cacheHit, confidence, dsldMatch, label, lookupError,
// requests, cacheDsldId, skipped, network }. label is NIH's own label JSON
// when it was fetched here (never from the cache), for a save that needs no
// second fetch.
//
// concurrency: requests in flight at once (1 = the app's sequential lookup;
// parallel: true is the server's DSLD_SERVER_CONCURRENCY).
// admitRequests({ phase: "search" | "labels", requests }) -> { allowed,
//   reason }: asked before any NIH request of each phase. A refusal skips NIH
//   (skipped = reason) and is reported as lookupError, never as a miss.
// signal: stops the lookup (no new requests; those in flight are aborted).
// network: what NIH did, for the circuit breaker: { requests, throttled,
//   retryAfterSeconds, failed, aborted } (null when no request was sent).
export async function lookupDsldScanMatch({
  barcode,
  barcodeType,
  productName = "",
  readCache = null,
  fetchImpl,
  telemetry = null,
  timeoutMs = null,
  parallel = false,
  concurrency = parallel ? DSLD_SERVER_CONCURRENCY : 1,
  admitRequests = null,
  signal = null,
}) {
  const result = {
    checked: false,
    cacheHit: false,
    confidence: null,
    dsldMatch: null,
    label: null,
    lookupError: false,
    requests: 0,
    cacheDsldId: null,
    skipped: null,
    network: null,
  }
  if (!trimString(barcode)) return result
  result.checked = true
  // Aborted on the first failure so requests already in flight stop too.
  const stop = new AbortController()
  const fetchJson = createDsldJsonFetcher({
    fetchImpl,
    timeoutMs,
    signal: combineSignals([stop.signal, signal]),
    onRequest: () => { result.requests += 1 },
  })
  const run = (tasks) => runWithConcurrency(tasks, concurrency, () => stop.abort())
  const skip = (reason) => ({ ...result, dsldMatch: null, label: null, lookupError: true, skipped: reason })
  async function admit(phase, requests) {
    if (!admitRequests || requests <= 0) return null
    if (signal?.aborted) return "deadline"
    try {
      const decision = await admitRequests({ phase, requests })
      return decision?.allowed === true ? null : trimString(decision?.reason) || "refused"
    } catch {
      return "guard_unavailable"
    }
  }

  try {
    if (readCache) {
      const finishCacheLookup = telemetry?.start?.("dsld_cache_lookup", { provider: "dsld" })
      let cachedMatch
      try {
        cachedMatch = await readCache(barcode, barcodeType)
        finishCacheLookup?.({
          cacheHit: Boolean(cachedMatch),
          cacheStatus: cachedMatch ? "hit" : "miss",
          success: true,
        })
      } catch (error) {
        finishCacheLookup?.({ success: false, error })
        throw error
      }
      if (cachedMatch) {
        result.cacheHit = true
        result.confidence = cachedMatch.confidence
        result.dsldMatch = cachedMatch
        result.cacheDsldId = cachedMatch.dsld_id ?? null
        return result
      }
    }
  } catch {
    return { ...result, dsldMatch: null, label: null, lookupError: true }
  }

  const input = { barcode, barcodeType, productName }
  const searchCount = dsldSearchQueries(barcode, barcodeType).length + (trimString(productName) ? 1 : 0)
  const refusedSearch = await admit("search", searchCount)
  if (refusedSearch) return skip(refusedSearch)

  const network = { requests: 0, throttled: false, retryAfterSeconds: null, failed: false, rejected: false, aborted: false }
  try {
    const candidateIds = await searchDsldCandidates(input, fetchJson, telemetry, run)
    const labelIds = candidateIds.slice(0, DSLD_MAX_CANDIDATE_LABELS)
    const refusedLabels = await admit("labels", labelIds.length)
    if (refusedLabels) {
      network.requests = result.requests
      return { ...skip(refusedLabels), network }
    }
    const labels = await run(
      labelIds.map((labelId, attempt) => () =>
        fetchDsldLabelJson(labelId, fetchJson, telemetry, attempt + 1)
      )
    )
    network.requests = result.requests
    result.network = network

    const ranked = labels
      .map((label) => ({
        label,
        match: scoreLabelMatch(input, label),
      }))
      .sort((left, right) => right.match.score - left.match.score)

    const best = ranked[0] ?? null
    result.confidence = best?.match?.confidence ?? "low"

    if (!best || best.match.confidence !== "high") {
      return result
    }

    result.dsldMatch = buildDsldMatchFromLabel(best.label, best.match.confidence)
    result.label = best.label
    return result
  } catch (error) {
    const failure = classifyFetchError(error)
    network.requests = result.requests
    if (signal?.aborted && failure.kind !== "throttled") {
      network.aborted = true
    } else if (failure.kind === "throttled") {
      network.throttled = true
      network.retryAfterSeconds = failure.retryAfterSeconds
    } else if (failure.kind === "rejected") {
      // A 4xx other than 403/429 (for example a withdrawn label): not an
      // outage, so it never trips the circuit breaker.
      network.rejected = true
    } else {
      network.failed = true
    }
    return { ...result, dsldMatch: null, label: null, lookupError: true, network }
  }
}

// Whether a DSLD match supplies any ingredient rows (the rows the scanner
// shows; see features/scanner/dsldScanProduct.js).
export function dsldMatchIngredientRowCount(dsldMatch) {
  return ["active_ingredients_with_disclosed_dose", "active_ingredients_without_disclosed_dose", "proprietary_blend_rows"]
    .reduce((total, key) => total + (Array.isArray(dsldMatch?.[key]) ? dsldMatch[key].length : 0), 0)
}

// The match without NIH's raw label, for responses (the app never reads it).
export function dsldMatchForResponse(dsldMatch) {
  if (!dsldMatch || typeof dsldMatch !== "object") return null
  const { raw_label: _rawLabel, ...rest } = dsldMatch
  return rest
}
