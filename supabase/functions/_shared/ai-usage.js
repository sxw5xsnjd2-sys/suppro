// Read billable usage from a response clone. No account, group or tier fields.
// Unknown stays unknown: a response without usage is "not_reported" with
// null tokens, a timeout or network error has unknown usage, and nothing is
// ever recorded as 0 tokens or 0 cost unless the provider said so.
//
// Pure module (fetch, clock and writer injected): Node tests, Deno.

export const AI_USAGE_FEATURES = Object.freeze([
  "ai_chat",
  "home_summary",
  "photo_extraction",
  "photo_dose_verification",
  "photo_ocr",
  "product_enrichment",
  "ingredient_research",
  "product_image_search",
  "other",
])
export const AI_USAGE_PROVIDERS = Object.freeze(["openai", "azure_document_intelligence", "serpapi"])


// How a call is billed: tokens reported in the JSON body, or one unit per
// successful request.
export const USAGE_KINDS = Object.freeze({
  OPENAI: "openai",
  AZURE_PAGE: "azure_page",
  SERPAPI_SEARCH: "serpapi_search",
})

const MODEL_PATTERN = /^[A-Za-z0-9._:/-]{1,80}$/


function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function tokenCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : null
}

function safeModel(value) {
  return typeof value === "string" && MODEL_PATTERN.test(value) ? value : null
}

// Reads usage from an OpenAI Chat Completions or Responses body. Missing
// fields stay null.
export function extractOpenAiUsage(body) {
  const usage = isPlainObject(body?.usage) ? body.usage : null
  const isResponsesApi = usage ? "input_tokens" in usage || "output_tokens" in usage : false
  const inputTokens = tokenCount(isResponsesApi ? usage?.input_tokens : usage?.prompt_tokens)
  const outputTokens = tokenCount(isResponsesApi ? usage?.output_tokens : usage?.completion_tokens)
  const inputDetails = isResponsesApi ? usage?.input_tokens_details : usage?.prompt_tokens_details
  const outputDetails = isResponsesApi ? usage?.output_tokens_details : usage?.completion_tokens_details
  const webSearchCalls = Array.isArray(body?.output)
    ? body.output.filter((item) => item?.type === "web_search_call").length
    : 0
  const reported = inputTokens !== null || outputTokens !== null
  return {
    model: safeModel(body?.model),
    inputTokens,
    // Reported cached tokens are part of the input tokens, not extra.
    cachedInputTokens: reported ? tokenCount(inputDetails?.cached_tokens) : null,
    outputTokens,
    reasoningTokens: reported ? tokenCount(outputDetails?.reasoning_tokens) : null,
    units: webSearchCalls > 0 ? webSearchCalls : null,
    unitType: webSearchCalls > 0 ? "web_search_call" : null,
    usageSource: reported ? "provider_reported" : "not_reported",
  }
}

export function classifyFetchError(error) {
  const name = String(error?.name ?? "")
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "network_error"
}

export function createAiUsageMeter({
  record,
  waitUntil = null,
  now = () => (globalThis.performance?.now?.() ?? Date.now()),
  fetchImpl = (...args) => globalThis.fetch(...args),

  logger = console,
}) {
  function emit(row) {
    try {
      const pending = Promise.resolve()
        .then(() => record(row))
        .catch(() => logger.warn?.("[ai-usage] usage not recorded"))
      waitUntil?.(pending)
      return pending
    } catch {
      logger.warn?.("[ai-usage] usage not recorded")
      return Promise.resolve()
    }
  }

  function baseRow({ feature, provider, requestedModel }) {
    return {
      feature: AI_USAGE_FEATURES.includes(feature) ? feature : "other",
      provider: AI_USAGE_PROVIDERS.includes(provider) ? provider : "openai",
      requested_model: safeModel(requestedModel),
    }
  }

  function elapsed(startedAt) {
    return Math.min(600000, Math.max(0, Math.round(now() - startedAt)))
  }

  // meta: { feature, provider = "openai", requestedModel, kind = openai }
  async function meteredFetch(input, init, meta = {}) {
    const kind = meta.kind ?? USAGE_KINDS.OPENAI
    const provider =
      meta.provider ??
      (kind === USAGE_KINDS.AZURE_PAGE
        ? "azure_document_intelligence"
        : kind === USAGE_KINDS.SERPAPI_SEARCH
          ? "serpapi"
          : "openai")
    const base = baseRow({ ...meta, provider })
    const startedAt = now()
    let response
    try {
      response = await fetchImpl(input, init)
    } catch (error) {
      // The provider may or may not have done (and billed) the work.
      emit({ ...base, model: base.requested_model, status: classifyFetchError(error), http_status: null,
        usage_source: "not_reported", latency_ms: elapsed(startedAt) })
      throw error
    }

    const latencyMs = elapsed(startedAt)
    if (!response.ok) {
      emit({ ...base, model: base.requested_model, status: "http_error", http_status: response.status,
        usage_source: "not_reported", latency_ms: latencyMs })
      return response
    }

    if (kind !== USAGE_KINDS.OPENAI) {
      emit({
        ...base,
        model: base.requested_model,
        status: "ok",
        http_status: response.status,
        units: 1,
        unit_type: kind === USAGE_KINDS.AZURE_PAGE ? "page" : "search",
        usage_source: "request_count",
        latency_ms: latencyMs,
      })
      return response
    }

    let clone = null
    try {
      clone = response.clone()
    } catch {
      clone = null
    }
    if (!clone) {
      emit({ ...base, model: base.requested_model, status: "ok", http_status: response.status,
        usage_source: "not_reported", latency_ms: latencyMs })
      return response
    }
    // Read in the background: the caller reads its own copy as before.
    const reading = clone.json().then(
      (body) => {
        const usage = extractOpenAiUsage(body)
        return emit({
          ...base,
          model: usage.model ?? base.requested_model,
          status: "ok",
          http_status: response.status,
          input_tokens: usage.inputTokens,
          cached_input_tokens: usage.cachedInputTokens,
          output_tokens: usage.outputTokens,
          reasoning_tokens: usage.reasoningTokens,
          units: usage.units,
          unit_type: usage.unitType,
          usage_source: usage.usageSource,
          latency_ms: latencyMs,
        })
      },
      () => emit({ ...base, model: base.requested_model, status: "invalid_response", http_status: response.status,
        usage_source: "not_reported", latency_ms: latencyMs })
    )
    try {
      waitUntil?.(reading)
    } catch { /* recording is best effort */ }
    return response
  }

  return { fetch: meteredFetch }
}
