import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

function loadEdgeFunctionQuotaPolicyModule() {
  const source = readFileSync(
    new URL("../../supabase/functions/_shared/quota-policy.js", import.meta.url),
    "utf8"
  )

  const transformed = source
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ")

  const factory = new Function(
    `${transformed}
return {
  EDGE_FUNCTION_QUOTAS,
  getEdgeFunctionQuotaPolicy,
  buildQuotaExceededBody,
};`
  )

  return factory()
}

test("scan and image enrichment quotas stay stricter than AI chat", () => {
  const { getEdgeFunctionQuotaPolicy } = loadEdgeFunctionQuotaPolicyModule()

  const chat = getEdgeFunctionQuotaPolicy("ai-supplement-chat")
  const scan = getEdgeFunctionQuotaPolicy("scan-supplement-photos")
  const enrich = getEdgeFunctionQuotaPolicy("enrich-product-image")
  const queue = getEdgeFunctionQuotaPolicy("queue-missing-active-ingredients")
  const productSearch = getEdgeFunctionQuotaPolicy("search-supplement-products")
  const productResolve = getEdgeFunctionQuotaPolicy("resolve-supplement-product")

  assert.equal(chat.shortWindowSeconds, 60)
  assert.equal(chat.shortWindowLimit, 6)
  assert.equal(chat.dailyLimit, 200)

  assert.equal(scan.shortWindowSeconds, 600)
  assert.equal(scan.shortWindowLimit, 4)
  assert.equal(scan.dailyLimit, 30)

  assert.equal(enrich.shortWindowSeconds, 600)
  assert.equal(enrich.shortWindowLimit, 2)
  assert.equal(enrich.dailyLimit, 20)

  assert.equal(queue.shortWindowSeconds, 600)
  assert.equal(queue.shortWindowLimit, 10)
  assert.equal(queue.dailyLimit, 50)

  assert.equal(productSearch.shortWindowSeconds, 60)
  assert.equal(productSearch.shortWindowLimit, 30)
  assert.equal(productSearch.dailyLimit, 500)

  assert.equal(productResolve.shortWindowSeconds, 600)
  assert.equal(productResolve.shortWindowLimit, 10)
  assert.equal(productResolve.dailyLimit, 100)

  assert.equal(getEdgeFunctionQuotaPolicy("ai-supplement-summary").dailyLimit, 200)

  assert.ok(enrich.shortWindowLimit < scan.shortWindowLimit)
  assert.ok(scan.shortWindowLimit < chat.shortWindowLimit)
  assert.ok(queue.shortWindowLimit >= scan.shortWindowLimit)
  assert.ok(productResolve.shortWindowLimit < productSearch.shortWindowLimit)
})

test("quota exceeded body distinguishes short-window throttles from daily caps", () => {
  const { buildQuotaExceededBody, getEdgeFunctionQuotaPolicy } =
    loadEdgeFunctionQuotaPolicyModule()

  const policy = getEdgeFunctionQuotaPolicy("scan-supplement-photos")
  const shortWindowBody = buildQuotaExceededBody(policy, {
    code: "rate_limit_exceeded",
    retry_after_seconds: 120,
  })
  const dailyBody = buildQuotaExceededBody(policy, {
    code: "daily_quota_exceeded",
    retry_after_seconds: 3600,
  })

  assert.deepEqual(shortWindowBody, {
    error: "Too many photo scan requests. Please wait a few minutes and try again.",
    code: "rate_limit_exceeded",
    retryAfterSeconds: 120,
  })
  assert.deepEqual(dailyBody, {
    error: "Daily photo scan limit reached. Please try again tomorrow.",
    code: "daily_quota_exceeded",
    retryAfterSeconds: 3600,
  })
})

test("quota cooldown falls back to the policy short window when retry-after is absent", () => {
  const { buildQuotaExceededBody, getEdgeFunctionQuotaPolicy } =
    loadEdgeFunctionQuotaPolicyModule()

  assert.deepEqual(
    buildQuotaExceededBody(getEdgeFunctionQuotaPolicy("ai-supplement-chat"), {
      code: "rate_limit_exceeded",
      retry_after_seconds: null,
    }),
    {
      error: "Too many AI chat requests. Please wait a minute and try again.",
      code: "rate_limit_exceeded",
      retryAfterSeconds: 60,
    }
  )
})

test("catalogue-save quotas: per member, a configurable global bucket, and AI enrichment limits", () => {
  const { getEdgeFunctionQuotaPolicy } = loadEdgeFunctionQuotaPolicyModule()
  const own = getEdgeFunctionQuotaPolicy("persist-product")
  assert.equal(own.functionName, "persist-go-upc-product")
  assert.equal(own.shortWindowSeconds, 600)
  assert.equal(own.shortWindowLimit, 20)
  assert.equal(own.dailyLimit, 80)
  const global = getEdgeFunctionQuotaPolicy("persist-product-global")
  assert.equal(global.dailyLimit, 500)
  const ai = getEdgeFunctionQuotaPolicy("persist-ai-enrichment")
  assert.equal(ai.shortWindowLimit, 5)
  assert.equal(ai.dailyLimit, 20)
  assert.equal(getEdgeFunctionQuotaPolicy("persist-ai-enrichment-global").dailyLimit, 100)
})

test("enforceEdgeFunctionQuota accepts only a positive whole-number daily override and fails closed", () => {
  const source = readFileSync(new URL("../../supabase/functions/_shared/quota.ts", import.meta.url), "utf8")
  assert.match(source, /Number\.isInteger\(dailyLimitOverride\) && \(dailyLimitOverride as number\) > 0/u)
  assert.match(source, /if \(error\) \{[\s\S]*?ok: false,\s*status: 500/u)
})
