import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  internalErrorResponseBody,
  logInternalError,
} from "../../supabase/functions/_shared/safe-error-response.js"

function captureLogger() {
  const entries = []
  return { entries, logger: { error: (label, details) => entries.push({ label, details }) } }
}

test("public error bodies carry a message, a code and a request id, nothing internal", () => {
  assert.deepEqual(internalErrorResponseBody({ requestId: "req-1" }), {
    error: "Something went wrong. Please try again.",
    code: "internal_error",
    requestId: "req-1",
  })
  assert.deepEqual(internalErrorResponseBody({ message: "Try again.", code: "x" }), { error: "Try again.", code: "x" })
})

test("logs contain only a static event and server-generated identifier", () => {
  const { entries, logger } = captureLogger()
  const requestId = logInternalError(logger, "[test] failed", Object.assign(new Error("private health note"), { name: "private name" }))
  assert.equal(typeof requestId, "string")
  assert.deepEqual(entries, [{ label: "[test] failed", details: { requestId } }])
})
const USER_FACING_FUNCTIONS = [
  "ai-supplement",
  "persist-go-upc-product",
  "scan-supplement-photos",
  "scan-barcode",
  "resolve-supplement-product",
  "queue-missing-active-ingredients",
  "process-photo-rescue-reviews",
  "search-barcode-with-openai",
]

test("Phase 0 functions never return exception text, model output or secret names", () => {
  for (const name of USER_FACING_FUNCTIONS) {
    const source = readFileSync(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url), "utf8")
    assert.doesNotMatch(source, /details:\s*error/u, name)
    assert.doesNotMatch(source, /\{\s*error:[^}]*,\s*content\s*\}/u, name)
    assert.doesNotMatch(source, /error:\s*"Missing [A-Z_]+ secret/u, name)
    assert.doesNotMatch(source, /error:\s*"Missing SUPABASE_URL/u, name)
  }
})

test("ai-supplement logs no provider bodies, prompts or tracked data", () => {
  const source = readFileSync(new URL("../../supabase/functions/ai-supplement/index.ts", import.meta.url), "utf8")
  const logCalls = source.match(/console\.(?:log|error|warn|info)\([^;]*\);/gsu) ?? []
  for (const call of logCalls) {
    assert.doesNotMatch(call, /errorText|stats|question|conversation|messages|content|body/u, call)
  }
})
